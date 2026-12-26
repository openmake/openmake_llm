/** 사전 점검이 환경에서 읽는 것 — DB 는 질의마다 답하는 대역, 저장소는 임시 폴더. 무엇을 읽든 아무것도 적지 않는지 함께 본다. */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { Pool } from 'pg';
import { withBoundary } from '../../../rsi/guidance-heads';
import { candidateHash, type RsiCandidate } from '../candidate';
import { CONTROL_CONDITIONS } from '../controls';
import { pinAgentModel } from '../model-group';
import { EVAL_ACCOUNT_GUIDE, type PreflightContext } from '../preflight';
import { compareModelServer, createPreflightProbes, type ProbeOptions } from '../preflight-probes';
import { createPlan } from '../staged-evaluation';

const sandbox = { enabled: true, dockerPath: process.execPath, image: 'img' };
jest.mock('../../../config/task-sandbox', () => ({ ...jest.requireActual('../../../config/task-sandbox'), getTaskSandboxConfig: () => sandbox }));

const content = withBoundary('오래 걸리는 명령은 나눠 실행한다', '짧은 조회');
const candidate: RsiCandidate = { id: '7', rubricId: '3', surfaces: ['agent_task'], instruction: content };
const model = { id: 'm', version: '1' };
const plan = createPlan(candidate, { models: { pilot: model, holdout: model }, prompts: { baseline: 'b', candidate: 'c' }, ring0Hash: 'z' });
const context: PreflightContext = { candidate, plan, running: model, usesJudge: false };

/** 질의의 일부 → 돌려줄 행. 없는 질의에는 빈 결과 */
function fakePool(answers: Record<string, unknown[]>) {
    const query = jest.fn(async (sql: string) => {
        const rows = Object.entries(answers).find(([part]) => sql.includes(part))?.[1] ?? [];
        return { rows, rowCount: rows.length };
    });
    return { query, pool: { query } as unknown as Pool };
}
const stored = (over: object = {}) => ({
    id: '7', rubricId: '3', candidateHash: 'h', kind: 'prompt', surface: 'agent_task', scopeType: 'task_type', scopeId: 'sandbox:interactive', replaces: '', content, hypothesis: 'h', status: 'draft', evidenceCount: 2, ...over,
});
const probesOf = (answers: Record<string, unknown[]> = {}, over: Partial<ProbeOptions> = {}) => {
    const { pool, query } = fakePool(answers);
    return { query, probes: createPreflightProbes(context, { pool, repoRoot: repo, conditions: CONTROL_CONDITIONS, userId: 'u', ...over }) };
};

let repo: string;
beforeAll(() => {
    repo = mkdtempSync(join(tmpdir(), 'rsi-preflight-'));
    for (const dir of ['db/migrations', 'scripts/ci']) mkdirSync(join(repo, dir), { recursive: true });
    for (const f of ['244_rsi_holdout_ledger.sql', '245_rsi_evaluations.sql', '246_other.sql']) writeFileSync(join(repo, 'db/migrations', f), '');
});
afterAll(() => rmSync(repo, { recursive: true, force: true }));

test('DB 가 없으면 DB 를 보는 확인은 모두 던진다 — 괜찮다고 하지 않는다', async () => {
    const { probes } = probesOf({}, { pool: null });
    for (const probe of [probes.pendingMigrations, probes.registrationRefusal, probes.formProblems, probes.holdout, probes.proposalModel, probes.agentModel, probes.modelServerGap, probes.accountExists, probes.accountProblem, probes.measured]) {
        await expect(probe()).rejects.toThrow('DATABASE_URL 이 없다');
    }
});

test('DB 에 닿지 않으면 한 번만 두드리고 모두 같은 까닭으로 던진다', async () => {
    const query = jest.fn().mockRejectedValue(Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }));
    const probes = createPreflightProbes(context, { pool: { query } as unknown as Pool, repoRoot: repo, conditions: CONTROL_CONDITIONS, userId: 'u' });
    for (const probe of [probes.pendingMigrations, probes.holdout, probes.agentModel, probes.modelServerGap, probes.accountExists, probes.accountProblem, probes.measured]) await expect(probe()).rejects.toThrow('ECONNREFUSED');
    expect(query).toHaveBeenCalledTimes(1);
});

test('저장소의 마이그레이션을 모두 적용된 번호와 견준다 — 나누는 일은 점검이 한다', async () => {
    expect(await probesOf({ migration_versions: [{ version: '244' }] }).probes.pendingMigrations()).toEqual(['245_rsi_evaluations.sql', '246_other.sql']);
});

test('Ring 0 은 검사 스크립트의 종료 코드로 정하고, 작업 트리는 읽어 둔 실행 조건으로 정한다', async () => {
    const { probes } = probesOf();
    const script = join(repo, 'scripts/ci/rsi-ring0.mjs');
    writeFileSync(script, 'process.exit(0)');
    expect(await probes.ring0Problem()).toBeNull();
    writeFileSync(script, 'console.error("바뀜: gate.ts"); process.exit(1)');
    expect(await probes.ring0Problem()).toBe('바뀜: gate.ts');
    rmSync(script);
    expect(await probes.ring0Problem()).toMatch(/Cannot find module/);

    expect(await probes.treeProblem()).toBeNull();
    expect(await probesOf({}, { conditions: { ...CONTROL_CONDITIONS, localChanges: 'd' } }).probes.treeProblem()).toMatch(/커밋하지 않은 변경/);
});

describe('게이트의 형식 조건', () => {
    const problems = (row: object, nearby: unknown[] = []) => probesOf({ 'FROM rsi_candidates c': [stored(row)], in_force: nearby }).probes.formProblems();
    test('걸리는 것이 없으면 비고, 걸리면 고칠 것을 말한다', async () => {
        expect(await problems({})).toEqual([]);
        expect(await problems({ content: '경계 없는 글' })).toEqual([expect.stringContaining('마지막 줄이')]);
        expect(await problems({ evidenceCount: 0 })).toEqual(['루브릭에 남은 증거가 없다']);
        // 사람이 쓴 글에는 증거가 없다
        expect(await problems({ evidenceCount: 0, manual: { critique: 'passed' } })).toEqual([]);
        // 비평 전에 봉인을 열면, 비평에서 물렸을 때 봉인만 쓴 것이 된다
        expect(await problems({ evidenceCount: 0, manual: { critique: null } })).toEqual([expect.stringContaining('아직 비평하지 않았다')]);
        expect(await problems({ content: withBoundary('가'.repeat(5000), '없음') })).toEqual([expect.stringContaining('편집 상한')]);
    });
    test('관리자가 직접 쓴 것인지, 비평을 거쳤는지를 후보 표에서 읽는다', async () => {
        const written = (row: object) => probesOf({ 'FROM rsi_candidates c': [stored(row)] }).probes.written!();
        expect([await written({ manual: { critique: 'passed' } }), await written({ manual: null })]).toEqual([true, false]);
    });
    test('후보 표에 없으면 확인하지 못한 것이다', async () => {
        await expect(probesOf().probes.formProblems()).rejects.toThrow('후보 표에 없는 후보다');
    });
});

test('제안 모델은 provider 앞머리를 떼고, 사람이 쓴 후보면 null 이다', async () => {
    expect(await probesOf({ generator_model: [{ generator_model: 'local-llm:m' }] }).probes.proposalModel()).toBe('m');
    expect(await probesOf({ generator_model: [{ generator_model: null }] }).probes.proposalModel()).toBeNull();
});

test('실행 계정의 에이전트 모델은 이번에 건 모델(--run-model)이 이긴다', async () => {
    const unpin = pinAgentModel('m');
    try { expect(await probesOf().probes.agentModel()).toEqual({ modelId: 'm' }); } finally { unpin(); }
});

test('샌드박스가 꺼져 있거나 이미지가 없으면 까닭을 말한다', async () => {
    const { probes } = probesOf();
    sandbox.enabled = false;
    expect(await probes.sandboxProblem()).toMatch(/TASK_SANDBOX_ENABLED/);
    sandbox.enabled = true;
    // docker 자리에 둔 node 는 image 라는 파일을 찾지 못한다
    expect(await probes.sandboxProblem()).toMatch(/샌드박스 이미지 img 를 찾지 못했다/);
    sandbox.dockerPath = '/없는/docker';
    expect(await probes.sandboxProblem()).toMatch(/ENOENT/);
});

test('비용은 이번에 돌릴 모델의 탐색으로, 없으면 연기 시험으로, 그것도 없으면 탐색 모델의 것으로 어림한다', async () => {
    const row = (over: object, taskType: string) => ({
        run_id: 'r', split: 'pilot', candidate_id: '7', candidate_hash: candidateHash(candidate), protocol: {}, model_id: 'm', status: 'completed', case_results: [{ taskType, runs: 1 }], started_at: new Date(0), git_hash: null, ...over,
    });
    const smoke = row({ protocol: { smoke: { cases: 3 } } }, 'smoke');
    const measured = async (rows: unknown[], running = model) => {
        const { pool } = fakePool({ 'FROM rsi_evaluations': rows });
        return (await createPreflightProbes({ ...context, running }, { pool, repoRoot: repo, conditions: CONTROL_CONDITIONS, userId: 'u' }).measured()).map((r) => r.taskType);
    };
    expect(await measured([smoke])).toEqual(['smoke']);
    expect(await measured([smoke, row({}, 'pilot')])).toEqual(['pilot']);
    expect(await measured([row({}, 'pilot'), row({ model_id: 'n', protocol: { smoke: { cases: 3 } } }, 'n-smoke')], { id: 'n', version: '1' })).toEqual(['n-smoke']);
    expect(await measured([row({}, 'pilot')], { id: 'n', version: '1' })).toEqual(['pilot']);
    // 봉인 기록은 비용 어림에도 쓰지 않는다
    expect(await measured([row({ split: 'sealed' }, 'sealed')])).toEqual([]);
});

test('평가 계정 — 장기 기억이 꺼져 있고 평가가 아닌 작업을 한 적이 없어야 한다', async () => {
    const account = (preferences: object | null, tasks: unknown[] = []) => probesOf({ 'SELECT preferences': [{ preferences }], 'FROM agent_tasks': tasks }).probes.accountProblem();
    // 설정한 적이 없으면 켜진 것이다
    for (const preferences of [null, {}, { memoryLearning: true }]) expect(await account(preferences)).toMatch(/장기 기억이 켜져 있다/);
    expect(await account({ memoryLearning: false }, [{ id: 't' }])).toContain(EVAL_ACCOUNT_GUIDE);
    expect(await account({ memoryLearning: false })).toBeNull();
});

describe('모델 서버 설정', () => {
    const own = { LLM_BASE_URL: 'http://a:1/v1', LLM_API_KEY: 'k' };
    const compare = (url: string | null | undefined, key: string | null | undefined) =>
        compareModelServer({ LLM_BASE_URL: url === undefined ? null : { value: url }, LLM_API_KEY: key === undefined ? null : { value: key } }, own);

    test('저장된 것만 견주고, 주소 끝의 / 는 다르다고 하지 않는다', () => {
        for (const same of [compare(undefined, undefined), compare('http://a:1/v1/', 'k')]) expect(same).toEqual({ differs: [], unreadable: [] });
        expect(compare('http://b:1/v1', 'other')).toEqual({ differs: ['LLM_BASE_URL', 'LLM_API_KEY'], unreadable: [] });
        expect(compare(undefined, null)).toEqual({ differs: [], unreadable: ['LLM_API_KEY'] });
    });

    test('서버가 저장한 표에서 읽고, 값은 내지 않는다', async () => {
        const row = { key: 'LLM_BASE_URL', value: 'http://stored.example:9/v1', is_secret: false, updated_at: new Date(0) };
        const query = jest.fn(async (sql: string, params?: unknown[]) => ({ rows: sql.includes('FROM system_settings') && params?.[0] === row.key ? [row] : [] }));
        const probes = createPreflightProbes(context, { pool: { query } as unknown as Pool, repoRoot: repo, conditions: CONTROL_CONDITIONS, userId: 'u' });
        expect(await probes.modelServerGap()).toEqual({ differs: ['LLM_BASE_URL'], unreadable: [] });
    });
});

test('무엇을 확인하든 DB 에는 읽기만 한다', async () => {
    const { probes, query } = probesOf({ 'FROM rsi_candidates c': [stored()] });
    await Promise.allSettled([probes.pendingMigrations(), probes.registrationRefusal(), probes.formProblems(), probes.holdout(), probes.proposalModel(), probes.agentModel(), probes.modelServerGap(), probes.accountExists(), probes.accountProblem(), probes.measured()]);
    expect(query.mock.calls.length).toBeGreaterThan(8);
    for (const [sql] of query.mock.calls) expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|CREATE|ALTER|TRUNCATE)\b/);
});
