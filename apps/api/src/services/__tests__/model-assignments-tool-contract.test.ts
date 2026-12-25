/**
 * 통합 배정 서비스 putAssignment 가 도구 필수 슬롯 보호(toolContractReason)를 실제로 태우는지 — 외부 하네스 P1 R6 연결.
 * 저장소는 메모리, 키 저장소는 합성 값. 판정 규칙 자체는 model-assignment-validation.test 가 본다.
 */
interface MockRow { scope: string; slot: string; fullId: string; params: Record<string, string>; updatedAt: Date }
const mockStore = new Map<string, MockRow>();
const mockKey = (scope: string, slot: string) => `${scope}\u0000${slot}`;

jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({}) }));
jest.mock('../capability-catalog', () => ({ buildCapabilityCatalog: async () => ({ entries: [] }) }));
jest.mock('../model-role-resolver', () => ({
    resolveRoleClientForUser: async () => ({ fullId: 'local-llm:fixture-chat', source: 'default' }),
    clearGlobalRolesCache: () => undefined,
}));
jest.mock('../../data/repositories/model-assignments-repo', () => ({
    ModelAssignmentsRepository: class {
        async get(scope: string, slot: string): Promise<MockRow | null> { return mockStore.get(mockKey(scope, slot)) ?? null; }
        async upsert(scope: string, slot: string, fullId: string, params: Record<string, string>) {
            const previous = mockStore.get(mockKey(scope, slot))?.fullId ?? null;
            const row = { scope, slot, fullId, params, updatedAt: new Date('2026-12-13T00:00:00.000Z') };
            mockStore.set(mockKey(scope, slot), row);
            return { row, previous };
        }
        async listByScope(): Promise<MockRow[]> { return []; }
    },
}));
const mockServerKeys = { get: jest.fn(), decryptKey: jest.fn() };
jest.mock('../../data/repositories/server-external-keys-repo', () => ({
    ServerExternalKeysRepository: jest.fn().mockImplementation(() => mockServerKeys),
}));

import { putAssignment } from '../model-assignments-service';
import { GLOBAL_CAPABILITY_SCOPE } from '../../config/capabilities';
import { EXTERNAL_PROVIDER_CATALOG } from '../../config/external-providers';
import { keyRefOf, observe, resetToolEvidenceForTest, CHAT_COMPLETIONS_PATH } from '../external-tool-evidence';

const P = EXTERNAL_PROVIDER_CATALOG.find((p) => p.sdkType === 'openai-compatible')!;
const fullId = `${P.id}:synthetic-model`;
const SERVER_KEY = 'sk-synthetic-server';
const ENV = ['EXTERNAL_TOOL_POLICY', 'EXTERNAL_TOOL_REQUIRED_SLOTS'] as const;
const saved: Record<string, string | undefined> = {};

beforeEach(() => {
    for (const k of ENV) saved[k] = process.env[k];
    process.env.EXTERNAL_TOOL_POLICY = 'enforce';
    process.env.EXTERNAL_TOOL_REQUIRED_SLOTS = 'agent';
    mockStore.clear();
    resetToolEvidenceForTest();
    mockServerKeys.get.mockReset().mockResolvedValue({ isActive: true, baseUrl: null });
    mockServerKeys.decryptKey.mockReset().mockResolvedValue(SERVER_KEY);
    observe({ owner: 'global', keyRef: keyRefOf({ key: SERVER_KEY }), fullId, endpoint: P.defaultBaseUrl, pathVersion: CHAT_COMPLETIONS_PATH, via: 'direct', stream: false, choice: 'implicit-auto' }, 'unsupported', Date.now());
});
afterEach(() => { for (const k of ENV) { if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k]; } });

describe('putAssignment — 도구 필수 슬롯(R6 연결)', () => {
    it('전역 agent 슬롯의 신규 배정은 400 사유로 거절, 저장하지 않는다', async () => {
        await expect(putAssignment({ scope: GLOBAL_CAPABILITY_SCOPE, slotId: 'agent', admin: true, model: fullId }))
            .rejects.toMatchObject({ statusCode: 400, code: 'ASSIGNMENT_INVALID', details: { reason: 'TOOLS_UNSUPPORTED', provider: P.id, keyOwner: 'server' } });
        expect(mockStore.size).toBe(0);
    });

    it('이미 같은 값으로 저장된 기존 설정은 다시 저장된다', async () => {
        mockStore.set(mockKey(GLOBAL_CAPABILITY_SCOPE, 'agent'), { scope: GLOBAL_CAPABILITY_SCOPE, slot: 'agent', fullId, params: {}, updatedAt: new Date() });
        await expect(putAssignment({ scope: GLOBAL_CAPABILITY_SCOPE, slotId: 'agent', admin: true, model: fullId })).resolves.toMatchObject({ previous: fullId });
    });

    it('목록에 없는 planner·judge 슬롯은 같은 모델이라도 저장된다', async () => {
        await expect(putAssignment({ scope: GLOBAL_CAPABILITY_SCOPE, slotId: 'planner', admin: true, model: fullId })).resolves.toBeDefined();
        await expect(putAssignment({ scope: GLOBAL_CAPABILITY_SCOPE, slotId: 'judge', admin: true, model: fullId })).resolves.toBeDefined();
    });

    it('정책 off(기본)면 agent 신규 배정도 종전처럼 저장된다', async () => {
        process.env.EXTERNAL_TOOL_POLICY = 'off';
        await expect(putAssignment({ scope: GLOBAL_CAPABILITY_SCOPE, slotId: 'agent', admin: true, model: fullId })).resolves.toBeDefined();
    });
});
