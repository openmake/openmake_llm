/**
 * 사전 점검이 실제 환경에서 확인하는 것 — DB·저장소 파일·샌드박스·게이트웨이의 모델 목록. 모델은 부르지 않고, 봉인·원장·등록에 아무것도 적지 않는다.
 *
 * @module evaluation/rsi/preflight-probes
 */
import { execFile } from 'child_process';
import * as fs from 'fs';
import * as path from 'path';
import type { Pool } from 'pg';
import { getConfig } from '../../config/env';
import { RSI_OVERLAP } from '../../config/rsi-gate';
import { getTaskSandboxConfig, type TaskSandboxConfig } from '../../config/task-sandbox';
import { ExternalKeysRepository } from '../../data/repositories/external-keys-repo';
import { GlobalModelRolesRepository } from '../../data/repositories/global-model-roles-repo';
import { RsiCandidateRepository } from '../../data/repositories/rsi-candidate-repository';
import { RsiEvaluationRepository, type RsiRunConditions } from '../../data/repositories/rsi-evaluation-repository';
import { RsiGateRepository } from '../../data/repositories/rsi-gate-repository';
import { RsiHoldoutLedgerRepository } from '../../data/repositories/rsi-holdout-ledger-repository';
import { ServerExternalKeysRepository } from '../../data/repositories/server-external-keys-repo';
import { SystemSettingsRepository } from '../../data/repositories/system-settings-repo';
import { UserModelRolesRepository } from '../../data/repositories/user-model-roles-repo';
import { staticFindings } from '../../rsi/critic';
import { evaluateGate } from '../../rsi/gate';
import { BOUNDARY_LABEL } from '../../rsi/guidance-heads';
import { roleModel } from '../../rsi/role-model';
import { ensurePrivateRoot } from '../../services/task-sandbox/sandbox-host-write';
import { sourceDrift } from './code-agent-contract';
import { isSmokeRow } from './evaluation-plan';
import { toModelId } from './model-group';
import { EVAL_ACCOUNT_GUIDE, type ModelServerGap, type PreflightContext, type PreflightProbes } from './preflight';
import { isTableId, registrationRefusal } from './preregistration';
import { inspectReevaluation } from './reevaluation';
import { sealedConditionsRefusal } from './run-conditions';
import { driftedHoldoutCases } from './sealed-cases';
import { inspectHoldout } from './staged-evaluation';

const COMMAND_TIMEOUT_MS = 60_000;
/** 모델 목록만 읽는다 — 이 안에 답하지 않는 게이트웨이로는 평가도 못 돌린다 */
const GATEWAY_TIMEOUT_MS = 10_000;
const OUTPUT_MAX_CHARS = 400;
const MIGRATION_RE = /^(\d{3})_.+\.sql$/;
/** 컨테이너에서 작업 폴더를 붙여 보는 자리 */
const PROBE_MOUNT = '/probe';

/** 게이트의 형식 조건이 적는 이유 → 사람이 고칠 것 */
const FORM_REASONS: Record<string, string> = {
    edit_budget: '글이 종류별 편집 상한(글자·줄)을 넘는다',
    no_boundary: `마지막 줄이 "${BOUNDARY_LABEL} …" 이 아니다`,
    no_evidence: '루브릭에 남은 증거가 없다',
    overlaps_guidance: '적용 중인 지침이나 결정을 기다리는 다른 후보와 글이 겹친다(남길 하나를 빼고 물린다)',
    unscoped: '범위가 정해져 있지 않다',
    kind_not_measurable: '이 종류의 후보는 아직 재지 못한다',
    not_critiqued: '직접 쓴 후보인데 아직 비평하지 않았다 — 봉인을 열기 전에 후보 화면에서 비평을 돌린다',
    critique_rejected: '비평에서 물렸다',
};

interface CommandResult { code: number; output: string }

const runCommand = (file: string, args: readonly string[], cwd?: string): Promise<CommandResult> => new Promise((done) => {
    execFile(file, args, { cwd, encoding: 'utf8', timeout: COMMAND_TIMEOUT_MS }, (error, stdout, stderr) =>
        done({ code: error ? (typeof error.code === 'number' ? error.code : 1) : 0, output: `${stdout}${stderr}`.trim() || (error?.message ?? '') }));
});

/** PURE: 저장소에 있는 마이그레이션 가운데 적용되지 않은 것 */
export function pendingMigrations(files: readonly string[], applied: readonly string[]): string[] {
    return files.filter((f) => { const version = MIGRATION_RE.exec(f)?.[1]; return version !== undefined && !applied.includes(version); }).sort();
}

/** 모델 서버에 붙는 데 쓰는 설정 — 관리자 화면에서 바꿀 수 있다 */
const MODEL_SERVER_KEYS = ['LLM_BASE_URL', 'LLM_API_KEY'] as const;
type ModelServerKey = (typeof MODEL_SERVER_KEYS)[number];

/** PURE: 저장된 값(없으면 null, 풀지 못했으면 value 가 null)과 평가가 쓰는 값을 견준다. 주소 끝의 / 는 가리지 않는다. 값은 내지 않는다 */
export function compareModelServer(stored: Record<ModelServerKey, { value: string | null } | null>, own: Record<ModelServerKey, string>): ModelServerGap {
    const bare = (key: ModelServerKey, value: string): string => (key === 'LLM_BASE_URL' ? value.trim().replace(/\/+$/, '') : value.trim());
    const kept = MODEL_SERVER_KEYS.flatMap((key) => { const row = stored[key]; return row ? [{ key, value: row.value }] : []; });
    return {
        differs: kept.filter(({ key, value }) => value !== null && bare(key, value) !== bare(key, own[key])).map(({ key }) => key),
        unreadable: kept.filter(({ value }) => value === null).map(({ key }) => key),
    };
}

/**
 * 샌드박스의 작업 폴더가 컨테이너에서 보이고 쓸 수 있는가. 아니면 어느 케이스도 풀 수 없는데 작업은 멀쩡히 끝나, 모두 모델의 실패로 읽힌다.
 * docker 가 가상 머신에서 돌면(Colima) 함께 쓰기로 한 폴더 밖은 빈 폴더로 보인다. 시험한 폴더는 지운다.
 */
async function workspaceProblem({ dockerPath, image, workspaceRoot }: TaskSandboxConfig): Promise<string | null> {
    await ensurePrivateRoot(workspaceRoot);
    const dir = fs.mkdtempSync(path.join(workspaceRoot, 'rsi-preflight-'));
    try {
        fs.chmodSync(dir, 0o777);
        fs.writeFileSync(path.join(dir, 'in'), '');
        const { code } = await runCommand(dockerPath, ['run', '--rm', '--network', 'none', '-v', `${dir}:${PROBE_MOUNT}`, image, 'sh', '-c', `test -f ${PROBE_MOUNT}/in && : > ${PROBE_MOUNT}/out`]);
        if (code === 0 && fs.existsSync(path.join(dir, 'out'))) return null;
        return `작업 폴더(${workspaceRoot})가 컨테이너에서 보이지 않거나 쓸 수 없다 — TASK_SANDBOX_ROOT 를 docker 와 함께 쓰는 폴더로 준다. Colima 면 홈 폴더 아래여야 한다`;
    } finally {
        fs.rmSync(dir, { recursive: true, force: true });
    }
}

export interface ProbeOptions {
    /** 없으면 DB 를 보는 확인이 모두 막힘으로 나온다 */
    pool: Pool | null;
    repoRoot: string;
    conditions: RsiRunConditions;
    userId: string;
    runModelId?: string;
    /** openmake_code 저장소 폴더 */
    codeAgentSource?: string;
}

export function createPreflightProbes({ candidate, plan, running }: PreflightContext, o: ProbeOptions): PreflightProbes {
    // 닿는지는 한 번만 본다 — 저장소는 끊긴 연결을 몇 초씩 다시 시도하므로, 닿지 않는 DB 를 확인마다 두드리면 점검이 한참 멈춘다
    let reached: Promise<Pool> | undefined;
    const db = (): Promise<Pool> => (reached ??= (async () => {
        if (!o.pool) throw new Error('DATABASE_URL 이 없다');
        await o.pool.query('SELECT 1');
        return o.pool;
    })());
    const evaluations = async (): Promise<RsiEvaluationRepository> => new RsiEvaluationRepository(await db());
    const holdoutDeps = async () => ({ store: await evaluations(), ledger: new RsiHoldoutLedgerRepository(await db()), conditions: o.conditions, runModelId: o.runModelId });
    return {
        env: process.env,
        pendingMigrations: async () => pendingMigrations(fs.readdirSync(path.join(o.repoRoot, 'db/migrations')), await (await evaluations()).listMigrations()),
        sessionLocksHold: async () => (await evaluations()).sessionLocksHold(),
        ring0Problem: async () => {
            const { code, output } = await runCommand(process.execPath, ['scripts/ci/rsi-ring0.mjs'], o.repoRoot);
            return code === 0 ? null : output.slice(0, OUTPUT_MAX_CHARS);
        },
        treeProblem: async () => sealedConditionsRefusal(o.conditions),
        registrationRefusal: async () => registrationRefusal(candidate, plan, { candidates: new RsiCandidateRepository(await db()), gate: new RsiGateRepository(await db()) }),
        written: async () => isTableId(candidate.id) && (await new RsiCandidateRepository(await db()).getForGate(candidate.id))?.manual != null,
        formProblems: async () => {
            const candidates = new RsiCandidateRepository(await db());
            const stored = isTableId(candidate.id) ? await candidates.getForGate(candidate.id) : null;
            if (!stored) throw new Error('후보 표에 없는 후보다');
            const { surface, scopeType, scopeId } = stored;
            const nearby = await candidates.listNearby({ surface, scopeType, scopeId, limit: RSI_OVERLAP.MAX_NEARBY });
            // 게이트(rsi/gate-runner)와 같은 재료로 형식 조건만 본다 — 평가가 없으므로 나머지 조건은 읽지 않는다
            const report = evaluateGate({
                candidate: {
                    ...stored, hasBoundary: stored.content.split('\n').at(-1)?.startsWith(`${BOUNDARY_LABEL} `) ?? false,
                    overlaps: staticFindings(stored, nearby.filter((n) => n.in_force && n.ref !== `candidate:${stored.id}`)).matched,
                },
                registration: null, evaluations: [], ledger: { disclosedCases: [], sealedRunIds: [] }, ring0Hash: null,
            });
            return (report.conditions.find((c) => c.id === 'form')?.reasons ?? []).map((r) => FORM_REASONS[r] ?? r);
        },
        holdout: async () => inspectHoldout(candidate, plan, await holdoutDeps()),
        reevaluation: async () => {
            if (!plan.reevaluation) throw new Error('재평가로 등록한 계획이 아니다');
            const deps = await holdoutDeps();
            return inspectReevaluation(candidate, plan, plan.reevaluation, { ...deps, promotionWindow: (id) => deps.store.getPromotionWindow(id) });
        },
        proposalModel: async () => {
            const model = await (await evaluations()).getProposalModel(candidate.id);
            return model === null ? null : toModelId(model);
        },
        judgeModel: async () => toModelId(await roleModel(await db(), 'judge')),
        agentModel: async () => {
            // resolveRoleClientForUser 는 서버의 DB 싱글턴을 띄운다 — 그러면 스키마 초기화와 남은 작업 정리가 함께 돈다. 점검은 아무것도 고치지 않는다
            const pool = await db();
            const { resolveRoleClient } = await import('../../services/model-role-resolver');
            const { modelId, degraded } = await resolveRoleClient('agent', {
                userId: o.userId, serverKeysRepo: new ServerExternalKeysRepository(pool), globalRolesRepo: new GlobalModelRolesRepository(pool),
                userMappingLookup: new UserModelRolesRepository(pool), externalKeysRepo: new ExternalKeysRepository(pool),
            });
            return { modelId, ...(degraded ? { degraded } : {}) };
        },
        modelServerGap: async () => {
            const settings = new SystemSettingsRepository(await db()), { llmBaseUrl, llmApiKey } = getConfig();
            return compareModelServer({ LLM_BASE_URL: await settings.findByKey('LLM_BASE_URL'), LLM_API_KEY: await settings.findByKey('LLM_API_KEY') }, { LLM_BASE_URL: llmBaseUrl, LLM_API_KEY: llmApiKey });
        },
        gatewayModels: async () => {
            const { createClient } = await import('../../llm');
            return (await createClient({ model: running.id, timeout: GATEWAY_TIMEOUT_MS, maxRetries: 0 }).listModels()).models.map((m) => m.name);
        },
        accountExists: async () => {
            const { UserRepository } = await import('../../data/repositories/user-repository');
            return (await new UserRepository(await db()).getUserById(o.userId)) !== undefined;
        },
        accountProblem: async () => {
            const pool = await db();
            const [{ UserRepository }, { AgentTaskHistoryRepository }, { effectiveMemoryLearning }] = await Promise.all([
                import('../../data/repositories/user-repository'), import('../../data/repositories/agent-task-history-repository'), import('../../services/chat-service/memory-policy'),
            ]);
            if (effectiveMemoryLearning((await new UserRepository(pool).getPreferences(o.userId)).memoryLearning)) return `계정의 장기 기억이 켜져 있다 — 기억이 프롬프트에 실려 팔마다 달라질 수 있다. 평가 전용 계정이면 끄고, 아니면 ${EVAL_ACCOUNT_GUIDE}`;
            const past = await new AgentTaskHistoryRepository(pool).getLessonCandidates(o.userId, 1, { skipScheduled: false, skipFailureClasses: [] });
            return past.length ? `평가 말고도 작업을 한 계정이다 — 지난 작업의 교훈이 프롬프트에 실린다. ${EVAL_ACCOUNT_GUIDE}` : null;
        },
        codeAgentDrift: () => (o.codeAgentSource ? sourceDrift(o.codeAgentSource) : null),
        sandboxProblem: async () => {
            const config = getTaskSandboxConfig();
            const { enabled, dockerPath, image } = config;
            if (!enabled) return 'TASK_SANDBOX_ENABLED 가 true 가 아니다 — 에이전트가 도구를 쓰지 못한다';
            const { code, output } = await runCommand(dockerPath, ['image', 'inspect', '--format', '{{.Id}}', image]);
            return code === 0 ? workspaceProblem(config) : `샌드박스 이미지 ${image} 를 찾지 못했다(TASK_SANDBOX_IMAGE·DOCKER_HOST 를 서버의 .env 와 같게 준다): ${output.slice(0, OUTPUT_MAX_CHARS)}`;
        },
        driftedCases: driftedHoldoutCases,
        measured: async () => {
            const split = plan.reevaluation ? 'sealed' : 'pilot';
            const rows = (await (await evaluations()).listByCandidate(plan.candidateHash)).filter((r) => r.split === split && r.caseResults.length);
            // 이번에 돌릴 모델로 잰 것이 없으면 탐색 모델의 것을 쓴다. 탐색을 잰 뒤에는 몇 건짜리 연기 시험을 섞지 않는다
            const mine = rows.filter((r) => r.modelId === running.id);
            const usable = mine.length ? mine : rows.filter((r) => r.modelId === plan.pilot.model.id);
            const pilots = usable.filter((r) => !isSmokeRow(r));
            return (pilots.length ? pilots : usable).flatMap((r) => r.caseResults);
        },
    };
}
