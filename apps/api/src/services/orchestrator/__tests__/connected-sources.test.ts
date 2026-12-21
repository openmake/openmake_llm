/**
 * 채팅 모델이 직접 조회할 수 있는 연결된 자료원을 Planner 에 알리는 길 — 모으기 → `planRequest` → user 프롬프트.
 *
 * 배경(2026-12-21 운영): Planner 가 연결된 자료원을 몰라 "근로기준법 연차휴가 조문 찾아줘" 5/5 에 `web.search` 를 계획했고, 그 결과를
 * 근거로 답한 턴은 조문 내용이 틀렸다. 알리지 못하는 경우(실패·게스트·도구를 못 부르는 모델)는 종전과 똑같이 계획해야 한다.
 */
jest.mock('../../../data/models/unified-database', () => ({ getPool: () => ({}) }));
jest.mock('../planner', () => ({ ...jest.requireActual('../planner'), planRequest: jest.fn() }));
jest.mock('../media-gate', () => ({
    runMediaGateShadow: async () => undefined,
    runSearchGateShadow: async () => undefined,
    shouldSkipPlanner: () => false,
    gatesWithin: async () => [undefined, undefined],
}));
jest.mock('../../../config/capabilities', () => ({
    ...jest.requireActual('../../../config/capabilities'),
    ORCHESTRATOR: { ...jest.requireActual('../../../config/capabilities').ORCHESTRATOR, SHADOW_ENABLED: false },
}));
jest.mock('../../../data/repositories/orchestrator-jobs-repo', () => ({ OrchestratorJobsRepository: class { listRecent = async () => []; } }));
jest.mock('../../addon/integration-gate', () => ({ integrationGate: async () => ({ allowed: true }) }));

import { planRequest, type PlannerLlmCall } from '../planner';
import { runOrchestrator } from '../orchestrate';
import { __setChatTurnIntegrationsForTest, type PlannerContextPartInput } from '../../chat-service/turn-integrations';

const { planRequest: realPlanRequest } = jest.requireActual('../planner') as { planRequest: typeof planRequest };
const planned = () => jest.mocked(planRequest).mock.calls[0][0];
const can = async () => true;
const req = { message: '근로기준법 연차휴가 조문 찾아줘' };

beforeEach(() => {
    jest.mocked(planRequest).mockReset().mockResolvedValue({ plan: null, registryRevision: 0, schemaHash: '', attempts: 1, error: 'x', ms: 1, model: 'm' });
});
afterEach(() => __setChatTurnIntegrationsForTest(null));

describe('runOrchestrator — 연결된 자료원 모으기', () => {
    it('메시지·산출물 턴·요청 객체를 훅에 주고, 모은 글을 planRequest 에 넘긴다', async () => {
        const seen: PlannerContextPartInput[] = [];
        __setChatTurnIntegrationsForTest([{ id: 'probe', plannerContextPart: async (i) => { seen.push(i); return 'SRC'; } }]);
        await runOrchestrator({ req, lang: 'ko', userId: 'u1', artifactTurn: true, chatModelCallsTools: can });
        expect(seen).toEqual([{ userId: 'u1', message: req.message, artifact: true, turn: req }]);
        expect(seen[0].turn).toBe(req);
        expect(planned().connectedSources).toEqual(['SRC']);
    });

    it('채팅 모델이 도구를 못 부르면 알리지 않는다 — 검색만 빠지고 조회도 못 하게 된다', async () => {
        __setChatTurnIntegrationsForTest([{ id: 'probe', plannerContextPart: async () => 'SRC' }]);
        await runOrchestrator({ req, lang: 'ko', userId: 'u1', chatModelCallsTools: async () => false });
        expect(planned().connectedSources).toEqual([]);
    });

    it('알릴 자료원이 없으면 모델의 도구 능력을 묻지 않는다', async () => {
        __setChatTurnIntegrationsForTest([{ id: 'probe', plannerContextPart: async () => undefined }]);
        const calls = jest.fn(can);
        await runOrchestrator({ req, lang: 'ko', userId: 'u1', chatModelCallsTools: calls });
        expect(calls).not.toHaveBeenCalled();
        expect(planned().connectedSources).toEqual([]);
    });

    it('훅이나 능력 판정이 던져도 계획은 그대로 한다', async () => {
        __setChatTurnIntegrationsForTest([{ id: 'probe', plannerContextPart: async () => { throw new Error('db down'); } }]);
        await runOrchestrator({ req, lang: 'ko', userId: 'u1', chatModelCallsTools: can });
        __setChatTurnIntegrationsForTest([{ id: 'probe', plannerContextPart: async () => 'SRC' }]);
        await runOrchestrator({ req, lang: 'ko', userId: 'u1', chatModelCallsTools: async () => { throw new Error('no caps'); } });
        expect(jest.mocked(planRequest).mock.calls.map((c) => c[0].connectedSources)).toEqual([[], []]);
    });

    it.each([undefined, 'guest'])('로그인하지 않은 턴(%s)은 훅을 부르지 않는다', async (userId) => {
        const hook = jest.fn(async () => 'SRC');
        __setChatTurnIntegrationsForTest([{ id: 'probe', plannerContextPart: hook }]);
        await runOrchestrator({ req, lang: 'ko', userId, chatModelCallsTools: can });
        expect(hook).not.toHaveBeenCalled();
        expect(planned().connectedSources).toEqual([]);
    });
});

describe('planRequest — 자료원 글을 user 프롬프트에만 싣는다', () => {
    const sent = async (connectedSources?: readonly string[]) => {
        let messages: Array<{ role: string; content: string }> = [];
        const call: PlannerLlmCall = async (m) => { messages = m.map((x) => ({ role: x.role, content: x.content })); return '{"complexity":"simple","tasks":[{"id":"t1","capability":"text.reason"}]}'; };
        await realPlanRequest({ message: req.message, attachments: [], recentTurns: [], lang: 'ko', ...(connectedSources ? { connectedSources } : {}) }, { call, model: 'm' });
        return messages;
    };

    it('자료원이 있으면 user 에 들어가고 system 은 글자 하나 다르지 않다', async () => {
        const [without, withSource] = [await sent(), await sent(['SRC-TEXT'])];
        expect(withSource[0]).toEqual(without[0]);
        expect(withSource[1].content).toContain('SRC-TEXT');
    });

    it('빈 목록이면 넘기지 않은 것과 바이트 단위로 같다', async () => {
        expect(await sent([])).toEqual(await sent());
    });
});
