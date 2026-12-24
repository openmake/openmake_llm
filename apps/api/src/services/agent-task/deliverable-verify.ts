/**
 * Agent Task 산출물 실행 검증 (Phase 2-B) — quality.
 *
 * 코드 deliverable(<artifact kind="code" lang="...">)을 완료 처리 전에 샌드박스에서 1회
 * **문법/컴파일 검사**해 명백한 오류를 잡는다. 실측 근거: 실행 grounding 은 self-critique 보다
 * 값싸고 정확하다(틀린 코드를 "PASS"로 통과시키는 자기평가의 맹점을 실제 컴파일러가 막는다).
 *
 * 검사 모드(5-3, AGENT_TASK_VERIFY_MODE):
 *  - 'syntax'(기본): 컴파일/문법만(python compile · node --check) — 부작용·hang 없음.
 *  - 'run': 샌드박스에서 실제 실행 후 exit code 검사 — 런타임 오류까지 잡는다.
 *    (network none·자원캡 격리라 안전하나 부작용 있는 코드는 실행됨 — opt-in.)
 * 검사 불가 언어(ts/html/sql 등)나 코드가 아닌 산출물은 통과(ok=true)로 취급. 검사 자체 실패는
 * fail-open(ok=true) — 검증 인프라 문제로 정상 산출물을 막지 않는다. status 는 대상을 전부 검사해 통과했을 때만 passed 다.
 *
 * @module services/agent-task/deliverable-verify
 */
import { randomUUID } from 'crypto';
import type { TaskRuntime } from '../task-sandbox/runtime';
import type { ExecResult } from '../task-sandbox/sandbox';
import type { VerificationStatus } from './verification-status';
import type { ExtractedArtifact } from '../../llm/artifact-parser';
import { AGENT_TASK_LIMITS } from '../../config/runtime-limits';
import { createLogger } from '../../utils/logger';

const logger = createLogger('AgentTaskVerify');

/** 언어별 검사 — cmd=문법/컴파일(코드 미실행) · runCmd=실제 실행(run 모드). */
interface LangCheck { ext: string; cmd: (file: string) => string; runCmd: (file: string) => string; }
// 컴파일만 하고 파일을 남기지 않는다(py_compile 은 __pycache__ 에 .pyc 를 쓴다).
const PY: LangCheck = { ext: 'py', cmd: (f) => `python3 -c "import sys; compile(open(sys.argv[1], 'rb').read(), sys.argv[1], 'exec')" ${f}`, runCmd: (f) => `python3 ${f}` };
const jsCheck = (ext: string): LangCheck => ({ ext, cmd: (f) => `node --check ${f}`, runCmd: (f) => `node ${f}` });
const LANG_CHECKS: Record<string, LangCheck> = {
    python: PY, python3: PY, py: PY,
    javascript: jsCheck('js'), js: jsCheck('js'), node: jsCheck('js'),
    mjs: jsCheck('mjs'), cjs: jsCheck('cjs'),
};

interface VerifyResult {
    /** 모든 검사 대상이 통과했거나 검사 대상이 없으면 true. */
    ok: boolean;
    /** 검증 4상태(verification-status) — 대상 없음·시작 전 중단은 not_run, 일부라도 확인하지 못했으면 inconclusive. */
    status: VerificationStatus;
    /** 실패 시 LLM 에 전달할 오류 리포트(언어·제목·stderr). ok=true 면 빈 문자열. */
    report: string;
}

const MAX_REPORT_CHARS = 2000;
const REPORT_TITLE_CHARS = 80;
/** 까닭까지 적는 실패의 수 — 이보다 많으면 저마다 남는 자리가 너무 짧아 나머지는 건수만 알린다. */
const MAX_REPORTED_FAILURES = 8;
const REPORT_GAP = '\n\n';

/**
 * 실행 환경이 내는 경고 — 성공한 실행에도 나온다. 판정은 종료 코드로만 하지만, 보고에 남으면 모델이 이것을 고칠 오류로 읽는다
 * (2026-12-24 운영: soffice·fontconfig 의 읽기 전용 홈 경고가 보고를 채워 진짜 오류가 잘렸다).
 */
const ENVIRONMENT_NOISE = [/^Fontconfig (error|warning): /i, /dconf-(CRITICAL|WARNING)/, /failed to launch javaldx/];

/** 실패한 실행의 보고 — 환경 경고를 빼고 **끝부분**을 남긴다. 파이썬·노드 모두 오류의 까닭을 맨 뒤에 적는다. */
export function failureReport(r: { stdout: string; stderr: string; exitCode: number | null; timedOut?: boolean }, max = MAX_REPORT_CHARS): string {
    const clean = (text: string): string => text.split('\n').filter((line) => !ENVIRONMENT_NOISE.some((re) => re.test(line))).join('\n').trim();
    const text = clean(r.stderr) || clean(r.stdout) || '(출력 없음)';
    const head = `[${r.timedOut ? '시간 초과' : `종료 코드 ${r.exitCode}`}]\n`;
    const room = Math.max(1, max - head.length);
    return head + (text.length > room ? `…${text.slice(text.length - room + 1)}` : text);
}

/**
 * 코드 산출물을 샌드박스에서 문법/컴파일 검사. 절대 throw 하지 않음(fail-open).
 */
export async function verifyCodeArtifacts(
    runtime: TaskRuntime,
    artifacts: ExtractedArtifact[],
    signal?: AbortSignal,
): Promise<VerifyResult> {
    try {
        if (signal?.aborted) return { ok: true, status: 'not_run', report: '' };
        // kind='code' 이고 검사 가능한 언어인 산출물만.
        const targets = artifacts
            .map((a, i) => ({ a, i, check: a.kind === 'code' && a.lang ? LANG_CHECKS[a.lang.toLowerCase()] : undefined }))
            .filter((x): x is { a: ExtractedArtifact; i: number; check: LangCheck } => !!x.check);
        if (targets.length === 0) return { ok: true, status: 'not_run', report: '' };

        const mode = AGENT_TASK_LIMITS.VERIFY_MODE;
        const failures: Array<{ title: string; result: ExecResult }> = [];
        let checked = 0;
        // 로컬 실행기에선 workspace 가 사용자 연결 폴더다 — 겹칠 수 없는 이름에만 쓰고 그 파일만 지운다.
        const probe = `.verify_${randomUUID()}`;
        for (const { a, i, check } of targets) {
            if (signal?.aborted) break;
            const file = `${probe}_${i}.${check.ext}`;
            try {
                await runtime.writeWorkspaceFile(file, a.content ?? '');
                const r = await runtime.execRaw(mode === 'run' ? check.runCmd(file) : check.cmd(file));
                checked++;
                if (r.exitCode !== 0 || r.timedOut) {
                    failures.push({ title: `### ${(a.title || a.id).slice(0, REPORT_TITLE_CHARS)} (${a.lang})\n`, result: r });
                    logger.info(`[Verify] 산출물 ${mode === 'run' ? '실행' : '문법'} 검사 실패: ${a.id} (${a.lang})`);
                }
            } catch (e) {
                // 개별 산출물을 검사하지 못했다 — 완료를 막지는 않지만(fail-open) 통과로 세지도 않는다.
                logger.debug(`[Verify] 검사 스킵(${a.id}): ${e instanceof Error ? e.message : e}`);
            } finally {
                try { await runtime.deleteWorkspaceFile(file); } catch { /* 정리 실패 무시 */ }
            }
        }
        if (failures.length === 0) return { ok: true, status: checked === targets.length ? 'passed' : 'inconclusive', report: '' };
        // 상한은 보고 전체의 것이다 — 여럿이 실패하면 고르게 나눠, 어느 것도 까닭(끝부분)이 잘리지 않게 한다.
        const shown = failures.slice(0, MAX_REPORTED_FAILURES);
        const rest = failures.length > shown.length ? `${REPORT_GAP}외 ${failures.length - shown.length}건도 실패했습니다.` : '';
        const each = Math.floor((MAX_REPORT_CHARS - rest.length) / shown.length) - REPORT_GAP.length;
        return { ok: false, status: 'failed', report: shown.map((f) => f.title + failureReport(f.result, each - f.title.length)).join(REPORT_GAP) + rest };
    } catch (e) {
        logger.warn(`[Verify] 검증 전체 실패 — fail-open: ${e instanceof Error ? e.message : e}`);
        return { ok: true, status: 'inconclusive', report: '' };
    }
}
