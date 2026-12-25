/**
 * 서버가 가진 임베딩 모델(bge-m3)을 게이트웨이로 쓰는 길 — 레포의 게이트웨이 설정에서 배정, 호출까지.
 * 전역 배정이 비어 있으면 자기 키가 없는 사용자는 문서 올리기·문서 검색을 쓰지 못한다. 문서 색인 쪽은
 * addons/knowledge-runtime/__tests__/local-embed-gateway.test.ts 가 본다.
 */
let gatewayUrl = '';
jest.mock('../config', () => {
    const actual = jest.requireActual('../config');
    return { ...actual, getConfig: () => ({ ...actual.getConfig(), llmBaseUrl: gatewayUrl, llmApiKey: 'sk-gateway-master', llmGatewayProviders: ['gemini'] }) };
});
jest.mock('../data/models/unified-database', () => ({ ...jest.requireActual('../data/models/unified-database'), getPool: () => ({}) }));
jest.mock('../data/repositories/model-assignments-repo', () => ({ ModelAssignmentsRepository: jest.requireActual('./helpers/fake-embed-gateway').MemoryAssignments }));
jest.mock('../data/repositories/external-keys-repo', () => ({ ExternalKeysRepository: jest.requireActual('./helpers/fake-embed-gateway').MemoryUserKeys }));
jest.mock('../services/cost/cost-ledger-service', () => ({ recordCost: jest.fn() }));

import { assignmentRows, MASTER_KEY, startFakeGateway, userKeys, type FakeGateway } from './helpers/fake-embed-gateway';
import { findLocalModel, getLocalChatModels, getLocalModels, probeLocalModelAvailability } from '../config/local-models';
import { AGENT_TASK_LIMITS } from '../config/runtime-limits';
import { deleteAssignment, putAssignment } from '../services/model-assignments-service';
import { clearGlobalCapabilityCache } from '../services/orchestrator/capability-resolver';
import { embedTexts, resolveTextEmbed } from '../services/orchestrator/text-embed';
import { clearToolVectorCache } from '../services/agent-task/tool-vector-cache';
import { selectRelevantToolsEmbedding } from '../services/agent-task/tool-selector-embedding';

const BGE = 'local-llm:bge-m3';
const GOAL = '회의 약속 잡아줘';
/** 목표와 달력 도구만 같은 쪽을 본다 — 낱말은 겹치지 않는다 */
const vectorOf = (model: string, text: string): number[] => {
    const v = new Array<number>(model === 'bge-m3' ? 1024 : 8).fill(0);
    v[text === GOAL || text.includes('create_event') ? 0 : 1] = 1;
    return v;
};

let gateway: FakeGateway;
beforeAll(async () => { gateway = await startFakeGateway(vectorOf); gatewayUrl = gateway.url; });
afterAll(() => gateway.close());
beforeEach(async () => {
    gateway.embedDown = false;
    await probeLocalModelAvailability(gateway.url, MASTER_KEY, 5000);
    gateway.calls.length = 0;
    clearToolVectorCache();
    userKeys.clear();
    assignmentRows.clear();
    clearGlobalCapabilityCache();
});
afterEach(() => jest.restoreAllMocks());

const assignGlobally = () => putAssignment({ scope: '__global__', slotId: 'text.embed', admin: true, model: BGE });

describe('카탈로그', () => {
    it('임베딩 모델로 알아보고, 채팅 목록에서 빼며, 채팅으로 부르지 않는다', async () => {
        await probeLocalModelAvailability(gateway.url, MASTER_KEY, 5000);
        expect(findLocalModel('bge-m3')).toMatchObject({ role: 'embedding', available: true });
        expect(getLocalChatModels({ includeUnavailable: true }).map((m) => m.id)).not.toContain('bge-m3');
        expect(gateway.calls.filter((c) => c.model === 'bge-m3').map((c) => c.path)).toEqual(['/v1/embeddings']);
        expect(gateway.calls.some((c) => c.path === '/v1/chat/completions')).toBe(true); // 채팅 모델은 전처럼 부른다
    });

    it('주·예비 서버로 배포가 둘이어도 앱에는 모델 하나고, 한 번만 확인한다', async () => {
        await probeLocalModelAvailability(gateway.url, MASTER_KEY, 5000);
        expect(getLocalModels().filter((m) => m.id === 'bge-m3')).toHaveLength(1);
        expect(gateway.calls.filter((c) => c.model === 'bge-m3')).toHaveLength(1);
    });

    it('임베딩 서버가 모두 꺼져 있으면 이 모델만 쓸 수 없다고 하고, 다른 모델은 그대로다', async () => {
        gateway.embedDown = true;
        const r = await probeLocalModelAvailability(gateway.url, MASTER_KEY, 5000);
        expect(findLocalModel('bge-m3')).toMatchObject({ available: false, unavailableReason: 'HTTP 500' });
        expect(r.missing).toEqual(['bge-m3 (HTTP 500)']);
        expect(r.available).toEqual(getLocalChatModels({ includeUnavailable: true }).map((m) => m.id));
    });
});

describe('배정', () => {
    it('임베딩 자리에만 배정할 수 있다', async () => {
        await expect(putAssignment({ scope: '__global__', slotId: 'agent', admin: true, model: BGE })).rejects.toMatchObject({ statusCode: 400 });
        await expect(assignGlobally()).resolves.toMatchObject({ assignment: { slot: 'text.embed', fullId: BGE }, previous: null });
    });

    it('전역으로 배정하면 키도 개인 배정도 없는 사용자가 서버 키로 쓴다', async () => {
        await expect(resolveTextEmbed('u1')).rejects.toMatchObject({ code: 'CAPABILITY_UNASSIGNED' });
        await assignGlobally();
        const te = await resolveTextEmbed('u1');
        expect(te.target).toMatchObject({ source: 'global', costOwner: 'local' });
        expect((await embedTexts(te, ['글'], { timeoutMs: 5000 }))[0]).toHaveLength(1024);
        expect(gateway.calls).toEqual([{ path: '/v1/embeddings', model: 'bge-m3', auth: `Bearer ${MASTER_KEY}`, userKey: undefined, inputs: ['글'] }]);
    });

    it('개인 배정이 있으면 그것이 이기고 그 사용자의 키로 부른다', async () => {
        await assignGlobally();
        userKeys.set('u2', 'user-key');
        await putAssignment({ scope: 'u2', slotId: 'text.embed', admin: false, model: 'gemini:gemini-embedding-001' });
        await embedTexts(await resolveTextEmbed('u2'), ['글'], { timeoutMs: 5000 });
        expect(gateway.calls).toMatchObject([{ model: 'gemini/gemini-embedding-001', userKey: 'user-key' }]);
        await deleteAssignment({ scope: 'u2', slotId: 'text.embed', admin: false }); // 지우면 전역으로 돌아간다
        expect((await resolveTextEmbed('u2')).target.fullId).toBe(BGE);
    });
});

it('작업 도구 선별도 배정된 모델을 부른다 — 하루 호출 한도보다 큰 목록이어도 채운다', async () => {
    jest.replaceProperty(AGENT_TASK_LIMITS, 'DYNAMIC_TOOLS_EMBED_FILL_DAILY_CALLS', 1 as never);
    await assignGlobally();
    const tool = (name: string) => ({ type: 'function', function: { name, description: '', parameters: {} } });
    const catalog = [...Array.from({ length: 199 }, (_, i) => tool(`srv::t${i}`)), tool('cal::create_event')]; // 4묶음
    const picked = await selectRelevantToolsEmbedding(GOAL, catalog as never, { budget: 5, costUserId: 'u1' });
    expect(picked.map((t) => t.function.name)).toEqual(['cal::create_event']);
    expect(gateway.calls.map((c) => [c.model, c.userKey, c.inputs.length])).toEqual([64, 64, 64, 8, 1].map((n) => ['bge-m3', undefined, n]));
});
