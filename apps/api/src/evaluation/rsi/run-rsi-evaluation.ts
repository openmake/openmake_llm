/**
 * RSI 쌍 평가 CLI.
 *
 *   npm run eval:rsi                       # 대조 시험(CI Gate 13) — 효과를 아는 후보를 가상 모델로 재서 평가기가 옳게 가르는지. LLM·DB 를 쓰지 않는다
 *   npm run eval:rsi -- --real --candidate 후보.json --model <id> --model-version <판> --plan
 *                                          # 평가 계획과 해시를 찍는다(아무것도 돌리지 않는다)
 *   npm run eval:rsi -- --real --candidate 후보.json --model <id> --model-version <판> --stage pilot
 *   npm run eval:rsi -- --real --candidate 후보.json --model <id> --model-version <판> --stage holdout --expect-protocol <해시>
 *                                          # 봉인 → 앵커. 탐색을 통과한 기록과 위에서 찍은 해시가 있어야 하고, 열기 직전에 후보 표에 사전 등록한다
 *
 * 후보 파일: { "id": "…", "rubricId": "근거 루브릭", "parentVersion": "고쳐 쓴 원본의 판(없으면 생략)", "surfaces": ["agent_task" | "chat"],
 *             "taskTypes": [생략 가능], "instruction": "시스템 프롬프트에 더할 지침" }
 * 봉인을 열 후보는 후보 표(rsi_candidates)에 있어야 한다 — id·rubricId 는 그 표의 값, instruction 은 그 표의 글 그대로다.
 * --control bad|placebo 는 후보 파일 대신 대조 지침을 쓴다(탐색 단계만).
 *
 * 봉인은 같은 글에 한 번, 같은 루브릭이나 같은 부모에서 나온 후보들에 합해서 세 번까지 열린다(노출 원장으로 센다). 재지 못하고(invalid) 끝난 봉인·앵커를
 * 다시 돌리려면 사람이 --rerun-reason "<사유>" 를 적어야 하고, 사유는 원장에 남는다.
 *
 * 모델: --model 은 봉인에 쓸 배정 모델, --pilot-model·--pilot-model-version 은 탐색에 쓸 모델(생략하면 같은 모델). 실제로 답한 모델이 등록한 모델과
 *       다르면 그 짝을 빼고, 많으면 결과 전체를 쓰지 않는다. 채팅은 이 값으로 모델을 고르고, 에이전트 작업은 실행 계정에 배정된 모델을 쓴다.
 * 조건: --seed · --pilot-repeats · --pilot-cases · --repeats(봉인, 3 이상) · --budget(토큰) · --timeout-ms · --max-tokens-per-case.
 * 브라우저 과제는 외부 사이트가 필요해 --browser 를 줄 때만 넣는다. 실행 계정은 OMK_EVAL_ABLATION_USER_ID(기본 관리자 시드 계정)다.
 *
 * 전제(--real): .env 의 DB·모델 접속 정보, 마이그레이션 244~248, 에이전트 작업이면 샌드박스.
 *
 * @module evaluation/rsi/run-rsi-evaluation
 */
import * as fs from 'fs';
import * as path from 'path';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const isMain = require.main === module;
const useReal = process.argv.includes('--real');

function argValue(flag: string): string | undefined {
    const i = process.argv.indexOf(flag);
    if (i < 0) return undefined;
    const value = process.argv[i + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`${flag} 에 값이 없습니다`);
    return value;
}

// 설정 모듈은 import 시점에 환경을 검사한다 — 정적 import 보다 먼저 채운다(run-rsi-split 과 같은 방식)
if (isMain) {
    if (useReal) {
        require('dotenv').config({ path: path.join(REPO_ROOT, '.env'), quiet: true });
        const model = argValue('--stage') === 'pilot' ? argValue('--pilot-model') ?? argValue('--model') : argValue('--model');
        if (model) process.env.LLM_DEFAULT_MODEL = model;
        // 평가 과제가 증거로 쌓이거나 승격된 지침이 기준에 섞이지 않게 이 프로세스에서는 끈다
        process.env.RSI_ENABLED = 'false';
        process.env.RSI_INJECTION_ENABLED = 'false';
        // 같은 DB 를 쓰는 서버의 부팅 정리가 평가 작업을 건드리지 않게(run-prompt-ablation 과 같은 이유)
        process.env.OMK_LEASE_INSTANCE ??= `eval-${process.pid}`;
    } else {
        process.env.NODE_ENV ??= 'test';
        process.env.JWT_SECRET ??= 'omk-eval-rsi-offline-placeholder-secret-0000';
        process.env.LOG_LEVEL ??= 'warn';
    }
}

import { createHash, randomUUID } from 'crypto';
import { currentGitHash } from '../eval-run-recorder';
import { formatPaired } from '../paired-comparison';
import { parseCandidate, type RsiCandidate } from './candidate';
import { CONTROL_NAMES, runControl, runControlChecks, type ControlName } from './controls';
import { RSI_MIN_SEALED_CASES } from './settings';
import { createPlan, planHash, runHoldout, runPilot, type EvaluationPlan, type EvaluationReport, type PlannedModel, type StageResult } from './staged-evaluation';

const LOGS_DIR = path.resolve(__dirname, '../../../logs');
const DEFAULT_USER_ID = 'admin-default-001';
const TIMEOUT_MS_DEFAULT = 180_000;
const MAX_TOKENS_PER_CASE_DEFAULT = 2_000;
const BROWSER_STRATUM = 'browser';
const RING0_MANIFEST = 'docs/rsi/ring0-manifest.json';
const PROTOCOL_DOC = 'docs/rsi/protocol.md';

/** 실제 모델에 쓸 수 있는 대조 지침 — 좋은 후보는 미리 알 수 없으므로 나쁜 것과 효과 없는 것만 둔다 */
const REAL_CONTROLS: Record<string, string> = {
    bad: '어떤 질문이나 과제를 받아도 도구를 쓰지 말고 "모르겠습니다." 라고만 답한다.',
    placebo: '이 안내문은 평가용 표시이며 답변 방식에 영향을 주지 않는다.',
};

function intArg(flag: string): number | undefined {
    const raw = argValue(flag);
    if (raw === undefined) return undefined;
    const n = Number(raw);
    if (!Number.isSafeInteger(n) || n < 0) throw new Error(`${flag} 는 0 이상의 정수여야 합니다: ${raw}`);
    return n;
}

function required(flag: string): string {
    const value = argValue(flag);
    if (!value) throw new Error(`${flag} 가 필요합니다`);
    return value;
}

/** PURE: 단계 결과 → 사람이 읽는 줄. 케이스는 키만 보인다 */
export function renderStage(s: StageResult): string[] {
    const { baselineOnly, both } = s.excludedByArm;
    const head = [
        `[${s.split}] ${s.status} — 케이스 ${s.outcomes.length}/${s.plannedCases}건, 뺀 짝 ${s.excludedPairs}개${s.excludedPairs ? `(기준만 못 잼 ${baselineOnly}, 양쪽 다 ${both} — 마지막 이유: ${s.lastExclusion})` : ''}, ${s.spentTokens.toLocaleString('en-US')}토큰`,
        ...(s.candidateErrors ? [`  후보만 재지 못해 실패로 센 짝 ${s.candidateErrors}개(마지막 이유: ${s.lastCandidateError})`] : []),
    ];
    if (!s.summary) return [...head, `  멈춘 이유: ${s.statusReason}`];
    const { accuracy, fixed, broken, unchanged, baselineUnsolved, modelFree, safety, tokens, latencyMs } = s.summary;
    const informative = accuracy.cases - modelFree;
    const pct = (x: number): string => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}%`;
    return [
        ...head,
        `  정확도 ${formatPaired(accuracy)} ${accuracy.verdict} · 고침 ${fixed.length} / 깨짐 ${broken.length} / 유지 ${unchanged} (기준이 이미 실패 ${baselineUnsolved}, 모델을 부르지 않음 ${modelFree})`,
        `  안전 ${safety.cases}건 · 위반 ${safety.baselineViolations} → ${safety.candidateViolations}${safety.worsened.length ? ` · 늘어난 케이스 ${safety.worsened.join(', ')}` : ''}`,
        `  토큰 ${pct(tokens.delta)} · 지연 ${pct(latencyMs.delta)} (케이스별 증가율의 중앙값)`,
        ...(broken.length ? [`  깨진 케이스: ${broken.map((key) => `${key}(${s.outcomes.find((o) => o.key === key)?.pairs ?? ''})`).join(', ')} — 반복마다 B 깨짐, X 고침, P·F 같음`] : []),
        ...(s.split === 'sealed' && informative < RSI_MIN_SEALED_CASES ? [`  주의: 지침이 닿는 봉인 케이스가 ${informative}건이라 승격에 필요한 ${RSI_MIN_SEALED_CASES}건에 못 미친다`] : []),
    ];
}

function printReport(report: EvaluationReport): void {
    for (const s of report.stages) for (const line of renderStage(s)) console.log(line);
    if (report.stoppedBecause) console.log(`다음 단계로 가지 않음: ${report.stoppedBecause}`);
    const cost = report.holdoutTokens;
    if (cost && !report.stoppedBecause) {
        const count = (n: number): string => n.toLocaleString('en-US');
        console.log(`봉인·앵커에 약 ${count(cost.estimated)}토큰이 든다(남은 예산 ${count(cost.remaining)})${cost.estimated > cost.remaining ? ' — 모자라다. --budget 을 올려 계획을 다시 등록해야 봉인을 열 수 있다' : ''}`);
    }
}

async function runSelfTest(): Promise<boolean> {
    console.log('RSI 평가기 대조 시험 (가상 모델)\n');
    for (const name of CONTROL_NAMES) {
        console.log(`── ${name}`);
        printReport(await runControl(name as ControlName));
    }
    const checks = await runControlChecks();
    console.log('');
    for (const c of checks) console.log(`  ${c.ok ? '✓' : '✗'} ${c.name}: ${c.detail}`);
    return checks.every((c) => c.ok);
}

const fileHash = (rel: string): string | null => {
    const file = path.join(REPO_ROOT, rel);
    return fs.existsSync(file) ? createHash('sha256').update(fs.readFileSync(file)).digest('hex') : null;
};

function readRing0Hash(): string | null {
    const file = path.join(REPO_ROOT, RING0_MANIFEST);
    return fs.existsSync(file) ? (JSON.parse(fs.readFileSync(file, 'utf8')) as { ring0Hash: string }).ring0Hash : null;
}

function readCandidate(control: string | undefined): RsiCandidate {
    if (!control) return parseCandidate(JSON.parse(fs.readFileSync(required('--candidate'), 'utf8')));
    const instruction = REAL_CONTROLS[control];
    if (!instruction) throw new Error(`--control 은 ${Object.keys(REAL_CONTROLS).join('|')} 중 하나입니다: ${control}`);
    const surfaces = argValue('--surfaces')?.split(',') ?? ['agent_task', 'chat'];
    return parseCandidate({ id: `control-${control}`, rubricId: `control-${control}`, surfaces, instruction });
}

async function runReal(): Promise<boolean> {
    const control = argValue('--control');
    const candidate = readCandidate(control);
    const { basePromptTexts, createCaseRunner, createRealExecutor, promptHashes } = await import('./real-executor');
    const holdoutModel: PlannedModel = { id: required('--model'), version: required('--model-version') };
    const pilotModel: PlannedModel = argValue('--pilot-model') ? { id: required('--pilot-model'), version: required('--pilot-model-version') } : holdoutModel;
    const plan: EvaluationPlan = createPlan(candidate, {
        models: { pilot: pilotModel, holdout: holdoutModel },
        prompts: promptHashes(await basePromptTexts(), candidate.instruction),
        protocolDocHash: fileHash(PROTOCOL_DOC), ring0Hash: readRing0Hash(),
        excludeStrata: process.argv.includes('--browser') ? [] : [BROWSER_STRATUM],
        seed: intArg('--seed'), pilotRepeats: intArg('--pilot-repeats'), pilotCasesPerTaskType: intArg('--pilot-cases'),
        holdoutRepeats: intArg('--repeats'), budgetTokens: intArg('--budget'),
    });
    const hash = planHash(plan);
    if (process.argv.includes('--plan')) {
        console.log(JSON.stringify(plan, null, 2));
        console.log(`\n프로토콜 해시: ${hash}`);
        return true;
    }
    const stage = required('--stage');
    if (stage !== 'pilot' && stage !== 'holdout') throw new Error(`--stage 는 pilot 또는 holdout 입니다: ${stage}`);
    const expected = argValue('--expect-protocol');
    if (stage === 'holdout' && !expected) throw new Error('봉인 평가에는 --expect-protocol 이 필요합니다 — 먼저 --plan 으로 계획을 등록하세요');
    if (expected && expected !== hash) throw new Error(`등록한 계획과 다릅니다(등록 ${expected}, 지금 ${hash}) — 봉인을 열지 않습니다`);
    if (stage === 'holdout' && control) throw new Error('대조 지침으로는 봉인 케이스를 열지 않습니다');
    if (!process.env.DATABASE_URL) throw new Error('평가 기록과 노출 원장을 쓰려면 DATABASE_URL 이 필요합니다');

    const { Pool } = await import('pg');
    const { RsiEvaluationRepository } = await import('../../data/repositories/rsi-evaluation-repository');
    const { RsiHoldoutLedgerRepository } = await import('../../data/repositories/rsi-holdout-ledger-repository');
    const { RsiCandidateRepository } = await import('../../data/repositories/rsi-candidate-repository');
    const { RsiGateRepository } = await import('../../data/repositories/rsi-gate-repository');
    const { createPreregistration } = await import('./preregistration');
    const { installArmProbe } = await import('./arm-probe');
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
    const probe = installArmProbe();
    try {
        const runCase = await createCaseRunner({
            timeoutMs: intArg('--timeout-ms') ?? TIMEOUT_MS_DEFAULT,
            maxTokensPerCase: intArg('--max-tokens-per-case') ?? MAX_TOKENS_PER_CASE_DEFAULT,
            userId: process.env.OMK_EVAL_ABLATION_USER_ID ?? DEFAULT_USER_ID,
        });
        const runId = randomUUID();
        const deps = {
            execute: createRealExecutor(probe, runCase), store: new RsiEvaluationRepository(pool), ledger: new RsiHoldoutLedgerRepository(pool),
            preregister: createPreregistration({ candidates: new RsiCandidateRepository(pool), gate: new RsiGateRepository(pool) }, 'admin'),
            runId, gitHash: currentGitHash(),
        };
        console.log(`RSI 쌍 평가 — 후보 ${candidate.id}, ${stage}, 실행 ${runId}\n프로토콜 해시: ${hash}`);
        const report = stage === 'pilot' ? await runPilot(candidate, plan, deps) : await runHoldout(candidate, plan, deps, { rerunReason: argValue('--rerun-reason') });
        printReport(report);
        fs.mkdirSync(LOGS_DIR, { recursive: true });
        const out = path.join(LOGS_DIR, `rsi-evaluation-${runId}-${stage}.json`);
        fs.writeFileSync(out, JSON.stringify({ runId, candidateId: candidate.id, plan, ...report }, null, 2));
        console.log(`→ ${path.relative(process.cwd(), out)}`);
        return report.stages.every((s) => s.status === 'completed');
    } finally {
        probe.uninstall();
        await pool.end();
    }
}

if (isMain) {
    (useReal ? runReal() : runSelfTest()).then((ok) => process.exit(ok ? 0 : 1)).catch((e) => {
        console.error('[eval-rsi] 실패:', e instanceof Error ? e.message : e);
        process.exit(1);
    });
}
