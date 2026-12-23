/**
 * 편집 후 진단(LSP diagnostics-first, 1단계) — 디바이스에서 실행한다.
 *
 * 목적: 로컬 작업에서 파일을 고친 직후 컴파일러 진단을 도구 결과에 붙여, 하네스가 **같은 턴에**
 * 고치게 한다. 그전까지 품질 신호는 셸 실행 결과(tsc/테스트 출력)뿐이라 모델이 "고쳤다"고 하고
 * 끝나는 실패가 남았다(plan `2026-08-26-openmake-code-lsp-diagnostics-plan.md`).
 *
 * 1단계는 **언어 서버 없이도 도는 폴백만** 쓴다 — 프로젝트에 이미 있는 도구만 쓰므로 사용자가
 * 무엇도 설치할 필요가 없다:
 *   - TS/JS : 레포의 `node_modules/.bin/tsc --noEmit -p <가장 가까운 tsconfig>`
 *   - Python: `python3 -I -m py_compile <file>`(격리 모드 — cwd 의 `py_compile.py` 를 import 하지 않는다)
 *   - 그 외 : no-op(`serverKind:'none'`) — 조용히 빈 결과
 * 도구가 없으면 실행하지 않는다(설치 시도 금지). 결과는 캡·타임아웃으로 제한하고, 실패는
 * 호출측에서 fail-open 으로 흡수한다.
 *
 * 보안: 실행 파일·인자는 **코어가 고정 조립**한다(모델·서버 입력이 명령줄에 들어가지 않는다).
 * 경로는 호출측이 `safeFromAsync` 로 스코프를 확정한 절대경로만 넘긴다. tsc 는 폴더가 주는 실행 파일이므로
 * 자식은 도구 프로파일(exec 프로파일 + 네트워크 차단) 안에서 띄운다(`wrapInSandbox`, 프로파일이 없으면 띄우지 않고 거절).
 * 샌드박스가 꺼진 기기에서는 띄울 자식을 모두 정한 뒤 사용자 확인을 거친다(`gate`, tool-gate.ts).
 */
import * as fs from 'fs';
import * as path from 'path';
import { execFile } from 'child_process';
import { DIAG_MAX_PER_FILE, DIAG_MAX_TOTAL, DIAG_MSG_MAX, DIAG_TIMEOUT_MS, MAX_BUFFER, PY_FATAL_MARKER, TSC_CONFIG_UNREADABLE, TSC_LINK_SCAN_MAX } from './constants';
import { buildExecEnv } from './exec-env';
import { absPathEntries, findOnPath, onPath } from './exec-path';
import { reachable, sandboxExecError, sandboxExecFailed, wrapInSandbox, type ReadScope } from './sandbox';
import type { ToolGate } from './tool-gate';
import type { BridgeDiagnostic } from './types';

const TS_EXT = new Set(['.ts', '.tsx', '.mts', '.cts', '.js', '.jsx', '.mjs', '.cjs']);
const PY_EXT = new Set(['.py']);

/** 도구 자식의 PATH — 없으면 프로세스 PATH 의 절대경로 항목. */
const toolPath = (execPath?: string): string => execPath || absPathEntries(process.env.PATH || process.env.Path || '');

/** ok: 정상 종료(코드 0)였나 — 띄우지 못함·시간 초과·신호·0 아닌 코드는 false. */
function run(file: string, args: string[], cwd: string, extraPath: string | undefined, sandbox: string | null | undefined): Promise<{ stdout: string; stderr: string; ok: boolean }> {
    const cmd = wrapInSandbox(file, args, sandbox); // 프로파일 없음이면 여기서 throw — 자식을 띄우지 않는다
    const wrapped = typeof sandbox === 'string';
    const envPath = toolPath(extraPath);
    // 감쌀 때 이름으로 띄우는 실행 파일(python3)은 먼저 찾는다 — 없으면 sandbox-exec 의 execvp 실패(71)가 아니라
    // 종전과 같은 "띄우지 못함"(빈 출력)이다.
    if (wrapped && !file.includes('/') && !onPath(file, envPath)) return Promise.resolve({ stdout: '', stderr: '', ok: false });
    return new Promise((resolve, reject) => {
        execFile(
            cmd.file, cmd.args,
            {
                cwd,
                timeout: DIAG_TIMEOUT_MS,
                maxBuffer: MAX_BUFFER,
                encoding: 'utf8',
                // 레포의 tsc·python3 가 도는 자리 — 호스트 env 전체가 아니라 exec 와 같은 allowlist 만 넘긴다.
                env: buildExecEnv(process.env, envPath),
            },
            (err, stdout, stderr) => {
                // sandbox-exec 자체 실패(프로파일 파일 유실 등)는 "진단 없음"으로 삼키지 않고 프로파일 없음과 같이 거절한다.
                if (err && sandboxExecFailed(wrapped, err.code, String(stderr ?? ''))) reject(sandboxExecError(err.code, file));
                else resolve({ stdout: String(stdout ?? ''), stderr: String(stderr ?? ''), ok: !err });
            },
        );
    });
}

/** 파일에서 위로 올라가며 가장 가까운 tsconfig.json — 없으면 null. base 밖으로는 나가지 않는다. */
function nearestTsconfig(fileAbs: string, base: string): string | null {
    let dir = path.dirname(fileAbs);
    for (;;) {
        const candidate = path.join(dir, 'tsconfig.json');
        if (fs.existsSync(candidate)) return candidate;
        if (dir === base || dir === path.dirname(dir)) return null;
        dir = path.dirname(dir);
    }
}

/** 레포에 설치된 tsc — 파일 위치부터 base 까지 node_modules/.bin/tsc 를 찾는다(전역 설치는 쓰지 않는다). */
function findLocalTsc(fileAbs: string, base: string): string | null {
    let dir = path.dirname(fileAbs);
    for (;;) {
        const bin = path.join(dir, 'node_modules', '.bin', 'tsc');
        if (fs.existsSync(bin)) return bin;
        if (dir === base || dir === path.dirname(dir)) return null;
        dir = path.dirname(dir);
    }
}

/** `path/to/a.ts(12,5): error TS2322: msg` (tsc 기본 포맷, --pretty false 로 강제) */
const TSC_LINE = /^(.+?)\((\d+),(\d+)\):\s+(error|warning)\s+([A-Z]+\d+):\s+(.*)$/;

function parseTsc(out: string, base: string, cwd: string): BridgeDiagnostic[] {
    const diags: BridgeDiagnostic[] = [];
    for (const raw of out.split('\n')) {
        const m = TSC_LINE.exec(raw.trim());
        if (!m) continue;
        const abs = path.resolve(cwd, m[1]);
        diags.push({
            path: path.relative(base, abs).split(path.sep).join('/'),
            line: Number(m[2]),
            col: Number(m[3]),
            severity: m[4] === 'warning' ? 'warning' : 'error',
            code: m[5],
            message: m[6].slice(0, DIAG_MSG_MAX),
            source: 'tsc',
        });
    }
    return diags;
}

/** `File "/abs/a.py", line 3` + 마지막 줄이 메시지 (py_compile 표준 오류 포맷) */
function parsePyCompile(out: string, base: string, fileAbs: string): BridgeDiagnostic[] {
    if (!out.trim()) return [];
    const lineM = /line (\d+)/.exec(out);
    const lines = out.trim().split('\n').filter(Boolean);
    const message = (lines[lines.length - 1] ?? out).trim().slice(0, DIAG_MSG_MAX);
    return [{
        path: path.relative(base, fileAbs).split(path.sep).join('/'),
        line: lineM ? Number(lineM[1]) : 1,
        col: 1,
        severity: 'error',
        message,
        source: 'py_compile',
    }];
}

/** 파일당 상한 → 전체 상한 순으로 자른다. 잘렸으면 truncated. */
function capDiagnostics(all: BridgeDiagnostic[]): { diagnostics: BridgeDiagnostic[]; truncated: boolean } {
    const perFile = new Map<string, number>();
    const kept: BridgeDiagnostic[] = [];
    let truncated = false;
    for (const d of all) {
        const n = perFile.get(d.path) ?? 0;
        if (n >= DIAG_MAX_PER_FILE) { truncated = true; continue; }
        if (kept.length >= DIAG_MAX_TOTAL) { truncated = true; break; }
        perFile.set(d.path, n + 1);
        kept.push(d);
    }
    return { diagnostics: kept, truncated };
}

/**
 * py_compile 이 그 파일을 검사하지 못했나(설계 D-21·§9 L1·A1) — 어떤 줄이 PY_FATAL_MARKER 로 시작하거나(인터프리터가 못 뜸),
 * 정상 종료(코드 0)가 아닌데(띄우지 못함·python3 없음·시간 초과·신호·0 아닌 코드) 출력에 `Error`·`error` 가 없다.
 */
function pyUnchecked(out: string, ok: boolean): boolean {
    return out.split('\n').some((l) => l.startsWith(PY_FATAL_MARKER)) || (!ok && !/Error|error/.test(out));
}

/**
 * tsc 를 찾은 `node_modules` 의 1단계 항목과 `@scope` 아래 1단계 가운데, 도구 프로파일이 읽지 못하는 곳을 가리키는 심링크가
 * 있나(설계 D-22·§9 N2) — 첫 발견에서 멈춘다. 살펴본 심링크가 TSC_LINK_SCAN_MAX 개면 "없음". 끊어진 링크는 세지만 닿지 않는
 * 것으로 보지 않는다. 폴더를 읽지 못하면 "없음"(종전 동작 쪽). 그 전에 `tsc` 자신과 `node_modules` 의 realpath 가 닿는지 본다
 * (코드 검증 R1 B1 — `node_modules` 자체가 닿지 않는 곳을 가리키는 심링크면 tsc 가 제 스크립트를 못 읽고 0건으로 끝난다).
 */
function unreachableLink(tsc: string, scope: ReadScope): boolean {
    const modules = path.dirname(path.dirname(tsc));
    for (const p of [tsc, modules]) {
        let real: string | null = null;
        try { real = fs.realpathSync.native(p); } catch { /* 끊어진 링크 */ }
        if (real !== null && !reachable(scope, real)) return true;
    }
    let seen = 0;
    const stack: [string, boolean][] = [[modules, true]];
    while (stack.length > 0) {
        const [dir, top] = stack.pop()!;
        let entries: fs.Dirent[];
        try { entries = fs.readdirSync(dir, { withFileTypes: true }); } catch { continue; }
        const scoped: [string, boolean][] = [];
        for (const e of entries) {
            const p = path.join(dir, e.name);
            if (e.isSymbolicLink()) {
                if (seen === TSC_LINK_SCAN_MAX) return false;
                seen++;
                let real: string | null = null;
                try { real = fs.realpathSync.native(p); } catch { /* 끊어진 링크 */ }
                if (real !== null && !reachable(scope, real)) return true;
            } else if (top && e.isDirectory() && e.name.startsWith('@')) scoped.push([p, false]);
        }
        stack.push(...scoped.reverse());
    }
    return false;
}

/**
 * 지정한 파일들의 진단을 모은다. 실행할 도구가 없으면 빈 결과 + `serverKind:'none'`.
 * @param base 스코프 루트(연결/선택 폴더의 실경로)
 * @param absPaths 이미 스코프 검증된 절대경로들
 * @param sandbox 자식을 감쌀 도구 프로파일 — undefined 면 감싸지 않고, null 이면 자식을 띄워야 할 때 거절한다(`wrapInSandbox`)
 * @param reach 도구 프로파일 읽기 범위(샌드박스가 켜졌을 때 코어가 준다, 설계 D-22) — 있으면 닿지 않는 의존이 보이는 tsconfig 묶음은
 *   tsc 를 띄우지 않고, 출력에 TSC_CONFIG_UNREADABLE 이 있는 묶음의 진단은 버린다. 검사하지 못한 도구는 serverKind 에서 뺀다
 *   (§9 N1 — py_compile 은 모든 파일이 "검사 못 함"일 때).
 * @param gate 감싸지 않은 자식을 띄우기 전의 확인 — 띄울 것이 있을 때 한 번 부르고, 물은 그대로 띄운다. 거부면 던진다
 */
export async function collectDiagnostics(
    base: string,
    absPaths: string[],
    execPath?: string,
    sandbox?: string | null,
    reach?: ReadScope | null,
    gate?: ToolGate,
): Promise<{ diagnostics: BridgeDiagnostic[]; truncated: boolean; serverKind: string }> {
    // base 의 엄격한 하위만 — 대상이 연결 폴더 자신이면(`paths: ['.']`, 이름이 `.ts` 로 끝나는 폴더) 위로 찾기가 폴더 **밖**에서
    // 시작해 조상의 tsconfig·tsc 를 실행했다(설계 D-9). 그 밖은 조용히 건너뛴다(디렉터리는 진단 대상이 아니다).
    const inBase = absPaths.filter((p) => p !== base && p.startsWith(base + path.sep));
    const ts = inBase.filter((p) => TS_EXT.has(path.extname(p)));
    const py = inBase.filter((p) => PY_EXT.has(path.extname(p)));
    const all: BridgeDiagnostic[] = [];
    const kinds: string[] = [];

    // 띄울 것을 먼저 모두 정한다 — 확인 창에 보인 것과 띄우는 것이 같아야 한다.
    // TS/JS — tsconfig 단위로 1회만 실행(같은 프로젝트의 여러 파일을 한 번에 검사).
    const byProject = new Map<string, string>(); // tsconfig → tsc 실행파일
    for (const f of ts) {
        const cfg = nearestTsconfig(f, base);
        const tsc = findLocalTsc(f, base);
        if (cfg && tsc && !byProject.has(cfg)) byProject.set(cfg, tsc);
    }
    const tscJobs = [...byProject].map(([cfg, tsc]) => ({ cwd: path.dirname(cfg), file: tsc, args: ['--noEmit', '--pretty', 'false', '-p', cfg] }));
    // Python — 파일 단위 문법 검사(py_compile 은 표준 라이브러리라 별도 설치가 없다). 감싸지 않으면 절대경로로 띄우고, 없으면 "검사 못 함"이다.
    const python = sandbox === undefined && py.length > 0 ? findOnPath('python3', toolPath(execPath)) : 'python3';
    const pyJobs = python === null ? [] : py.map((f) => ({ target: f, file: python, args: ['-I', '-m', 'py_compile', f] }));
    if (sandbox === undefined && tscJobs.length + pyJobs.length > 0) await gate?.([...tscJobs, ...pyJobs]);

    for (const { file, args, cwd } of tscJobs) {
        if (reach && unreachableLink(file, reach)) continue;
        const { stdout, stderr } = await run(file, args, cwd, execPath, sandbox);
        const out = `${stdout}\n${stderr}`;
        if (reach && out.includes(TSC_CONFIG_UNREADABLE)) continue;
        all.push(...parseTsc(out, base, cwd));
        kinds.push('tsc');
    }
    for (const { target, file, args } of pyJobs) {
        const { stdout, stderr, ok } = await run(file, args, base, execPath, sandbox);
        const out = `${stdout}\n${stderr}`;
        if (pyUnchecked(out, ok)) continue;
        if (/Error|error/.test(out)) all.push(...parsePyCompile(out, base, target));
        kinds.push('py_compile');
    }

    const { diagnostics, truncated } = capDiagnostics(all);
    return { diagnostics, truncated, serverKind: kinds.length ? [...new Set(kinds)].join('+') : 'none' };
}
