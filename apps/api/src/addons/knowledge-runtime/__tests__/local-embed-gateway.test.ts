/**
 * 서버가 가진 임베딩 모델(bge-m3)로 문서를 색인하는 길 — 배정에서 차원 측정, 색인 행, 임베딩까지 가짜 게이트웨이로 본다.
 * 게이트웨이 설정·카탈로그·배정 쪽은 src/__tests__/local-embed-gateway.test.ts 가 본다.
 */
let gatewayUrl = '';
jest.mock('../../../config', () => {
    const actual = jest.requireActual('../../../config');
    return { ...actual, getConfig: () => ({ ...actual.getConfig(), llmBaseUrl: gatewayUrl, llmApiKey: 'sk-gateway-master', llmGatewayProviders: ['gemini'] }) };
});
jest.mock('../../../data/models/unified-database', () => ({ ...jest.requireActual('../../../data/models/unified-database'), getPool: () => ({}) }));
jest.mock('../../../data/repositories/model-assignments-repo', () => ({
    ModelAssignmentsRepository: jest.requireActual('../../../__tests__/helpers/fake-embed-gateway').MemoryAssignments,
}));
jest.mock('../../../data/repositories/external-keys-repo', () => ({
    ExternalKeysRepository: jest.requireActual('../../../__tests__/helpers/fake-embed-gateway').MemoryUserKeys,
}));
jest.mock('../../../services/cost/cost-ledger-service', () => ({ recordCost: jest.fn() }));
jest.mock('../config/profiles', () => ({ getDefaultLimits: jest.fn(async () => ({ embedBatchSize: 64 })) }));
/** 색인 표 — 조회와 추가만 흉내 낸다 */
const indexes: Array<Record<string, unknown>> = [];
jest.mock('../db', () => ({
    kdb: () => ({
        query: async (sql: string, p: unknown[]) => {
            if (!sql.includes('INSERT INTO knowledge_embedding_indexes')) return { rows: indexes.filter((r) => r.provider_ref === p[0]) };
            const row = { id: p[0], provider_ref: p[1], model_id: p[2], dimension: p[3], distance_metric: p[4], status: 'ready', request_params: JSON.parse(p[5] as string) };
            indexes.push(row);
            return { rows: [row] };
        },
    }),
}));

import { assignmentRows, MASTER_KEY, startFakeGateway, userKeys, type FakeGateway } from '../../../__tests__/helpers/fake-embed-gateway';
import { clearGlobalCapabilityCache } from '../../../services/orchestrator/capability-resolver';
import { makeIndexEmbedder } from '../embedding/provider';
import { ensureLiveIndex } from '../embedding/readiness';

const assign = (scope: string, fullId: string): void => {
    assignmentRows.set(`${scope}|text.embed`, { scope, slot: 'text.embed', fullId, params: {}, updatedAt: new Date() });
    clearGlobalCapabilityCache();
};

let gateway: FakeGateway;
beforeAll(async () => {
    gateway = await startFakeGateway((model) => Array.from({ length: model === 'bge-m3' ? 1024 : 3072 }, () => 0.1));
    gatewayUrl = gateway.url;
});
afterAll(() => gateway.close());
beforeEach(() => { gateway.calls.length = 0; indexes.length = 0; assignmentRows.clear(); userKeys.clear(); clearGlobalCapabilityCache(); });

it('전역 배정 전에는 막히고, 배정하면 키가 없는 사용자도 1024차원 색인을 만들어 쓴다', async () => {
    await expect(ensureLiveIndex('u1')).rejects.toMatchObject({ statusCode: 412, code: 'EMBEDDING_UNASSIGNED' });
    assign('__global__', 'local-llm:bge-m3');
    const { live, index } = await ensureLiveIndex('u1');
    expect(live.source).toBe('global');
    expect(index).toMatchObject({ providerRef: 'local-llm:bge-m3', modelId: 'bge-m3', dimension: 1024 });
    expect((await makeIndexEmbedder(index, { userId: 'u1' })(['가', '나'])).map((v) => v.length)).toEqual([1024, 1024]);
    expect(gateway.calls).toEqual([['dimension probe'], ['가', '나']].map((inputs) => ({ path: '/v1/embeddings', model: 'bge-m3', auth: `Bearer ${MASTER_KEY}`, userKey: undefined, inputs })));
    await ensureLiveIndex('u3'); // 다음 사용자는 같은 색인을 쓴다 — 다시 재지 않는다
    expect([gateway.calls.length, indexes.length]).toEqual([2, 1]);
});

it('개인 배정이 있는 사용자는 자기 모델의 색인을 따로 쓰고, 색인은 저마다 기록된 모델로만 임베딩한다', async () => {
    assign('__global__', 'local-llm:bge-m3');
    const shared = (await ensureLiveIndex('u1')).index;
    assign('u2', 'gemini:gemini-embedding-001');
    userKeys.set('u2', 'user-key');
    const own = (await ensureLiveIndex('u2')).index;
    expect(own).toMatchObject({ providerRef: 'gemini:gemini-embedding-001', dimension: 3072 });
    expect(own.id).not.toBe(shared.id);
    expect(gateway.calls.at(-1)).toMatchObject({ model: 'gemini/gemini-embedding-001', userKey: 'user-key' });

    // 개인 배정이 있어도 bge-m3 로 색인된 공간은 bge-m3 로 찾는다 — 차원이 다른 벡터가 섞이지 않는다
    expect((await makeIndexEmbedder(shared, { userId: 'u2' })(['질문']))[0]).toHaveLength(1024);
    expect(gateway.calls.at(-1)).toMatchObject({ model: 'bge-m3', userKey: undefined });
});
