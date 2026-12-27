/**
 * 실제 모델로 돌리기 전의 점검 — 모델을 부르지 않고, 막힐 것을 봉인을 열기 전에 찾는다.
 *
 * 봉인을 연 뒤에 막히면 되돌릴 수 없다(같은 글은 한 번, 한 계보는 세 번이다). 그래서 등록할 수 없는 후보, 게이트가 글의 형식만으로 물릴 후보,
 * 모자란 예산, 다른 모델이 배정된 실행 계정 같은 것을 먼저 본다. 봉인을 열 수 있는지는 실행기와 같은 함수(inspectHoldout)로 본다 — 여기서 된다고 한 것이
 * 실행기에서 막히지 않게.
 *
 * 확인하는 일(DB·파일·프로세스)은 주입받는다(PreflightProbes, 실제 것은 preflight-probes). 확인이 던지면 그 항목은 막힘이다 — 모르는 것을 괜찮다고 하지 않는다.
 *
 * @module evaluation/rsi/preflight
 */
import { RSI_GATE } from '../../config/rsi-gate';
import type { RsiEvaluationRow } from '../../data/repositories/rsi-evaluation-repository';
import type { RsiCandidate } from './candidate';
import { CODE_AGENT_SOURCE } from './code-agent-contract';
import type { EvaluationPlan, PlannedModel } from './evaluation-plan';
import { interruptedTooOften, resumedRun } from './evaluation-resume';
import { PILOT_PASSED } from './opening-conditions';
import type { TokenBudget } from './paired-runner';
import type { ReevaluationState } from './reevaluation';
import { RSI_CANDIDATE_MAX_CHARS, RSI_MAX_SEALED_OPENINGS, RSI_MIN_SEALED_CASES, RSI_RERUN_REASON_MIN_CHARS, RSI_SMOKE } from './settings';
import { estimateStage, groupTokens, type StageCost } from './stage-cost';
import { HOLDOUT_REASON_NEEDED, type HoldoutState } from './staged-evaluation';
import { HOLDOUT_SPLITS } from './split-types';

/**
 * 무엇을 막는가 — run 은 모델을 부르는 모든 단계, evaluate 는 연기 시험을 뺀 단계(결과를 쓸 수 없게 된다), holdout 은 봉인을 여는 단계.
 * 단계는 자기 것과 그보다 앞의 것에만 막힌다.
 */
const SCOPES = ['run', 'evaluate', 'holdout'] as const;
export type PreflightScope = (typeof SCOPES)[number];
export const PREFLIGHT_STAGES = ['preflight', 'smoke', 'pilot', 'holdout', 'reevaluate'] as const;
export type PreflightStage = (typeof PREFLIGHT_STAGES)[number];
const STAGE_SCOPE: Record<PreflightStage, PreflightScope> = { smoke: 'run', pilot: 'evaluate', holdout: 'holdout', reevaluate: 'holdout', preflight: 'holdout' };

export interface PreflightItem {
    name: string;
    status: 'ok' | 'warn' | 'block';
    detail: string;
    scope: PreflightScope;
}

export interface PreflightContext {
    candidate: RsiCandidate;
    plan: EvaluationPlan;
    /** 이번에 돌릴 모델 */
    running: PlannedModel;
    /** 봉인 예측에 LLM 판정을 섞는가(--judge) */
    usesJudge: boolean;
    rerunReason?: string;
}

/** 관리자 화면에 저장된 모델 서버 설정 가운데 평가가 쓰는 값과 다른 것과, 풀지 못해 견주지 못한 것 — 이름만 */
export interface ModelServerGap { differs: string[]; unreadable: string[] }

export interface PreflightProbes {
    env: NodeJS.ProcessEnv;
    /** 아직 적용되지 않은 RSI 마이그레이션 */
    pendingMigrations(): Promise<string[]>;
    /** 한 연결에서 잡은 잠금이 다른 연결을 막는가 */
    sessionLocksHold(): Promise<boolean>;
    /** Ring 0 검증 — 맞으면 null, 아니면 무엇이 다른가 */
    ring0Problem(): Promise<string | null>;
    /** 봉인을 이 커밋과 작업 트리로 열 수 없는 이유 */
    treeProblem(): Promise<string | null>;
    registrationRefusal(): Promise<string | null>;
    /** 게이트가 글의 형식만으로 물릴 이유 — 점수와 관계없이 떨어진다 */
    formProblems(): Promise<string[]>;
    /** 관리자가 직접 쓴 후보인가 */
    written?(): Promise<boolean>;
    holdout(): Promise<HoldoutState>;
    reevaluation(): Promise<ReevaluationState>;
    /** 후보를 제안한 모델 — 사람이 썼으면 null */
    proposalModel(): Promise<string | null>;
    judgeModel(): Promise<string>;
    /** 실행 계정의 에이전트 작업이 실제로 부를 모델 */
    agentModel(): Promise<{ modelId: string; degraded?: string }>;
    modelServerGap(): Promise<ModelServerGap>;
    /** 게이트웨이가 내놓는 모델 목록 — 목록만 읽는다 */
    gatewayModels(): Promise<string[]>;
    accountExists(): Promise<boolean>;
    /** 실행 계정에 쌓인 것 가운데 답에 닿는 것 — 계획에도 실행 조건에도 적히지 않는다 */
    accountProblem(): Promise<string | null>;
    /** openmake_code 저장소의 지금 파일과 다른 것 — 폴더를 주지 않아 보지 못했으면 null */
    codeAgentDrift(): string[] | null;
    /** 샌드박스를 쓸 수 없는 이유 */
    sandboxProblem(): Promise<string | null>;
    /** 봉인한 뒤 내용이 바뀐 케이스 */
    driftedCases(): string[];
    /** 이 후보가 남긴 연기 시험·탐색의 케이스별 집계 — 비용 어림에 쓴다 */
    measured(): Promise<RsiEvaluationRow['caseResults']>;
}

export interface PreflightReport { items: PreflightItem[]; stages: StageCost[]; smoke: StageCost }

type Verdict = Pick<PreflightItem, 'status' | 'detail'>;
const ok = (detail: string): Verdict => ({ status: 'ok', detail });
const warn = (detail: string): Verdict => ({ status: 'warn', detail });
const block = (detail: string): Verdict => ({ status: 'block', detail });
const count = (n: number): string => n.toLocaleString('en-US');

const MIGRATIONS_SHOWN = 3;

/** 계정에서 막혔을 때 갈 곳 */
export const EVAL_ACCOUNT_GUIDE = '평가 전용 계정을 새로 만들고 그 id 를 OMK_EVAL_ABLATION_USER_ID 에 적는다. 관리자로 로그인한 화면에서 비밀번호 없이 만들 수 있다(docs/rsi/first-run.md 의 "실행 계정 만들기")';

/** 없으면 시작할 수 없는 것과, 없으면 기본값으로 도는 것 */
const REQUIRED_ENV = ['DATABASE_URL', 'JWT_SECRET'] as const;
const OPTIONAL_ENV = ['LLM_BASE_URL', 'LLM_API_KEY', 'TOKEN_ENCRYPTION_KEY', 'TASK_SANDBOX_ENABLED', 'TASK_SANDBOX_IMAGE', 'TASK_SANDBOX_ROOT', 'DOCKER_HOST', 'OMK_JUDGE_MODEL', 'OMK_EVAL_ABLATION_USER_ID'] as const;
const RSI_MIGRATION_RE = /^\d+_rsi_/;

/** 값은 어디에도 싣지 않는다 — 이름과 있음/없음만 */
function checkEnv(env: NodeJS.ProcessEnv): Verdict {
    const has = (name: string): boolean => Boolean(env[name]?.trim());
    const show = (names: readonly string[]): string => names.map((name) => `${name} ${has(name) ? '있음' : '없음'}`).join(', ');
    const list = `필수 — ${show(REQUIRED_ENV)} · 없어도 되는 것(기본값으로 돈다) — ${show(OPTIONAL_ENV)}`;
    return REQUIRED_ENV.every(has) ? ok(list) : block(list);
}

/** 평가는 DB 에 붙기만 하고 아무것도 적용하지 않는다. RSI 의 표가 없으면 돌 수 없고, 다른 것이 없으면 이 폴더가 서버보다 새 판이다 */
function checkMigrations(pending: readonly string[]): Verdict {
    const rsi = pending.filter((f) => RSI_MIGRATION_RE.test(f));
    if (rsi.length) return block(`적용되지 않은 것: ${rsi.join(', ')}`);
    return pending.length
        ? warn(`RSI 의 것은 모두 적용돼 있다. 다른 것 ${pending.length}개가 적용되지 않았다(${pending.slice(0, MIGRATIONS_SHOWN).join(', ')}) — 이 폴더가 서버보다 새 판이다. 서버와 같은 판에서 돌린다`)
        : ok('모두 적용돼 있다');
}

function checkOpenings(s: HoldoutState): Verdict {
    const used = `같은 계보에서 ${s.sealedOpenings}번 열었다(남은 횟수 ${Math.max(0, RSI_MAX_SEALED_OPENINGS - s.sealedOpenings)}번)`;
    if (s.openingRefusal) return block(s.openingRefusal);
    if (s.unfinished) {
        const { run } = resumedRun(s.unfinished, []);
        const resuming = `${used} · 끊긴 ${s.unfinished.split} 평가(실행 ${s.unfinished.runId})를 이어 돌린다 — 새로 여는 것이 아니다. 이어 돌리기 ${run.resumes}번째, 버린 짝 ${run.discarded.length}개`;
        return interruptedTooOften(run) ? warn(`${resuming} — 상한(${RSI_GATE.MAX_RESUMES}번·${RSI_GATE.MAX_DISCARDED_PAIRS}개)을 넘어 끝까지 재도 승격이 보류된다`) : ok(resuming);
    }
    return ok(`${used}${s.sealedBefore ? ' · 봉인은 마쳤고 앵커만 남았다' : ''}`);
}

const checkReason = (needed: string | null, reason: string | undefined): Verdict =>
    (needed && (reason?.trim().length ?? 0) < RSI_RERUN_REASON_MIN_CHARS ? block(`${needed} — --rerun-reason`) : ok(needed ? '사유가 있다' : '필요 없다'));

function checkPilot(s: HoldoutState): Verdict {
    if (s.pilotRefusal) return s.pilot ? block(s.pilotRefusal) : warn('같은 계획으로 끝낸 탐색이 아직 없다 — 다음은 --stage pilot 이다');
    return ok(`통과한 탐색이 있다(실행 ${s.pilot?.runId}) — 다음은 --stage holdout 이다`);
}

/** 탐색을 통과했는지는 '탐색' 이 본다 — 여기서는 나머지 조건을 잰 값과 함께 보인다 */
function checkOpeningConditions({ conditions, pilot }: HoldoutState): Verdict {
    if (!conditions) return ok('봉인을 이미 시작했다 — 다시 묻지 않는다');
    const rest = conditions.filter((c) => c.name !== PILOT_PASSED);
    const unmet = rest.filter((c) => !c.met);
    const list = (cs: typeof rest): string => cs.map((c) => `${c.name} ${c.detail}`).join(' / ');
    if (!pilot) return warn(`탐색을 잰 뒤에 본다. ${list(rest)}`);
    return unmet.length ? block(list(unmet)) : ok(list(rest));
}

/** 위의 '모델 서버 설정' 은 지금의 .env 가 운영과 같은지를, 이것은 탐색을 그 서버로 쟀는지를 본다 */
function checkPilotServer(s: HoldoutState): Verdict {
    if (s.sealedBefore) return ok('봉인을 이미 시작했다 — 다시 묻지 않는다');
    if (!s.pilot) return warn('탐색을 잰 뒤에 본다');
    return s.modelServerRefusal ? block(s.modelServerRefusal) : ok('탐색을 잴 때와 주소가 같다');
}

/** 앵커를 처음 열 차례에만 막는다 — 봉인과 앵커는 한 판정의 두 조건이라 같은 서버로 잰다 */
function checkSealedServer(s: HoldoutState): Verdict {
    return s.anchorServerRefusal ? block(s.anchorServerRefusal) : ok('앵커를 처음 열 차례가 아니거나, 봉인을 잴 때와 주소가 같다');
}

/** 판정 모델이 후보를 지은 모델이나 재는 모델과 같으면 제 답을 제가 매기는 셈이다 */
function checkJudge(c: PreflightContext, judge: string, proposal: string | null): Verdict {
    const measured = [c.plan.pilot.model, c.plan.holdout.model, ...(c.plan.group ?? [])].map((m) => m.id);
    const same = [...(measured.includes(judge) ? ['평가 대상 모델'] : []), ...(proposal !== null && proposal === judge ? ['후보를 제안한 모델'] : [])];
    const who = `판정 ${judge || '(배정 없음)'} · 제안 ${proposal ?? '기록 없음(사람이 썼거나 표에 없다)'} · 평가 대상 ${[...new Set(measured)].join(', ')}`;
    if (!c.usesJudge) return ok(`LLM 판정을 쓰지 않는다. ${who}${same.length ? ` — --judge 를 주면 막힌다(${same.join('·')}과 같다)` : ''}`);
    if (!judge) return block(`판정 역할에 모델이 없다. ${who}`);
    return same.length ? block(`판정 모델이 ${same.join('·')}과 같다 — 관리자 화면의 모델 배정 관리(또는 OMK_JUDGE_MODEL)에서 '목표 판정'(judge)에 다른 모델을 배정하거나 --judge 를 뺀다. ${who}`) : ok(who);
}

/** 에이전트 작업과 코드 에이전트는 실행 계정의 에이전트 모델로, 샌드박스 안에서 돈다 */
const usesAgentModel = ({ surfaces }: RsiCandidate): boolean => surfaces.includes('agent_task') || surfaces.includes('code_agent');

/** 옮겨 온 지시문·도구 설명이 지금의 openmake_code 와 같은가 — 다르면 쓰이지 않는 에이전트를 잰다 */
function checkCodeAgentSource(drift: string[] | null): Verdict {
    if (drift === null) return block(`openmake_code ${CODE_AGENT_SOURCE.commit.slice(0, 9)} 에서 옮긴 것이 지금 판과 같은지 보지 않았다 — 봉인·앵커를 열려면 --code-agent-source <openmake_code 저장소 폴더> 를 준다`);
    return drift.length ? block(`openmake_code 와 다른 파일이 있다: ${drift.join(', ')} — evaluation/rsi/code-agent-*.ts 를 맞춘다`) : ok('openmake_code 의 지금 파일과 같다');
}

async function checkRunningModel(c: PreflightContext, p: PreflightProbes): Promise<Verdict> {
    const problems: string[] = [];
    if (usesAgentModel(c.candidate)) {
        const { modelId, degraded } = await p.agentModel();
        if (modelId !== c.running.id) problems.push(`실행 계정의 에이전트 모델은 ${modelId} 이다${degraded ? `(${degraded})` : ''} — 배정을 바꾸거나 --run-model ${c.running.id} 을 준다`);
    }
    if (c.candidate.surfaces.includes('chat')) {
        const listed = await p.gatewayModels();
        if (!listed.includes(c.running.id)) problems.push(`게이트웨이의 모델 목록(${listed.length}개)에 ${c.running.id} 이 없다`);
    }
    // 다른 모델이 답한 짝은 모두 빠진다 — 돌려 봐야 결과가 없다
    if (problems.length) return block(problems.join(' · '));
    const other = c.plan.pilot.model.id !== c.plan.holdout.model.id ? ` 탐색(${c.plan.pilot.model.id})과 봉인(${c.plan.holdout.model.id})의 모델이 다르다 — 단계마다 그 모델이 배정돼 있어야 한다` : '';
    return other ? warn(`${c.running.id}.${other}`) : ok(c.running.id);
}

/**
 * 서버는 관리자 화면에 저장된 값을 .env 보다 먼저 쓰고, 평가는 .env 만 읽는다. 탐색은 일부러 다른 서버로 재기도 하므로 알리기만 하고(범위 holdout),
 * 되돌릴 수 없는 봉인은 막는다 — 운영과 다른 서버로 연 봉인은 다시 열 수 없다. 견주지 못한 것도 같다고 하지 않는다.
 */
function checkModelServer({ differs, unreadable }: ModelServerGap): Verdict {
    const problems = [
        ...(differs.length ? [`관리자 화면에 저장된 값이 이 폴더의 것과 다르다: ${differs.join(', ')} — 서버는 저장된 값을 쓰고 평가는 .env 만 읽어, 운영과 다른 모델 서버를 잴 수 있다. 저장된 값을 .env 에 옮긴다(탐색 뒤에 주소를 바꾸면 탐색부터 다시 잰다). 이미 시작한 봉인·앵커를 잇는 중이거나 봉인을 마치고 앵커만 남았으면 주소를 옮기지 않는다(시작할 때와 달라져 이어지지 않는다) — 관리자 화면의 값을 시작할 때의 것으로 되돌리거나, 되돌릴 수 없으면 --stage abandon 으로 끝낸다`] : []),
        ...(unreadable.length ? [`저장된 값을 풀지 못해 견주지 못했다: ${unreadable.join(', ')} — TOKEN_ENCRYPTION_KEY 를 서버와 같게 준다`] : []),
    ];
    return problems.length ? block(problems.join(' · ')) : ok('관리자 화면에 저장된 값이 없거나 이 폴더의 것과 같다(서버의 .env 와는 견주지 않는다)');
}

function checkSealedCases(stages: readonly StageCost[], drifted: readonly string[]): Verdict {
    if (drifted.length) return block(`분할 매니페스트와 다른 봉인·앵커 케이스가 있다(eval:rsi:split 로 확인): ${drifted.join(', ')}`);
    const sealed = stages.find((s) => s.split === 'sealed')?.cases ?? 0;
    const text = `봉인 ${sealed}건(승격에 필요한 최소 ${RSI_MIN_SEALED_CASES}건, 안전 케이스와 모델을 부르지 않은 케이스는 게이트가 빼고 센다)`;
    return sealed < RSI_MIN_SEALED_CASES ? block(text) : ok(text);
}

const basis = (stages: readonly StageCost[]): string => {
    const share = stages.reduce((n, s) => n + s.cases * s.measuredShare, 0) / Math.max(1, stages.reduce((n, s) => n + s.cases, 0));
    return share === 1 ? '잰 값으로 어림' : share === 0 ? '정해 둔 값으로 어림 — 크게 틀릴 수 있다. 연기 시험을 돌리면 잰 값으로 바뀐다' : `케이스의 ${Math.round(share * 100)}%만 잰 값으로 어림`;
};

/**
 * 남은 단계를 끝까지 돌릴 수 있나. 정해 둔 값으로 어림한 것이 넘으면 알리기만 한다 — 틀린 어림으로 막지 않는다.
 * budget 의 상한에는 모델군의 다른 모델이 이미 쓴 것이 반영돼 있다. 모델군 합계는 아무것도 재기 전에만 견준다.
 */
function checkBudget(plan: EvaluationPlan, budget: Pick<TokenBudget, 'spent' | 'limit'>, left: readonly StageCost[]): Verdict {
    const needed = left.reduce((n, s) => n + s.tokens, 0);
    const group = plan.group && plan.groupBudgetTokens && left.some((s) => s.split === 'pilot')
        ? { limit: plan.groupBudgetTokens, needed: groupTokens(left, plan.group.length), models: plan.group.length } : null;
    const text = [
        `이미 쓴 ${count(budget.spent)} + 남은 단계 약 ${count(needed)} / 상한 ${count(budget.limit)}토큰${budget.limit < plan.budgetTokens ? '(모델군의 다른 모델이 쓴 만큼 줄었다)' : ''}`,
        ...(group ? [`모델군 ${group.models}개 합계 약 ${count(group.needed)} / 상한 ${count(group.limit)}토큰`] : []),
        basis(left),
    ].join(' · ');
    if (budget.spent + needed <= budget.limit && (!group || group.needed <= group.limit)) return ok(text);
    return left.every((s) => s.measuredShare === 1) ? block(`${text} — --budget 을 올려 계획을 다시 등록해야 한다`) : warn(`${text} — 넘을 수 있다`);
}

/** 연결 오류는 글이 비어 있고 까닭이 안에 들어 있기도 하다(AggregateError) */
function reasonOf(e: unknown): string {
    if (!(e instanceof Error)) return String(e);
    return e.message || (e instanceof AggregateError ? e.errors.map(reasonOf).join(', ') : '') || e.name;
}

export async function runPreflight(context: PreflightContext, probes: PreflightProbes): Promise<PreflightReport> {
    const { candidate, plan } = context;
    const measured = await probes.measured().catch(() => []);
    const splits = plan.reevaluation ? (['sealed'] as const) : (['pilot', ...HOLDOUT_SPLITS] as const);
    const stages = splits.map((split) => estimateStage(candidate, plan, split, measured));
    const smokePlan: EvaluationPlan = { ...plan, smoke: { cases: RSI_SMOKE.cases }, pilot: { ...plan.pilot, repeats: RSI_SMOKE.repeats } };

    const items: PreflightItem[] = [];
    const check = async (name: string, scope: PreflightScope, run: () => Verdict | Promise<Verdict>): Promise<void> => {
        const verdict = await Promise.resolve().then(run).catch((e: unknown) => block(`확인하지 못했다: ${reasonOf(e)}`));
        items.push({ name, scope, ...verdict });
    };

    await check('환경 변수', 'run', () => checkEnv(probes.env));
    await check('DB·마이그레이션', 'run', async () => checkMigrations(await probes.pendingMigrations()));
    await check('DB 연결', 'run', async () => ((await probes.sessionLocksHold()) ? ok('한 연결에서 잡은 잠금이 다른 연결을 막는다')
        : block('한 연결에서 잡은 잠금이 지켜지지 않는다 — DATABASE_URL 이 트랜잭션 방식의 풀러를 가리킨다. 두 번째 평가가 돌고 있는 평가의 작업과 컨테이너를 지울 수 있다. DB 에 바로 붙는 주소를 준다')));
    await check('실행 모델', 'run', () => checkRunningModel(context, probes));
    await check('모델 서버 설정', 'holdout', async () => checkModelServer(await probes.modelServerGap()));
    if (usesAgentModel(candidate)) {
        await check('실행 계정', 'run', async () => ((await probes.accountExists()) ? ok('있다') : block(`에이전트를 돌릴 계정이 DB 에 없다 — ${EVAL_ACCOUNT_GUIDE}`)));
        // 코드 에이전트의 프롬프트에는 기억도 지난 작업도 실리지 않는다
        if (candidate.surfaces.includes('agent_task')) await check('계정의 상태', 'evaluate', async () => {
            // 막는 것은 '실행 계정' 이 이미 했다
            if (!(await probes.accountExists())) return warn('실행 계정이 없어 보지 못했다');
            const problem = await probes.accountProblem();
            return problem ? block(problem) : ok('장기 기억이 꺼져 있고 평가 말고는 작업한 적이 없다');
        });
        await check('샌드박스', 'run', async () => { const problem = await probes.sandboxProblem(); return problem ? block(problem) : ok('쓸 수 있다'); });
    }
    if (candidate.surfaces.includes('code_agent')) {
        const drift = probes.codeAgentDrift();
        // 견주지 않은 것은 봉인만 막는다. 다른 것을 알았으면 탐색도 막는다
        await check('코드 에이전트의 원본', drift === null ? 'holdout' : 'evaluate', () => checkCodeAgentSource(drift));
    }
    await check('Ring 0', 'evaluate', async () => { const problem = await probes.ring0Problem(); return problem ? block(problem) : ok('고정한 해시와 같다'); });
    await check('작업 트리', 'holdout', async () => { const problem = await probes.treeProblem(); return problem ? block(problem) : ok('커밋한 그대로다'); });
    await check('후보 글', 'evaluate', () => {
        const length = candidate.instruction.length;
        return length > RSI_CANDIDATE_MAX_CHARS ? block(`${count(length)}자 — 상한 ${count(RSI_CANDIDATE_MAX_CHARS)}자를 넘어 운영에 실리지 않는다`) : ok(`${count(length)}자(상한 ${count(RSI_CANDIDATE_MAX_CHARS)}자)`);
    });
    await check('케이스', 'holdout', () => checkSealedCases(stages, probes.driftedCases()));
    await check('판정 모델', 'holdout', async () => checkJudge(context, await probes.judgeModel(), await probes.proposalModel()));

    if (plan.reevaluation) {
        const state = probes.reevaluation();
        await check('재평가', 'holdout', async () => { const s = await state; return s.refusal ? block(s.refusal) : ok(s.resume ? `끊긴 재평가(실행 ${s.resume.runId})를 이어 돌린다` : '만료일 앞에서 봉인을 한 번 연다'); });
        await check('다시 여는 사유', 'holdout', async () => checkReason((await state).reasonNeeded, context.rerunReason));
        await check('예산', 'holdout', async () => { const s = await state; return s.budgetRefusal ? block(s.budgetRefusal) : checkBudget(plan, s.budget, s.resume ? [] : stages); });
        return { items, stages, smoke: estimateStage(candidate, smokePlan, 'pilot', measured) };
    }
    await check('사전 등록', 'holdout', async () => { const refusal = await probes.registrationRefusal(); return refusal ? block(refusal) : ok('지금 계획으로 등록할 수 있다(또는 같은 조건으로 등록돼 있다)'); });
    await check('게이트 형식 조건', 'holdout', async () => {
        const [problems, written] = [await probes.formProblems(), await probes.written?.()];
        if (problems.length) return block(`점수와 관계없이 게이트가 통과시키지 않는다: ${problems.join(' · ')}`);
        return ok(written ? '걸리는 것이 없다. 관리자가 직접 쓴 후보다' : '걸리는 것이 없다');
    });
    const state = probes.holdout();
    await check('탐색', 'holdout', async () => checkPilot(await state));
    await check('봉인을 열 조건', 'holdout', async () => checkOpeningConditions(await state));
    await check('탐색의 모델 서버', 'holdout', async () => checkPilotServer(await state));
    await check('봉인의 모델 서버', 'holdout', async () => checkSealedServer(await state));
    await check('봉인 열람', 'holdout', async () => checkOpenings(await state));
    await check('다시 여는 사유', 'holdout', async () => checkReason((await state).rerun ? HOLDOUT_REASON_NEEDED : null, context.rerunReason));
    // 연기 시험의 상한은 따로다 — 그 상한에 탐색·봉인을 견주면 늘 넘는다고 나온다
    if (!plan.smoke) await check('예산', 'holdout', async () => {
        const s = await state;
        if (s.budgetRefusal) return block(s.budgetRefusal);
        if (s.unfinished) return ok(`끊긴 평가를 이어 돌린다 — 이미 쓴 ${count(s.budget.spent)} / 상한 ${count(plan.budgetTokens)}토큰`);
        const left = stages.filter((x) => (x.split === 'pilot' ? !s.pilot : x.split === 'sealed' ? !s.sealedBefore : true));
        return checkBudget(plan, s.budget, left);
    });
    return { items, stages, smoke: estimateStage(candidate, smokePlan, 'pilot', measured) };
}

/** PURE: 이 단계를 막는 항목 — 뒤 단계만 막는 것은 넣지 않는다 */
export function blockersFor(items: readonly PreflightItem[], stage: PreflightStage): PreflightItem[] {
    const reach = SCOPES.indexOf(STAGE_SCOPE[stage]);
    return items.filter((i) => i.status === 'block' && SCOPES.indexOf(i.scope) <= reach);
}

/** PURE: 점검 끝의 한 줄 — 막힌 것과, 그래도 돌릴 수 있는 단계 */
export function preflightSummary(items: readonly PreflightItem[], stage: PreflightStage, plan: Pick<EvaluationPlan, 'reevaluation'>): string {
    const blockers = blockersFor(items, stage);
    if (!blockers.length) return '막힌 것이 없다';
    const list = `막힌 것 ${blockers.length}개: ${blockers.map((b) => b.name).join(', ')}`;
    if (stage !== 'preflight') return `${list} — 돌리지 않는다`;
    const open = plan.reevaluation ? [] : (['smoke', 'pilot'] as const).filter((s) => !blockersFor(items, s).length);
    return `${list} — 봉인을 열 수 없다. 지금 돌릴 수 있는 단계: ${open.length ? open.map((s) => `--stage ${s}`).join(', ') : '없다'}`;
}

const MARK: Record<PreflightItem['status'], string> = { ok: '✓', warn: '!', block: '✗' };
const SCOPE_LABEL: Record<PreflightScope, string> = { run: '모든 단계를', evaluate: '탐색·봉인을', holdout: '봉인을' };
const SPLIT_LABEL = { pilot: '탐색', sealed: '봉인', anchor: '앵커' } as const;

/** PURE: 사람이 읽는 표 */
export function renderPreflight({ items, stages, smoke }: PreflightReport, plan: EvaluationPlan): string[] {
    const cost = (label: string, s: StageCost): string =>
        `  ${label}  케이스 ${s.cases}건 · 실행 ${count(s.runs)}번 · 약 ${count(s.tokens)}토큰${s.minutes === null ? '' : ` · 약 ${count(s.minutes)}분`}`;
    const total = stages.reduce((n, s) => n + s.tokens, 0);
    const checks = ['점검', ...items.map((i) => `  ${MARK[i.status]} ${i.name}${i.status === 'block' ? `(${SCOPE_LABEL[i.scope]} 막는다)` : ''}: ${i.detail}`)];
    if (plan.smoke) return [...checks, `예상 비용(${basis([smoke])})`, cost('연기', smoke)];
    return [
        ...checks,
        `예상 비용(${basis(stages)})`,
        ...(plan.reevaluation ? [] : [cost('연기', smoke)]),
        ...stages.map((s) => cost(SPLIT_LABEL[s.split], s)),
        `  합계  실행 ${count(stages.reduce((n, s) => n + s.runs, 0))}번 · 약 ${count(total)}토큰(모델 하나, 연기 시험은 빼고)`,
        ...(plan.group ? [`  모델군 ${plan.group.length}개 합계  약 ${count(groupTokens(stages, plan.group.length))}토큰(탐색은 한 번)`] : []),
        '  실행 한 번은 케이스 하나를 한쪽에서 한 번 돌리는 것이다. 에이전트 작업은 그 안에서 모델을 여러 번 부른다.',
    ];
}
