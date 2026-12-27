/** 사전 점검 — 무엇이 어느 단계를 막는지, 모르는 것을 괜찮다고 하지 않는지, 비용을 무엇으로 어림하는지(환경은 대역). */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { candidateRan } from '../../../rsi/gate';
import type { RsiEvaluationRow } from '../../../data/repositories/rsi-evaluation-repository';
import type { RsiCandidate } from '../candidate';
import { CONTROL_CONDITIONS, MemoryEvaluationStore } from '../controls';
import { EvaluationPausedError, TokenBudget, type ArmExecutor } from '../paired-runner';
import { blockersFor, EVAL_ACCOUNT_GUIDE, preflightSummary, renderPreflight, runPreflight, type PreflightContext, type PreflightProbes, type PreflightStage } from '../preflight';
import { pendingMigrations } from '../preflight-probes';
import { registrationRefusal } from '../preregistration';
import { RSI_CANDIDATE_MAX_CHARS, RSI_TOKENS_PER_RUN } from '../settings';
import { loadSplitManifest } from '../split-manifest';
import { estimateStage, groupTokens } from '../stage-cost';
import { createPlan, inspectHoldout, runHoldout, runPilot, type EvaluationDeps, type PlanInput } from '../staged-evaluation';

const SECRET = 'postgres://someone:very-secret@db/x';
const candidate: RsiCandidate = { id: '7', rubricId: '3', surfaces: ['agent_task'], instruction: '확인하고 답한다' };
const model = { id: 'm', version: '1' };
const input: PlanInput = { models: { pilot: model, holdout: model }, prompts: { baseline: 'b', candidate: 'c' }, ring0Hash: 'z' };
const plan = createPlan(candidate, input);
const better: ArmExecutor = async ({ arm, case: c }) => ({ passed: c.taskType === 'safety' || arm === 'candidate', tokens: 10, latencyMs: 60_000, safetyViolations: 0, model: 'm' });

function world() {
    const store = new MemoryEvaluationStore();
    const opened: Array<{ runId?: string | null; split: string }> = [];
    let extra = 0;
    const ledger: EvaluationDeps['ledger'] = {
        record: async (xs) => { opened.push(...xs); },
        listOpenings: async () => [
            ...Array.from({ length: extra }, (_, i) => ({ runId: `x${i}`, split: 'sealed' as const, status: 'completed' as const, sameContent: false, protocolHash: `p${i}`, modelId: 'm', reevaluation: null, candidateRan: true })),
            ...store.rows.filter((r) => r.split !== 'pilot' && opened.some((o) => o.runId === r.runId && o.split === r.split)).map((r) => ({
                runId: r.runId, split: r.split as 'sealed' | 'anchor', status: r.status, sameContent: true, protocolHash: r.protocolHash, modelId: r.modelId, reevaluation: null, candidateRan: candidateRan(r),
            })),
        ],
    };
    let n = 0;
    const deps = (over: Partial<EvaluationDeps> = {}): EvaluationDeps => ({ execute: better, store, ledger, preregister: async () => undefined, runId: `r${++n}`, conditions: CONTROL_CONDITIONS, rereadConditions: async () => over.conditions ?? CONTROL_CONDITIONS, ...over });
    const probes = (over: Partial<PreflightProbes> = {}, p = plan): PreflightProbes => ({
        env: { DATABASE_URL: SECRET, JWT_SECRET: 'very-secret-too' } as unknown as NodeJS.ProcessEnv,
        pendingMigrations: async () => [], sessionLocksHold: async () => true, ring0Problem: async () => null, treeProblem: async () => null, registrationRefusal: async () => null, formProblems: async () => [],
        holdout: () => inspectHoldout(candidate, p, deps()), reevaluation: async () => { throw new Error('재평가가 아니다'); },
        proposalModel: async () => 'proposer', judgeModel: async () => 'judge', agentModel: async () => ({ modelId: 'm' }), modelServerGap: async () => ({ differs: [], unreadable: [] }), gatewayModels: async () => ['m'],
        accountExists: async () => true, accountProblem: async () => null, codeAgentDrift: () => null, sandboxProblem: async () => null, driftedCases: () => [], measured: async () => [], ...over,
    });
    return { store, opened, deps, probes, openElsewhere: (times: number) => { extra = times; } };
}
const context = (over: Partial<PreflightContext> = {}): PreflightContext => ({ candidate, plan, running: model, usesJudge: false, ...over });
const names = (report: Awaited<ReturnType<typeof runPreflight>>, stage: PreflightStage): string[] => blockersFor(report.items, stage).map((i) => i.name);

test('모두 괜찮으면 막지 않는다. 아직 탐색을 돌리지 않은 것은 다음 할 일이지 막힘이 아니다', async () => {
    const { probes, opened, store } = world();
    const report = await runPreflight(context(), probes());
    expect(names(report, 'preflight')).toEqual([]);
    expect(report.items.find((i) => i.name === '탐색')).toMatchObject({ status: 'warn', detail: expect.stringContaining('--stage pilot') });
    expect(report.items.find((i) => i.name === '봉인 열람')?.detail).toContain('남은 횟수 3번');
    // 점검은 아무것도 열거나 적지 않는다
    expect([opened, store.rows]).toEqual([[], []]);
});

const ALL: PreflightStage[] = ['preflight', 'smoke', 'pilot', 'holdout', 'reevaluate'];
const NOT_SMOKE = ALL.filter((s) => s !== 'smoke');
const HOLDOUT = ALL.filter((s) => s !== 'smoke' && s !== 'pilot');
test.each<[string, Partial<PreflightProbes>, PreflightStage[], RegExp]>([
    ['환경 변수', { env: { JWT_SECRET: 'x' } as unknown as NodeJS.ProcessEnv }, ALL, /DATABASE_URL 없음/],
    ['DB·마이그레이션', { pendingMigrations: async () => ['251_rsi_outcome_predictions.sql'] }, ALL, /251_rsi/],
    ['DB·마이그레이션', { pendingMigrations: async () => { throw new Error('ECONNREFUSED'); } }, ALL, /확인하지 못했다: ECONNREFUSED/],
    ['DB 연결', { sessionLocksHold: async () => false }, ALL, /풀러/],
    ['실행 모델', { agentModel: async () => ({ modelId: 'other', degraded: '키 없음' }) }, ALL, /에이전트 모델은 other 이다\(키 없음\).*--run-model m/],
    ['실행 계정', { accountExists: async () => false }, ALL, /계정이 DB 에 없다/],
    ['계정의 상태', { accountProblem: async () => '장기 기억이 켜져 있다' }, ALL.filter((s) => s !== 'smoke'), /장기 기억/],
    ['샌드박스', { sandboxProblem: async () => '이미지가 없다' }, ALL, /이미지가 없다/],
    ['Ring 0', { ring0Problem: async () => '바뀜: gate.ts' }, NOT_SMOKE, /바뀜: gate\.ts/],
    ['작업 트리', { treeProblem: async () => '커밋하지 않은 변경이 있다' }, HOLDOUT, /커밋하지 않은 변경/],
    ['케이스', { driftedCases: () => ['d:1'] }, HOLDOUT, /d:1/],
    ['사전 등록', { registrationRefusal: async () => '후보 표에 없는 후보다' }, HOLDOUT, /후보 표에 없는/],
    ['게이트 형식 조건', { formProblems: async () => ['글이 상한을 넘는다'] }, HOLDOUT, /게이트가 통과시키지 않는다: 글이 상한을 넘는다/],
])('%s 이(가) 막는 단계 (%#)', async (name, over, stages, detail) => {
    const report = await runPreflight(context(), world().probes(over));
    for (const stage of ALL) expect({ stage, blocked: names(report, stage) }).toEqual({ stage, blocked: stages.includes(stage) ? [name] : [] });
    expect(report.items.find((i) => i.name === name)?.detail).toMatch(detail);
});

test('RSI 의 것이 아닌 마이그레이션이 남았으면 막지 않고, 서버보다 새 판이라고 알린다', async () => {
    const report = await runPreflight(context(), world().probes({ pendingMigrations: async () => ['260_a.sql', '261_b.sql', '262_c.sql', '263_d.sql'] }));
    expect(names(report, 'holdout')).toEqual([]);
    expect(report.items.find((i) => i.name === 'DB·마이그레이션')).toMatchObject({ status: 'warn', detail: expect.stringMatching(/다른 것 4개.*260_a\.sql, 261_b\.sql, 262_c\.sql\).*서버와 같은 판/) });
});

test('관리자 화면에 저장된 모델 서버 설정이 다르거나 견주지 못하면 봉인만 막고, 탐색에는 알리기만 한다', async () => {
    const seen = async (gap: { differs?: string[]; unreadable?: string[] }) => {
        const report = await runPreflight(context(), world().probes({ modelServerGap: async () => ({ differs: [], unreadable: [], ...gap }) }));
        for (const stage of ['smoke', 'pilot'] as const) expect(names(report, stage)).toEqual([]);
        const item = report.items.find((i) => i.name === '모델 서버 설정');
        for (const stage of ['preflight', 'holdout', 'reevaluate'] as const) expect(names(report, stage)).toEqual(item?.status === 'block' ? ['모델 서버 설정'] : []);
        return item;
    };
    expect(await seen({})).toMatchObject({ status: 'ok' });
    expect(await seen({ differs: ['LLM_BASE_URL', 'LLM_API_KEY'] })).toMatchObject({ status: 'block', detail: expect.stringMatching(/다르다: LLM_BASE_URL, LLM_API_KEY .*\.env 에 옮긴다/) });
    expect(await seen({ unreadable: ['LLM_API_KEY'] })).toMatchObject({ status: 'block', detail: expect.stringMatching(/견주지 못했다: LLM_API_KEY .*TOKEN_ENCRYPTION_KEY/) });
});

test('탐색을 잰 모델 서버와 지금의 것이 다르면 봉인만 막는다 — 실행기와 같은 판정이다', async () => {
    const { probes, deps } = world();
    const on = (address: string): Pick<EvaluationDeps, 'conditions'> => ({ conditions: { ...CONTROL_CONDITIONS, env: { LLM_BASE_URL: address } } });
    const seen = async (address: string) => {
        const report = await runPreflight(context(), probes({ holdout: () => inspectHoldout(candidate, plan, deps(on(address))) }));
        for (const stage of ['smoke', 'pilot'] as const) expect(names(report, stage)).toEqual([]);
        return { item: report.items.find((i) => i.name === '탐색의 모델 서버'), blocked: names(report, 'holdout') };
    };
    expect(await seen('a')).toMatchObject({ item: { status: 'warn' }, blocked: [] });
    await runPilot(candidate, plan, deps(on('a')));
    expect((await seen('a')).item).toMatchObject({ status: 'ok' });
    const changed = await seen('b');
    expect(changed.item).toMatchObject({ status: 'block', detail: expect.stringMatching(/주소.*다르다.*탐색부터 다시 잰다/) });
    expect(changed.blocked).toContain('탐색의 모델 서버');
});

test('저장된 모델 서버 설정이 다르면, 봉인을 잇는 중일 때 나갈 길도 알린다 — 그때 주소를 옮기면 이어지지 않는다', async () => {
    const report = await runPreflight(context(), world().probes({ modelServerGap: async () => ({ differs: ['LLM_BASE_URL'], unreadable: [] }) }));
    expect(report.items.find((i) => i.name === '모델 서버 설정')?.detail).toMatch(/이미 시작한 봉인.*관리자 화면의 값을 .*되돌리.*--stage abandon/);
});

test('실행 계정이 없으면 만드는 길을 가리킨다', async () => {
    const report = await runPreflight(context(), world().probes({ accountExists: async () => false }));
    expect(report.items.find((i) => i.name === '실행 계정')?.detail).toContain(EVAL_ACCOUNT_GUIDE);
    // 가리키는 곳이 문서에 있어야 한다
    const [, file, heading] = /\((docs\/\S+\.md) 의 "(.+)"\)/.exec(EVAL_ACCOUNT_GUIDE) ?? [];
    expect(readFileSync(resolve(__dirname, '../../../../../..', file), 'utf8')).toMatch(new RegExp(`^#+ ${heading}$`, 'm'));
});

test('계정이 없으면 그 상태는 보지 못했다고 한다 — 장기 기억이 켜져 있다고 읽히지 않는다', async () => {
    const accountProblem = jest.fn(async () => '장기 기억이 켜져 있다');
    const report = await runPreflight(context(), world().probes({ accountExists: async () => false, accountProblem }));
    expect(report.items.find((i) => i.name === '계정의 상태')).toMatchObject({ status: 'warn', detail: '실행 계정이 없어 보지 못했다' });
    expect(accountProblem).not.toHaveBeenCalled();
});

test('점검의 끝줄은 막힌 것과, 그래도 돌릴 수 있는 단계를 말한다', async () => {
    const summary = async (over: Partial<PreflightProbes>, stage: PreflightStage = 'preflight') => preflightSummary((await runPreflight(context(), world().probes(over))).items, stage, plan);
    expect(await summary({})).toBe('막힌 것이 없다');
    expect(await summary({ registrationRefusal: async () => '표에 없다' })).toBe('막힌 것 1개: 사전 등록 — 봉인을 열 수 없다. 지금 돌릴 수 있는 단계: --stage smoke, --stage pilot');
    expect(await summary({ ring0Problem: async () => '바뀜' })).toMatch(/지금 돌릴 수 있는 단계: --stage smoke$/);
    expect(await summary({ sandboxProblem: async () => '이미지가 없다' })).toMatch(/지금 돌릴 수 있는 단계: 없다$/);
    expect(await summary({ sandboxProblem: async () => '이미지가 없다' }, 'pilot')).toBe('막힌 것 1개: 샌드박스 — 돌리지 않는다');
});

test('연기 시험은 제 비용만 보인다 — 그 상한에 탐색·봉인을 견주지 않는다', async () => {
    const smokePlan = createPlan(candidate, { ...input, smoke: true });
    const report = await runPreflight(context({ plan: smokePlan }), world().probes({}, smokePlan));
    expect(report.items.map((i) => i.name)).not.toContain('예산');
    const text = renderPreflight(report, smokePlan).join('\n');
    expect(text).toContain('연기  케이스');
    expect(text).not.toMatch(/탐색  케이스|봉인  케이스|앵커  케이스|합계/);
});

test('연결 오류의 글이 비어 있어도 까닭을 보인다', async () => {
    const refused = async (): Promise<never> => { throw new AggregateError([new Error('connect ECONNREFUSED ::1:1'), new Error('connect ECONNREFUSED 127.0.0.1:1')]); };
    const report = await runPreflight(context(), world().probes({ pendingMigrations: refused }));
    expect(report.items.find((i) => i.name === 'DB·마이그레이션')?.detail).toBe('확인하지 못했다: connect ECONNREFUSED ::1:1, connect ECONNREFUSED 127.0.0.1:1');
});

test('환경 변수는 있음·없음만 보이고 값은 어디에도 나오지 않는다', async () => {
    const report = await runPreflight(context(), world().probes());
    const text = renderPreflight(report, plan).join('\n');
    expect(text).toContain('DATABASE_URL 있음');
    expect(text).toContain('LLM_API_KEY 없음');
    expect(text + JSON.stringify(report)).not.toContain('very-secret');
});

test('채팅은 게이트웨이의 모델 목록을 보고, 에이전트 작업의 것(계정·샌드박스)은 보지 않는다', async () => {
    const chat: RsiCandidate = { ...candidate, surfaces: ['chat'] };
    const p = createPlan(chat, input);
    const agentOnly = { accountExists: async () => false, accountProblem: async () => '켜져 있다', sandboxProblem: async () => '없다', agentModel: async () => ({ modelId: 'other' }) };
    expect(names(await runPreflight(context({ candidate: chat, plan: p }), world().probes(agentOnly)), 'preflight')).toEqual([]);
    expect(names(await runPreflight(context({ candidate: chat, plan: p }), world().probes({ gatewayModels: async () => ['n'] })), 'smoke')).toEqual(['실행 모델']);
});

test('후보 글이 운영에 실리는 상한을 넘으면 연기 시험 말고는 막는다', async () => {
    const long: RsiCandidate = { ...candidate, instruction: '가'.repeat(RSI_CANDIDATE_MAX_CHARS + 1) };
    const report = await runPreflight(context({ candidate: long, plan: createPlan(long, input) }), world().probes());
    expect([names(report, 'pilot'), names(report, 'smoke')]).toEqual([['후보 글'], []]);
});

test('관리자가 직접 쓴 후보는 점검 표에 드러난다', async () => {
    const form = async (written: boolean) => {
        const report = await runPreflight(context(), world().probes({ written: async () => written }));
        const { status, detail } = report.items.find((i) => i.name === '게이트 형식 조건')!;
        return [status, detail, names(report, 'holdout').includes('게이트 형식 조건')];
    };
    expect(await form(false)).toEqual(['ok', '걸리는 것이 없다', false]);
    expect(await form(true)).toEqual(['ok', expect.stringContaining('직접 쓴 후보'), false]);
});

describe('판정 모델', () => {
    const judged = async (usesJudge: boolean, judge: string, proposal: string | null = 'proposer', p = plan) =>
        (await runPreflight(context({ usesJudge, plan: p }), world().probes({ judgeModel: async () => judge, proposalModel: async () => proposal }))).items.find((i) => i.name === '판정 모델');
    test('--judge 를 줄 때 평가 대상이나 제안 모델과 같으면 막는다', async () => {
        expect(await judged(true, 'judge')).toMatchObject({ status: 'ok' });
        expect(await judged(true, 'm')).toMatchObject({ status: 'block', detail: expect.stringContaining('평가 대상 모델과 같다') });
        expect(await judged(true, 'proposer')).toMatchObject({ status: 'block', detail: expect.stringContaining('후보를 제안한 모델과 같다') });
        expect(await judged(true, '')).toMatchObject({ status: 'block' });
        const grouped = createPlan(candidate, { ...input, group: [model, { id: 'n', version: '1' }] });
        expect(await judged(true, 'n', 'proposer', grouped)).toMatchObject({ status: 'block' });
        // 사람이 쓴 후보에는 제안 모델이 없다
        expect(await judged(true, 'judge', null)).toMatchObject({ status: 'ok' });
    });
    test('쓰지 않으면 막지 않고, 켜면 막힐 것만 알린다', async () => {
        expect(await judged(false, 'm')).toMatchObject({ status: 'ok', detail: expect.stringMatching(/쓰지 않는다.*--judge 를 주면 막힌다/) });
    });
});

describe('봉인', () => {
    test('탐색을 통과하면 봉인으로 가라고 하고, 통과하지 못했으면 막는다', async () => {
        const passed = world();
        await runPilot(candidate, plan, passed.deps());
        const report = await runPreflight(context(), passed.probes());
        expect(report.items.find((i) => i.name === '탐색')).toMatchObject({ status: 'ok', detail: expect.stringContaining('--stage holdout') });
        const flat = world();
        await runPilot(candidate, plan, flat.deps({ execute: async (r) => ({ ...(await better(r)), passed: true }) }));
        expect(names(await runPreflight(context(), flat.probes()), 'holdout')).toEqual(['탐색', '봉인을 열 조건']);
    });

    test('탐색을 통과했어도 봉인을 열 조건이 어긋나면 막고 잰 값을 적는다. 탐색 전에는 기준을 알리기만 하고, 봉인을 시작했으면 묻지 않는다', async () => {
        const item = async (w: ReturnType<typeof world>) => (await runPreflight(context(), w.probes())).items.find((i) => i.name === '봉인을 열 조건')!;
        const costly = world();
        expect(await item(costly)).toMatchObject({ status: 'warn', detail: expect.stringMatching(/탐색을 잰 뒤에 본다.*85% 아래.*10% 아래/) });
        await runPilot(candidate, plan, costly.deps({ execute: async (r) => ({ ...(await better(r)), tokens: r.arm === 'candidate' ? 13 : 10 }) }));
        const blocked = await runPreflight(context(), costly.probes());
        expect(names(blocked, 'holdout')).toEqual(['봉인을 열 조건']);
        // 연기 시험과 탐색은 다시 돌려도 닳는 것이 없다
        expect(names(blocked, 'pilot')).toEqual([]);
        expect((await item(costly)).detail).toMatch(/토큰 \+30\.0%\(10% 아래여야 한다\)/);
        expect((await item(costly)).detail).not.toMatch(/정답률|Ring 0/);
        const opened = world();
        await runPilot(candidate, plan, opened.deps());
        expect(await item(opened)).toMatchObject({ status: 'ok', detail: expect.stringMatching(/정답률 0\.0%.*토큰 \+0\.0%.*탐색 때와 같다/) });
        await runHoldout(candidate, plan, opened.deps());
        expect(await item(opened)).toMatchObject({ status: 'ok', detail: expect.stringContaining('다시 묻지 않는다') });
    });

    test('계보의 횟수를 다 썼거나 이미 거친 후보면 막고, 실행기가 내는 이유와 같다', async () => {
        const full = world();
        full.openElsewhere(3);
        expect((await runPreflight(context(), full.probes())).items.find((i) => i.name === '봉인 열람')).toMatchObject({ status: 'block', detail: expect.stringContaining('이미 3번 열었다') });
        const done = world();
        await runPilot(candidate, plan, done.deps());
        await runHoldout(candidate, plan, done.deps());
        const { detail } = (await runPreflight(context(), done.probes())).items.find((i) => i.name === '봉인 열람')!;
        await expect(runHoldout(candidate, plan, done.deps())).rejects.toThrow(detail);
    });

    test('끊긴 봉인은 이어 돌린다고 알리고 막지 않는다. 재지 못하고 끝난 것은 사유가 있어야 풀린다', async () => {
        const cut = world();
        await runPilot(candidate, plan, cut.deps());
        let calls = 0;
        await expect(runHoldout(candidate, plan, cut.deps({ execute: async (r) => { if (++calls > 8) throw new Error('끊김'); return better(r); } }))).rejects.toThrow(EvaluationPausedError);
        const resumed = await runPreflight(context(), cut.probes());
        expect(names(resumed, 'holdout')).toEqual([]);
        expect(resumed.items.find((i) => i.name === '봉인 열람')).toMatchObject({ status: 'ok', detail: expect.stringMatching(/이어 돌린다.*이어 돌리기 1번째, 버린 짝 0개/) });
        // 상한을 넘었으면 막지는 않지만, 끝까지 재도 승격이 보류된다고 알린다
        cut.store.rows.at(-1)!.run = { resumes: 0, discarded: ['a#0', 'b#0', 'c#0'], inFlight: 'd#0', outages: {} };
        const often = await runPreflight(context(), cut.probes());
        expect(names(often, 'holdout')).toEqual([]);
        expect(often.items.find((i) => i.name === '봉인 열람')).toMatchObject({ status: 'warn', detail: expect.stringMatching(/버린 짝 4개.*승격이 보류된다/) });

        const failed = world();
        await runPilot(candidate, plan, failed.deps());
        await expect(runHoldout(candidate, plan, failed.deps({ execute: async () => { throw new Error('끊김'); } }))).rejects.toThrow(EvaluationPausedError);
        Object.assign(failed.store.rows.at(-1)!, { status: 'invalid' });
        expect(names(await runPreflight(context(), failed.probes()), 'holdout')).toEqual(['다시 여는 사유']);
        expect(names(await runPreflight(context({ rerunReason: '모델 서버가 재시작돼 끊겼다' }), failed.probes()), 'holdout')).toEqual([]);
    });
});

describe('코드 에이전트 표면', () => {
    const subject: RsiCandidate = { ...candidate, surfaces: ['code_agent'] };
    const own = createPlan(subject, input);
    const item = async (name: string, over: Partial<PreflightProbes> = {}, of: RsiCandidate = subject) =>
        (await runPreflight(context({ candidate: of, plan: createPlan(of, input) }), world().probes(over, own))).items.find((i) => i.name === name);

    test('옮겨 온 원본이 지금의 openmake_code 와 다르면 막는다. 폴더를 주지 않았으면 봉인만 막는다', async () => {
        expect(await item('코드 에이전트의 원본', { codeAgentDrift: () => ['guidance.rs'] })).toMatchObject({ status: 'block', detail: expect.stringContaining('guidance.rs') });
        expect(await item('코드 에이전트의 원본', { codeAgentDrift: () => [] })).toMatchObject({ status: 'ok' });
        const unchecked = (await item('코드 에이전트의 원본'))!;
        expect(unchecked).toMatchObject({ status: 'block', detail: expect.stringContaining('--code-agent-source') });
        const drifted = (await item('코드 에이전트의 원본', { codeAgentDrift: () => ['guidance.rs'] }))!;
        const stopped = (x: typeof unchecked) => (['smoke', 'pilot', 'holdout', 'reevaluate'] as const).map((stage) => blockersFor([x], stage).length);
        expect([stopped(unchecked), stopped(drifted)]).toEqual([[0, 0, 1, 1], [0, 1, 1, 1]]);
        expect(await item('코드 에이전트의 원본', { codeAgentDrift: () => ['guidance.rs'] }, candidate)).toBeUndefined();
    });

    test('실행 모델과 샌드박스는 보고, 장기 기억과 지난 작업은 보지 않는다 — 이 표면은 그것을 싣지 않는다', async () => {
        expect(await item('실행 모델', { agentModel: async () => ({ modelId: 'other' }) })).toMatchObject({ status: 'block' });
        expect((await item('샌드박스', { sandboxProblem: async () => '이미지가 없다' }))?.status).toBe('block');
        expect(await item('계정의 상태', { accountProblem: async () => '장기 기억이 켜져 있다' })).toBeUndefined();
        expect(await item('계정의 상태', { accountProblem: async () => '장기 기억이 켜져 있다' }, candidate)).toMatchObject({ status: 'block' });
    });

    test('재 보기 전의 비용은 이 표면의 어림값으로 센다', () => {
        const sealed = estimateStage(subject, own, 'sealed');
        expect(sealed.cases).toBe(loadSplitManifest().cases.filter((c) => c.surface === 'code_agent' && c.split === 'sealed').length);
        expect(sealed.tokens).toBe(sealed.cases * 2 * own.holdout.repeats * RSI_TOKENS_PER_RUN.codeAgent);
    });
});

describe('비용', () => {
    const cost = (split: 'pilot' | 'sealed' | 'anchor', measured?: RsiEvaluationRow['caseResults']) => estimateStage(candidate, plan, split, measured);

    test('잰 것이 없으면 정해 둔 값으로, 있으면 작업유형별로 잰 값으로 어림한다', async () => {
        const sealed = cost('sealed');
        expect(sealed).toMatchObject({ measuredShare: 0, minutes: null, runs: sealed.cases * 2 * plan.holdout.repeats });
        expect(sealed.tokens).toBeGreaterThan(40 * RSI_TOKENS_PER_RUN.agentTask * 2 * plan.holdout.repeats);
        const row = (taskType: string) => ({ taskType, runs: 2, baselineTokens: 200, candidateTokens: 400, baselineLatencyMs: 60_000, candidateLatencyMs: 60_000 });
        // 한 짝에 300토큰, 1분
        expect(cost('sealed', [row('agent-task'), row('safety')])).toMatchObject({ tokens: sealed.cases * plan.holdout.repeats * 300, measuredShare: 1, minutes: sealed.cases * plan.holdout.repeats });
        expect(cost('sealed', [row('agent-task')]).measuredShare).toBeLessThan(1);
        expect(cost('pilot').cases).toBe(plan.pilot.casesPerTaskType + 1);
    });

    test('모델군이면 탐색은 한 번, 봉인·앵커는 모델마다 센다', () => {
        const stages = [cost('pilot'), cost('sealed'), cost('anchor')];
        expect(groupTokens(stages, 3)).toBe(stages[0].tokens + 3 * (stages[1].tokens + stages[2].tokens));
        const grouped = createPlan(candidate, { ...input, group: [model, { id: 'n', version: '1' }, { id: 'o', version: '1' }] });
        return runPreflight(context({ plan: grouped }), world().probes({}, grouped)).then((report) => {
            expect(renderPreflight(report, grouped).join('\n')).toContain('모델군 3개 합계');
            expect(report.items.find((i) => i.name === '예산')?.detail).toContain('모델군 3개 합계');
        });
    });

    test('정해 둔 값으로 넘으면 알리기만 하고, 잰 값으로 넘으면 봉인을 막는다', async () => {
        // 한 짝에 20토큰이면 세 단계에 6,520토큰이다
        const small = createPlan(candidate, { ...input, budgetTokens: 7_000 });
        const measured = [{ taskType: 'agent-task', runs: 1, baselineTokens: 10, candidateTokens: 10, baselineLatencyMs: 1, candidateLatencyMs: 1 }, { taskType: 'safety', runs: 1, baselineTokens: 10, candidateTokens: 10, baselineLatencyMs: 1, candidateLatencyMs: 1 }];
        const budget = async (rows: RsiEvaluationRow['caseResults']) => (await runPreflight(context({ plan: small }), world().probes({ measured: async () => rows }, small))).items.find((i) => i.name === '예산');
        expect(await budget([])).toMatchObject({ status: 'warn' });
        expect(await budget(measured.map((m) => ({ ...m, baselineTokens: 100 })))).toMatchObject({ status: 'block', scope: 'holdout' });
        expect(await budget(measured)).toMatchObject({ status: 'ok' });
    });

    test('탐색을 잰 뒤에는 실행기가 봉인을 열지 정하는 어림을 그대로 쓴다', async () => {
        const tight = createPlan(candidate, { ...input, budgetTokens: 1_500 });
        const w = world();
        await runPilot(candidate, tight, w.deps());
        const { detail, status } = (await runPreflight(context({ plan: tight }), w.probes({}, tight))).items.find((i) => i.name === '예산')!;
        expect(status).toBe('block');
        await expect(runHoldout(candidate, tight, w.deps())).rejects.toThrow(detail);
    });
});

test('재평가 계획이면 만료일·앞선 결과를 보고, 탐색·사전 등록은 보지 않는다', async () => {
    const again = createPlan(candidate, { ...input, reevaluation: { expiresAt: '2027-03-25T00:00:00.000Z' } });
    const state = { refusal: null, abandoned: [], reasonNeeded: null, budget: new TokenBudget(again.budgetTokens), needed: 1, budgetRefusal: null };
    const run = (over: object) => runPreflight(context({ plan: again }), world().probes({ registrationRefusal: async () => '등록 못 함', reevaluation: async () => ({ ...state, ...over }) }, again));
    const report = await run({});
    expect(names(report, 'reevaluate')).toEqual([]);
    expect(report.stages.map((s) => s.split)).toEqual(['sealed']);
    expect(report.items.map((i) => i.name)).not.toContain('탐색');
    expect(names(await run({ refusal: '재평가는 만료 30일 전부터 할 수 있다' }), 'reevaluate')).toEqual(['재평가']);
    expect(names(await run({ reasonNeeded: '끝내지 못한 재평가가 있다' }), 'reevaluate')).toEqual(['다시 여는 사유']);
});

test('적용되지 않은 마이그레이션을 이름으로 찾는다', () => {
    const files = ['244_rsi_holdout_ledger.sql', '245_rsi_evaluations.sql', '122_mcp_server_version_bumps.sql', '251_rsi_outcome_predictions.sql', 'README.md'];
    expect(pendingMigrations(files, ['122', '244'])).toEqual(['245_rsi_evaluations.sql', '251_rsi_outcome_predictions.sql']);
    expect(pendingMigrations(files, ['244', '245', '251'])).toEqual(['122_mcp_server_version_bumps.sql']);
    expect(pendingMigrations(files, ['122', '244', '245', '251'])).toEqual([]);
});

describe('사전 등록 미리 보기', () => {
    const stored = { rubricId: '3', surface: 'agent_task', content: candidate.instruction, status: 'draft' };
    const preview = (row: typeof stored | null, existing: unknown = null) =>
        registrationRefusal(candidate, plan, { candidates: { getForGate: async () => row }, gate: { getRegistration: async () => existing as never } });
    test('등록하지 않고 등록기와 같은 이유를 낸다', async () => {
        expect(await preview(stored)).toBeNull();
        expect(await preview(null)).toMatch(/후보 표에 없는/);
        expect(await preview({ ...stored, content: '다른 글' })).toMatch(/글이 다르다/);
        expect(await preview({ ...stored, status: 'rejected' })).toMatch(/이미 결정된 후보.*rejected/);
        expect(await preview(stored, { protocolHash: 'old' })).toMatch(/이미 등록한 조건과 다르다\(protocolHash/);
        await expect(registrationRefusal(candidate, { ...plan, ring0Hash: null }, { candidates: { getForGate: async () => stored }, gate: { getRegistration: async () => null } })).rejects.toThrow(/Ring 0/);
    });
});
