/**
 * RSI 쌍 평가 CLI.
 *
 *   npm run eval:rsi                       # 대조 시험(CI Gate 13) — 효과를 아는 후보를 가상 모델로 재서 평가기가 옳게 가르는지. LLM·DB 를 쓰지 않는다
 *   npm run eval:rsi -- --real --candidate 후보.json --model <id> --model-version <판> --plan
 *                                          # 평가 계획과 해시를 찍는다(아무것도 돌리지 않는다)
 *   … --stage preflight                      # 모델을 부르지 않고 막힐 것과 예상 비용을 표로 낸다. 하나라도 막히면 종료 코드 1. 재평가를 볼 때는 --reevaluate 를 더한다
 *   … --stage smoke                          # 탐색 케이스 3건 × 1회만 실제 모델로 돌려 배관을 본다. 어떤 판정에도 쓰지 않는다
 *   npm run eval:rsi -- --real --candidate 후보.json --model <id> --model-version <판> --stage pilot
 *   … --stage check-open-conditions          # 봉인을 열 조건(protocol.md 3절)과 잰 값만 보고 끝낸다. 봉인 파일은 읽지 않는다. 하나라도 어긋나면 종료 코드 1
 *   npm run eval:rsi -- --real --candidate 후보.json --model <id> --model-version <판> --stage holdout --expect-protocol <해시>
 *                                          # 봉인 → 앵커. 탐색을 통과한 기록과 위에서 찍은 해시가 있어야 하고, 열기 직전에 후보 표에 사전 등록한다
 *
 *   npm run eval:rsi -- --real --assigned-models   # 지금 작업 역할에 배정된 모델
 *   … --group "<id>=<판>,<id>=<판>" [--run-model <id>]   # 모델군(3개까지)을 계획에 등록하고, 그 가운데 이번에 돌릴 모델을 고른다(생략하면 --model)
 *   … --with-active                              # 후보 혼자가 아니라 지금 적용 중인 지침과 함께 잰다. --plan 과 두 단계에 모두 준다
 *   npm run eval:rsi -- --real --candidate 후보.json --model <id> --model-version <판> --stage reevaluate --plan
 *   … --stage reevaluate --expect-protocol <해시>  # 승격된 후보를 만료 30일 전부터 한 번 더 잰다(봉인만). 계보의 세 번과 따로 세고 원장에는 남는다
 *   npm run eval:rsi -- --real --candidate 후보.json --align pilot|sealed|anchor
 *                                          # 모델마다 잰 기록을 맞춰 coverage·joint 와 범위 권고를 찍는다(모델을 부르지 않는다)
 *
 * 후보 파일: { "id": "…", "rubricId": "근거 루브릭", "parentVersion": "고쳐 쓴 원본의 판(없으면 생략)", "surfaces": ["agent_task" | "chat" | "code_agent"],
 *             "taskTypes": [생략 가능], "instruction": "시스템 프롬프트에 더할 지침" }
 * 봉인을 열 후보는 후보 표(rsi_candidates)에 있어야 한다 — id·rubricId 는 그 표의 값, instruction 은 그 표의 글 그대로다.
 * --control bad|placebo 는 후보 파일 대신 대조 지침을 쓴다(탐색 단계만).
 *
 * 처음 돌리는 순서와 멈추는 법은 docs/rsi/first-run.md 에 있다. 실제 단계는 시작하기 전에 같은 점검을 하고, 막히면 돌리지 않는다.
 * 끊기거나(재시작·네트워크) 중지 신호로 멈춘 평가는 같은 조건(커밋·제한 시간·토큰 상한·환경 변수)에서 같은 명령을 다시 돌리면 이어진다 — 이미 잰 짝은 다시
 * 재지 않고, 봉인 횟수도 늘지 않는다. 이은 횟수와 버린 짝은 기록에 남고, 많으면 승격 게이트가 보류한다. 봉인·앵커는 커밋하지 않은 변경이 있으면 열리지 않는다.
 *   … --stage abandon --rerun-reason "<사유>"   # 이을 수 없게 된 평가를 끝낸다. 봉인을 연 것은 그대로 세고, 케이스를 하나라도 쟀으면 같은 글로 다시 열 수 없다.
 *                                          # 봉인을 마치고 앵커를 열기 전인 것도 끝낸다(봉인을 잰 모델 서버로 돌아갈 수 없을 때)
 *                                          # 단계를 고르지 않는다 — 끊긴 탐색을 끝내려다 앵커를 기다리던 봉인까지 되돌릴 수 없이 끝난다. 시작한 앵커가 있으면 앵커만 끝난다
 *
 * 봉인은 같은 글에 한 번, 같은 루브릭이나 같은 부모에서 나온 후보들에 합해서 세 번까지 열린다(노출 원장으로 센다). 재지 못하고(invalid) 끝난 봉인·앵커를
 * 다시 돌리려면 사람이 --rerun-reason "<사유>" 를 적어야 하고, 사유는 원장에 남는다.
 *
 * 봉인을 열기 전에 향상으로 나올 확률을 예측해 적는다. 예측이 맞는다는 기록이 쌓이면 확률이 낮은 후보는 열지 않는다(거부가 아니다).
 * --ignore-filter 로 그래도 열 수 있고, --judge 를 주면 LLM 판정을 예측에 섞는다. 맞힌 정도는 npm run eval:rsi:predictions 로 본다.
 *
 * 모델: --model 은 봉인에 쓸 배정 모델, --pilot-model·--pilot-model-version 은 탐색에 쓸 모델(생략하면 같은 모델). 실제로 답한 모델이 등록한 모델과
 *       다르면 그 짝을 빼고, 많으면 결과 전체를 쓰지 않는다. 채팅은 이 값으로 모델을 고르고, 에이전트 작업은 실행 계정에 배정된 모델을 쓴다.
 *       --run-model 을 주면 에이전트 작업도 이 프로세스 안에서만 그 모델로 돌린다(배정 표는 고치지 않는다).
 * 조건: --seed · --pilot-repeats · --pilot-cases · --repeats(봉인, 3 이상) · --anchor-repeats(앵커, 봉인 이상 — 게이트 2판부터) · --budget(모델 하나의 토큰) · --group-budget(모델군이 합해서 쓸 토큰) ·
 *       --timeout-ms · --max-tokens-per-case.
 * 코드 에이전트(code_agent)는 openmake_code 의 지시문과 도구를 옮겨 와 샌드박스 안에서 잰다. --code-agent-source <openmake_code 저장소 폴더> 를 주면 옮긴 것이 지금 판과
 *       같은지 견준다(봉인·앵커에는 꼭 준다). 모델은 에이전트 작업과 같이 실행 계정의 에이전트 모델이다. 지침은 1,024 바이트까지다(클라이언트의 상한).
 * 브라우저 과제는 외부 사이트가 필요해 --browser 를 줄 때만 넣는다. 실행 계정은 OMK_EVAL_ABLATION_USER_ID(기본 관리자 시드 계정)다.
 *
 * 전제(--real): .env 의 DB·모델 접속 정보, 마이그레이션 244~251, 에이전트 작업과 코드 에이전트면 샌드박스.
 *
 * @module evaluation/rsi/run-rsi-evaluation
 */
import * as fs from 'fs';
import * as path from 'path';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const isMain = require.main === module;
/** 값을 받는 옵션 */
export const VALUE_ARGS: readonly string[] = [
    '--align', '--anchor-repeats', '--budget', '--candidate', '--code-agent-source', '--control', '--expect-protocol', '--group', '--group-budget', '--max-tokens-per-case', '--model', '--model-version',
    '--pilot-cases', '--pilot-model', '--pilot-model-version', '--pilot-repeats', '--repeats', '--rerun-reason', '--run-model', '--seed', '--stage', '--surfaces', '--timeout-ms',
];
/** 값이 없는 옵션 */
export const SWITCH_ARGS: readonly string[] = ['--assigned-models', '--browser', '--ignore-filter', '--judge', '--plan', '--real', '--reevaluate', '--with-active'];

/** 모르는 인자와 되풀이한 옵션을 거절한다 — 조용히 넘기면 미리 보기로 알고 붙인 `--dry-run` 이나 두 번째 `--stage` 가 무시된 채 봉인이 열린다 */
function assertKnownArgs(args: readonly string[]): void {
    const seen = new Set<string>();
    for (let i = 0; i < args.length; i++) {
        const arg = args[i];
        if (!VALUE_ARGS.includes(arg) && !SWITCH_ARGS.includes(arg)) throw new Error(`모르는 인자입니다: ${arg} — 아무것도 돌리지 않았습니다. 봉인을 열 조건만 보려면 --stage ${CHECK_STAGE} 를 줍니다`);
        if (seen.has(arg)) throw new Error(`${arg} 를 두 번 줬습니다 — 하나만 줍니다. 아무것도 돌리지 않았습니다`);
        seen.add(arg);
        if (VALUE_ARGS.includes(arg) && args[i + 1] !== undefined && !args[i + 1].startsWith('--')) i++;
    }
}

const useReal = process.argv.includes('--real');
const readsAssignments = process.argv.includes('--align') || process.argv.includes('--assigned-models');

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
        const model = argValue('--run-model') ?? (['pilot', 'smoke'].includes(argValue('--stage') ?? '') ? argValue('--pilot-model') ?? argValue('--model') : argValue('--model'));
        // 배정을 읽기만 하는 명령에서는 환경변수의 모델도 배정이다 — 덮어쓰지 않는다
        if (model && !readsAssignments) process.env.LLM_DEFAULT_MODEL = model;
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
import type { Pool } from 'pg';
import { runBesideServer } from '../../config/beside-server';
import { RSI_GATE } from '../../config/rsi-gate';
import { formatPaired } from '../paired-comparison';
import { candidateHash, parseCandidate, type RsiCandidate } from './candidate';
import { readCompanions, renderGuidance, surfacesWithoutRoom, type Companions } from './companion-guidance';
import { CONTROL_NAMES, runControl, runControlChecks, type ControlName } from './controls';
import { runOwner } from './evaluation-resume';
import { renderHeadroom } from './headroom';
import { alignModels, renderAlignment } from './model-alignment';
import { openingConditionsRefusal, renderOpeningConditions } from './opening-conditions';
import { EvaluationPausedError } from './paired-runner';
import { blockersFor, PREFLIGHT_STAGES, preflightSummary, renderPreflight, runPreflight, type PreflightContext, type PreflightReport, type PreflightStage } from './preflight';
import type { ProbeOptions } from './preflight-probes';
import { reevaluationRefusal, runReevaluation } from './reevaluation';
import { readRunConditions } from './run-conditions';
import { RSI_MIN_SEALED_CASES, RSI_STOP_SIGNAL_WINDOW_MS } from './settings';
import { runSmoke } from './smoke';
import { loadSplitManifest, splitManifestHash } from './split-manifest';
import { RSI_SPLITS, type RsiSplit } from './split-types';
import { abandonEvaluation, createPlan, inspectOpeningConditions, planHash, runHoldout, runningModel, runPilot, type EvaluationPlan, type EvaluationReport, type PlannedModel, type StageResult } from './staged-evaluation';

const LOGS_DIR = path.resolve(__dirname, '../../../logs');
const DEFAULT_USER_ID = 'admin-default-001';
const TIMEOUT_MS_DEFAULT = 180_000;
const MAX_TOKENS_PER_CASE_DEFAULT = 2_000;
const ABANDON_STAGE = 'abandon';
const CHECK_STAGE = 'check-open-conditions';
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
    const estimated = (arm: 'baseline' | 'candidate'): number => s.outcomes.reduce((n, o) => n + o[`${arm}EstimatedCalls`], 0);
    const head = [
        `[${s.split}] ${s.status} — 케이스 ${s.outcomes.length}/${s.plannedCases}건, 뺀 짝 ${s.excludedPairs}개${s.excludedPairs ? `(기준만 못 잼 ${baselineOnly}, 양쪽 다 ${both} — 마지막 이유: ${s.lastExclusion})` : ''}, ${s.spentTokens.toLocaleString('en-US')}토큰`,
        ...(s.candidateErrors ? [`  후보만 재지 못해 실패로 센 짝 ${s.candidateErrors}개(마지막 이유: ${s.lastCandidateError})`] : []),
        ...(estimated('baseline') + estimated('candidate') ? [`  토큰을 어림한 호출: 기준 ${estimated('baseline')}번, 후보 ${estimated('candidate')}번 — 도중에 끊기거나 실패한 호출이라 토큰에 어림이 섞였다`] : []),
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
    if (report.stages.length) console.log(renderGuidance(report.guidance));
    if (report.stoppedBecause) console.log(`다음 단계로 가지 않음: ${report.stoppedBecause}`);
    if (report.headroom) for (const line of renderHeadroom(report.headroom)) console.log(line);
    const cost = report.holdoutTokens;
    if (report.conditions && !report.stoppedBecause) for (const line of ['봉인을 열 조건', ...renderOpeningConditions(report.conditions)]) console.log(line);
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

const isStage = (value: string): value is PreflightStage => (PREFLIGHT_STAGES as readonly string[]).includes(value);
/** 봉인을 여는 단계 — 먼저 찍어 둔 계획의 해시를 요구한다 */
const opensHoldout = (stage: PreflightStage): boolean => stage === 'holdout' || stage === 'reevaluate';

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

/** PURE: `<id>=<판>,<id>=<판>` → 모델군. 이름에 `=` 이 들어가지 않는다고 본다 */
export function parseGroup(raw: string | undefined): PlannedModel[] {
    return (raw ?? '').split(',').map((s) => s.trim()).filter(Boolean).map((item) => {
        const [id, version, ...rest] = item.split('=').map((s) => s.trim());
        if (!id || !version || rest.length) throw new Error(`--group 은 "<모델 id>=<판>" 을 쉼표로 이은 것이어야 합니다: ${item}`);
        return { id, version };
    });
}

/** 배정된 모델을 읽는다. --align 이면 이 후보의 기록을 모델끼리 맞춰 보인다 */
async function runModelReport(): Promise<boolean> {
    const split = argValue('--align');
    if (split !== undefined && !(RSI_SPLITS as readonly string[]).includes(split)) throw new Error(`--align 은 ${RSI_SPLITS.join('|')} 중 하나입니다: ${split}`);
    const candidate = split === undefined ? null : readCandidate(argValue('--control'));
    if (!process.env.DATABASE_URL) throw new Error('배정과 평가 기록을 읽으려면 DATABASE_URL 이 필요합니다');
    const { Pool } = await import('pg');
    const { ModelAssignmentsRepository } = await import('../../data/repositories/model-assignments-repo');
    const { RsiEvaluationRepository } = await import('../../data/repositories/rsi-evaluation-repository');
    const { readAssignedModels } = await import('./model-group');
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
    try {
        const assigned = await readAssignedModels(new ModelAssignmentsRepository(pool));
        if (!candidate) {
            for (const m of assigned) console.log(`${m.modelId} — ${m.roles.join('·')}${m.systemWide ? '' : ' (일부 사용자의 배정)'}`);
            return true;
        }
        const rows = await new RsiEvaluationRepository(pool).listByCandidate(candidateHash(candidate));
        const report = alignModels(rows, assigned, { split: split as RsiSplit, splitManifestHash: splitManifestHash(loadSplitManifest()) });
        for (const line of renderAlignment(report)) console.log(line);
        return true;
    } finally {
        await pool.end();
    }
}

/** 이번에 돌릴 모델을 에이전트 작업에 건다 — 배정에 적힌 이름(provider 앞머리)을 찾아 쓴다 */
async function pinRunModel(pool: Pool, modelId: string, candidate: RsiCandidate): Promise<() => void> {
    const { ModelAssignmentsRepository } = await import('../../data/repositories/model-assignments-repo');
    const { canRunChat, pinAgentModel, readAssignedModels } = await import('./model-group');
    const fullId = (await readAssignedModels(new ModelAssignmentsRepository(pool))).find((m) => m.modelId === modelId)?.fullId ?? modelId;
    if (candidate.surfaces.includes('chat') && !canRunChat({ fullId })) throw new Error(`${fullId} 은 외부 모델이라 채팅 케이스를 돌릴 수 없습니다 — 채팅을 뺀 후보로 재야 합니다`);
    return pinAgentModel(fullId);
}

/** 적용 중인 지침을 읽는다. 그것이 자리를 채워 후보가 실리지 않으면 잴 것이 없으므로 멈춘다 */
async function loadCompanions(candidate: RsiCandidate, modelIds: readonly string[]): Promise<Companions> {
    if (!process.env.DATABASE_URL) throw new Error('적용 중인 지침을 읽으려면 DATABASE_URL 이 필요합니다');
    const { Pool } = await import('pg');
    const { RsiPromotionRepository } = await import('../../data/repositories/rsi-promotion-repository');
    const { installArmProbe } = await import('./arm-probe');
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
    const probe = installArmProbe();
    try {
        const companions = await readCompanions(new RsiPromotionRepository(pool), candidate);
        for (const modelId of new Set(modelIds)) {
            const full = await surfacesWithoutRoom(probe, candidate, companions, modelId);
            if (full.length) throw new Error(`적용 중인 지침이 자리를 채워 이 후보는 실리지 않습니다(${full.join(', ')}, 모델 ${modelId}) — 지침을 거두거나 --with-active 없이 혼자 재야 합니다`);
        }
        return companions;
    } finally {
        probe.uninstall();
        await pool.end();
    }
}

/** 재평가할 후보의 만료일 — 적용 중이 아니거나 아직 이르면 멈춘다 */
async function loadReevaluation(candidate: RsiCandidate): Promise<{ expiresAt: string }> {
    if (!process.env.DATABASE_URL) throw new Error('적용 중인 후보를 읽으려면 DATABASE_URL 이 필요합니다');
    const { Pool } = await import('pg');
    const { RsiEvaluationRepository } = await import('../../data/repositories/rsi-evaluation-repository');
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    try {
        const window = await new RsiEvaluationRepository(pool).getPromotionWindow(candidate.id);
        const refusal = reevaluationRefusal(window, new Date());
        if (!window || refusal) throw new Error(refusal ?? '적용 중인 후보가 아니다');
        return { expiresAt: window.expiresAt };
    } finally {
        await pool.end();
    }
}

/** 터미널이나 관리 도구의 중지 신호 — 처음에는 잰 데까지를 남기고 멈추고, RSI_STOP_SIGNAL_WINDOW_MS 가 지난 뒤 한 번 더 오면 곧바로 끝낸다 */
export function watchStopSignals(): { shouldStop: () => boolean; dispose: () => void } {
    let askedAt: number | null = null;
    const onSignal = (): void => {
        if (askedAt !== null && performance.now() - askedAt >= RSI_STOP_SIGNAL_WINDOW_MS) process.exit(1);
        if (askedAt !== null) return;
        askedAt = performance.now();
        console.log(`\n멈춘다 — 지금 도는 실행이 끝나면 잰 데까지를 남기고 끝낸다. 재던 짝은 버린 짝으로 남는다(봉인·앵커는 ${RSI_GATE.MAX_DISCARDED_PAIRS}개를 넘으면 승격이 보류된다). 곧바로 끝내려면 ${RSI_STOP_SIGNAL_WINDOW_MS / 1000}초 뒤에 한 번 더 보낸다.`);
    };
    for (const signal of ['SIGINT', 'SIGTERM'] as const) process.on(signal, onSignal);
    return { shouldStop: () => askedAt !== null, dispose: () => { for (const signal of ['SIGINT', 'SIGTERM'] as const) process.off(signal, onSignal); } };
}

/** 사전 점검. 표는 점검만 할 때 전부, 실제 단계 앞에서는 괜찮지 않은 것과 비용만 보인다 */
async function checkBeforeRun(stage: PreflightStage, context: PreflightContext, options: Omit<ProbeOptions, 'repoRoot' | 'codeAgentSource'>): Promise<boolean> {
    const { createPreflightProbes } = await import('./preflight-probes');
    const report = await runPreflight(context, createPreflightProbes(context, { ...options, repoRoot: REPO_ROOT, codeAgentSource: argValue('--code-agent-source') }));
    const shown: PreflightReport = stage === 'preflight' ? report : { ...report, items: report.items.filter((i) => i.status !== 'ok') };
    for (const line of renderPreflight(shown, context.plan)) console.log(line);
    console.log(`\n${preflightSummary(report.items, stage, context.plan)}`);
    return blockersFor(report.items, stage).length === 0;
}

/** 이을 수 없게 된 평가를 끝낸다. 계획은 만들지 않는다 — 시작할 때와 조건이 달라져서 끝내는 것이다 */
async function runAbandon(candidate: RsiCandidate): Promise<boolean> {
    if (!process.env.DATABASE_URL) throw new Error('평가 기록을 고치려면 DATABASE_URL 이 필요합니다');
    const { Pool } = await import('pg');
    const { RsiEvaluationRepository } = await import('../../data/repositories/rsi-evaluation-repository');
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 3 });
    try {
        const ended = await abandonEvaluation({ candidateHash: candidateHash(candidate) }, { id: argValue('--run-model') ?? required('--model') }, required('--rerun-reason'), { store: new RsiEvaluationRepository(pool) });
        for (const e of ended) console.log(`${e.split} 평가(실행 ${e.runId})를 끝냈다 — ${e.beforeAnchor ? '봉인의 결과와 연 횟수는 그대로 남고, 앵커는 열지 않는다. 앵커가 없어 승격되지 않으며 같은 글로 다시 열 수 없다' : e.candidateRan ? '후보를 돌려 본 것이라 결과를 본 것으로 센다. 봉인이면 같은 글로 다시 열 수 없다' : e.split === 'anchor' ? '후보를 한 번도 돌리지 못했다. 봉인은 그대로다. 봉인을 잰 모델 서버에서 사유를 적고 앵커를 다시 열 수 있다. 봉인까지 끝내려면 이 명령을 한 번 더 돌린다' : '후보를 한 번도 돌리지 못했다. 봉인이면 사유를 적고 다시 열 수 있다'}`);
        if (!ended.length) console.log('끝낼 평가가 없다 — 이 후보와 모델에 끊긴 평가도, 봉인을 통과하고 앵커만 남은 평가도 없다');
        return ended.length > 0;
    } finally {
        await pool.end();
    }
}

/**
 * 봉인을 열 조건을 찍는다. 평가 기록만 읽는다 — 점검(preflight)과 실행 조건은 해시를 내느라 봉인 파일까지 읽으므로, 봉인 단계도 그 둘보다 이것을 먼저 부른다.
 * 봉인을 이미 시작했으면 null
 */
async function showOpeningConditions(candidate: RsiCandidate, plan: EvaluationPlan, hash: string, runModelId: string | undefined): Promise<{ met: boolean } | null> {
    if (!process.env.DATABASE_URL) throw new Error('탐색 기록을 읽으려면 DATABASE_URL 이 필요합니다');
    const { Pool } = await import('pg');
    const { RsiEvaluationRepository } = await import('../../data/repositories/rsi-evaluation-repository');
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
    try {
        const conditions = await inspectOpeningConditions(candidate, plan, { store: new RsiEvaluationRepository(pool), runModelId });
        console.log(`봉인을 열 조건 — 후보 ${candidate.id}. 탐색 기록만 읽고, 봉인은 열지 않는다\n프로토콜 해시: ${hash}\n`);
        for (const line of renderOpeningConditions(conditions)) console.log(line);
        return conditions && { met: openingConditionsRefusal(conditions) === null };
    } finally {
        await pool.end();
    }
}

export async function runReal(): Promise<boolean> {
    assertKnownArgs(process.argv.slice(2));
    // 서버의 DB 와 docker 를 함께 쓴다 — 서버의 것을 정리하지 않고, 서버가 다시 떠도 재던 컨테이너가 지워지지 않게 한다
    runBesideServer();
    if (readsAssignments) return runModelReport();
    const control = argValue('--control');
    const candidate = readCandidate(control);
    const planOnly = process.argv.includes('--plan');
    const stage = planOnly ? argValue('--stage') : required('--stage');
    if (stage === ABANDON_STAGE) return runAbandon(candidate);
    if (stage !== undefined && stage !== CHECK_STAGE && !isStage(stage)) throw new Error(`--stage 는 ${[...PREFLIGHT_STAGES, CHECK_STAGE, ABANDON_STAGE].join('|')} 중 하나입니다: ${stage}`);
    const { basePromptTexts, codeAgentPromptTexts, createCaseRunner, createRealExecutor, promptHashes, removeLeftoverTasks, removeLeftoverWorkspaces } = await import('./real-executor');
    const holdoutModel: PlannedModel = { id: required('--model'), version: required('--model-version') };
    const registeredPilot: PlannedModel = argValue('--pilot-model') ? { id: required('--pilot-model'), version: required('--pilot-model-version') } : holdoutModel;
    const group = parseGroup(argValue('--group'));
    const runModelId = argValue('--run-model');
    const smoke = stage === 'smoke';
    // 연기 시험은 모델 하나만 본다 — 모델군에서는 이번에 돌릴 모델이다. 다른 단계의 예산·반복은 쓰지 않는다
    const pilotModel = (smoke ? group.find((m) => m.id === runModelId) : undefined) ?? registeredPilot;
    const reevaluates = stage === 'reevaluate' || (stage === 'preflight' && process.argv.includes('--reevaluate'));
    const companions = process.argv.includes('--with-active') ? await loadCompanions(candidate, [pilotModel, holdoutModel, ...group].map((m) => m.id)) : undefined;
    const plan: EvaluationPlan = createPlan(candidate, {
        models: { pilot: pilotModel, holdout: holdoutModel }, companions,
        ...(reevaluates ? { reevaluation: await loadReevaluation(candidate) } : {}),
        prompts: promptHashes([...await basePromptTexts(), ...codeAgentPromptTexts(candidate.surfaces)], candidate.instruction, companions && { companions, surfaces: candidate.surfaces }),
        protocolDocHash: fileHash(PROTOCOL_DOC), ring0Hash: readRing0Hash(),
        excludeStrata: process.argv.includes('--browser') ? [] : [BROWSER_STRATUM],
        seed: intArg('--seed'), pilotRepeats: intArg('--pilot-repeats'), pilotCasesPerTaskType: intArg('--pilot-cases'),
        holdoutRepeats: intArg('--repeats'), anchorRepeats: intArg('--anchor-repeats'),
        ...(smoke ? { smoke } : { budgetTokens: intArg('--budget'), group, groupBudgetTokens: intArg('--group-budget') }),
    });
    const hash = planHash(plan);
    if (planOnly) {
        console.log(JSON.stringify(plan, null, 2));
        console.log(`\n프로토콜 해시: ${hash}`);
        return true;
    }
    if (stage === undefined) throw new Error('--stage 가 필요합니다');
    const expected = argValue('--expect-protocol');
    const checksConditions = stage === CHECK_STAGE;
    if (!checksConditions && opensHoldout(stage) && !expected) throw new Error('봉인 평가에는 --expect-protocol 이 필요합니다 — 먼저 --plan 으로 계획을 등록하세요');
    if (expected && !smoke && expected !== hash) throw new Error(`등록한 계획과 다릅니다(등록 ${expected}, 지금 ${hash}) — 봉인을 열지 않습니다`);
    if (control && (checksConditions || opensHoldout(stage))) throw new Error('대조 지침으로는 봉인 케이스를 열지 않습니다');
    if (checksConditions) return (await showOpeningConditions(candidate, plan, hash, runModelId))?.met ?? false;
    if (stage !== 'preflight' && !process.env.DATABASE_URL) throw new Error('평가 기록과 노출 원장을 쓰려면 DATABASE_URL 이 필요합니다');
    // 이미 시작한 봉인을 잇는 것이면 조건을 다시 묻지 않는다. 재평가는 탐색 없이 봉인만 잰다
    if (stage === 'holdout' && (await showOpeningConditions(candidate, plan, hash, runModelId))?.met === false) return false;

    const { Pool } = await import('pg');
    const running = runningModel(smoke || stage === 'pilot' ? 'pilot' : 'sealed', plan, { runModelId });
    const userId = process.env.OMK_EVAL_ABLATION_USER_ID ?? DEFAULT_USER_ID;
    const limits = { timeoutMs: intArg('--timeout-ms') ?? TIMEOUT_MS_DEFAULT, maxTokensPerCase: intArg('--max-tokens-per-case') ?? MAX_TOKENS_PER_CASE_DEFAULT };
    const rereadConditions = () => readRunConditions({ repoRoot: REPO_ROOT, env: process.env, ...limits });
    const conditions = await rereadConditions();
    const context: PreflightContext = { candidate, plan, running, usesJudge: process.argv.includes('--judge'), rerunReason: argValue('--rerun-reason') };
    if (stage === 'preflight') {
        const pool = process.env.DATABASE_URL ? new Pool({ connectionString: process.env.DATABASE_URL, max: 2 }) : null;
        const unpin = runModelId && pool ? await pinRunModel(pool, runModelId, candidate) : undefined;
        console.log(`RSI 사전 점검 — 후보 ${candidate.id}, 모델 ${running.id}(${running.version})\n프로토콜 해시: ${hash}\n`);
        return checkBeforeRun(stage, context, { pool, conditions, userId, runModelId }).finally(async () => { unpin?.(); await pool?.end(); });
    }

    const { RsiEvaluationRepository } = await import('../../data/repositories/rsi-evaluation-repository');
    const { RsiHoldoutLedgerRepository } = await import('../../data/repositories/rsi-holdout-ledger-repository');
    const { RsiCandidateRepository } = await import('../../data/repositories/rsi-candidate-repository');
    const { RsiGateRepository } = await import('../../data/repositories/rsi-gate-repository');
    const { createPreregistration } = await import('./preregistration');
    const { RsiParetoRepository } = await import('../../data/repositories/rsi-pareto-repository');
    const { archiveEvaluations } = await import('./run-rsi-pareto');
    const { RsiPredictionRepository } = await import('../../data/repositories/rsi-prediction-repository');
    const { createOutcomeFilter } = await import('./outcome-filter');
    const { createOutcomeJudge } = await import('./outcome-judge');
    const { installArmProbe } = await import('./arm-probe');
    // 잠금이 연결 하나를 끝까지 쥔다. 짝 하나가 몇 분이라 그 연결은 오래 논다 — 중간의 장비가 끊지 않게 살려 둔다
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 4, keepAlive: true });
    // 쉬는 연결이 끊겼다고 도는 평가를 죽이지 않는다 — 다음 질의가 새로 잇거나, 못 이으면 그 자리에서 멈춘다
    pool.on('error', (e) => console.warn(`[eval-rsi] DB 연결이 끊겼다: ${e.message}`));
    const probe = installArmProbe();
    const stop = watchStopSignals();
    let unpin: (() => void) | undefined;
    try {
        if (runModelId) unpin = await pinRunModel(pool, runModelId, candidate);
        const store = new RsiEvaluationRepository(pool);
        const ready = await checkBeforeRun(stage, context, { pool, conditions, userId, runModelId });
        // 점검이 막아도 치운다 — 봉인 과제의 목표 글이 작업 표에 남아 있을 수 있다. DB 가 막힌 것이면 점검이 이미 알렸다
        const removed = await pool.query('SELECT 1').then(() => removeLeftoverTasks(store)).catch((e: unknown) => { if (ready) throw e; return 0; });
        if (removed) console.log(`강제로 끝난 앞의 실행이 남긴 작업 ${removed}개를 지웠다`);
        const workspaces = await removeLeftoverWorkspaces(store).catch((e: unknown) => { if (ready) throw e; return { removed: 0, left: [] }; });
        if (workspaces.removed) console.log(`강제로 끝난 앞의 실행이 남긴 코드 에이전트 작업 폴더 ${workspaces.removed}개를 지웠다`);
        if (workspaces.left.length) console.warn(`지우지 못한 작업 폴더가 있다 — 봉인 케이스가 들어 있을 수 있으니 docker 를 살린 뒤 지운다: ${workspaces.left.join(', ')}`);
        if (!ready) return false;
        const runCase = await createCaseRunner({ ...limits, userId, owner: runOwner(plan) });
        const runId = randomUUID();
        const deps = {
            shouldStop: stop.shouldStop, notify: (message: string) => console.log(message),
            execute: createRealExecutor(probe, runCase, { companions }), store, ledger: new RsiHoldoutLedgerRepository(pool),
            preregister: createPreregistration({ candidates: new RsiCandidateRepository(pool), gate: new RsiGateRepository(pool) }, 'admin'),
            runId, conditions, rereadConditions, ...(runModelId ? { runModelId } : {}),
            beforeSealed: createOutcomeFilter(new RsiPredictionRepository(pool), {
                override: process.argv.includes('--ignore-filter'), ...(process.argv.includes('--judge') ? { judge: createOutcomeJudge(pool) } : {}),
            }),
        };
        console.log(`RSI 쌍 평가 — 후보 ${candidate.id}, ${stage}${runModelId ? `, 모델 ${runModelId}` : ''}, 실행 ${runId}\n프로토콜 해시: ${hash}`);
        const rerun = { rerunReason: argValue('--rerun-reason') };
        const report = smoke ? await runSmoke(candidate, plan, deps)
            : stage === 'pilot' ? await runPilot(candidate, plan, deps)
                : stage === 'holdout' ? await runHoldout(candidate, plan, deps, rerun)
                    : await runReevaluation(candidate, plan, { ...deps, promotionWindow: (id) => store.getPromotionWindow(id) }, rerun);
        if (smoke) {
            for (const line of report.stages.flatMap(renderStage)) console.log(line);
            console.log(report.stoppedBecause ? `연기 시험 실패 — ${report.stoppedBecause}` : '연기 시험 통과 — 배관이 이어져 있다. 위의 정확도는 판정에 쓰지 않는다. 다음은 --stage preflight 로 비용을 다시 보고 --stage pilot 이다');
            return report.stoppedBecause === null;
        }
        printReport(report);
        // 평가는 이미 기록됐다 — 보관이 실패해도 결과를 버리지 않고, 다음 실행이나 eval:rsi:pareto 가 밀린 것을 넣는다
        await archiveEvaluations(new RsiParetoRepository(pool)).catch((e) =>
            console.warn(`[eval-rsi] Pareto 보관에 넣지 못했다(npm run eval:rsi:pareto 로 다시): ${e instanceof Error ? e.message : e}`));
        fs.mkdirSync(LOGS_DIR, { recursive: true });
        // 이어 돌렸으면 처음 시작한 실행의 번호다
        const recorded = report.stages[0]?.runId ?? runId;
        const out = path.join(LOGS_DIR, `rsi-evaluation-${recorded}-${stage}.json`);
        fs.writeFileSync(out, JSON.stringify({ candidateId: candidate.id, plan, ...report, runId: recorded }, null, 2));
        console.log(`→ ${path.relative(process.cwd(), out)}`);
        return report.stages.every((s) => s.status === 'completed');
    } catch (e) {
        if (!(e instanceof EvaluationPausedError) || smoke) throw e;
        console.log(`\n멈췄다: ${e.message}\n잰 것이 있으면 평가 기록에 남아 있다. 같은 조건(커밋·선택지·환경 변수)으로 같은 명령을 다시 돌리면 이어진다.`);
        return false;
    } finally {
        stop.dispose();
        unpin?.();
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
