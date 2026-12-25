/**
 * 모델을 쓸 수 없는 까닭의 코드와 값 — 화면이 다섯 언어로 옮기는 데 쓴다. 같은 코드라도 누구의 키인지에 따라 할 일이 다르다.
 */
const mockConfig = { llmBaseUrl: 'http://127.0.0.1:13401/', llmApiKey: 'master', llmGatewayProviders: ['openrouter'] };
let mockBudget: string | null = null;
jest.mock('../../../config', () => ({ getConfig: () => mockConfig }));
jest.mock('../../../data/models/unified-database', () => ({ getPool: () => ({}) }));
jest.mock('../../server-key-quota', () => ({ checkServerKeyBudget: async () => mockBudget }));

import type { ModelSlotErrorCode } from '@openmake/shared-types';
import { GLOBAL_CAPABILITY_SCOPE, type Capability } from '../../../config/capabilities';
import type { CapabilityModelsRepository } from '../../../data/repositories/capability-models-repo';
import type { ExternalKeysRepository } from '../../../data/repositories/external-keys-repo';
import type { ServerExternalKeysRepository } from '../../../data/repositories/server-external-keys-repo';
import { coreSchemas } from '../../../swagger/schemas-core';
import { clearGlobalCapabilityCache, describeEffectiveCapabilityTarget, effectiveFailure, validateCapabilityAssignment } from '../capability-resolver';

type Row = Record<string, unknown> | null;
const KEY = { enabled: true, authMethod: 'api_key', baseUrl: null };
const SERVER = { isActive: true, dailyTokenLimit: 1000, monthlyTokenLimit: null, baseUrl: null };
const CUSTOM = 'https://proxy.example.com/v1';

const keyRepos = (o: { mine?: Row; server?: Row; secret?: string | null }) => ({
    userKeys: { getByUserAndProvider: async () => o.mine ?? null, decryptKey: async () => o.secret ?? null } as unknown as ExternalKeysRepository,
    serverKeys: { get: async () => o.server ?? null, decryptKey: async () => o.secret ?? null } as unknown as ServerExternalKeysRepository,
});

/** 배정이 이럴 때 설정 화면의 실효 줄에 실리는 까닭 */
async function failureOf(capability: Capability, o: { own?: string; global?: string; mine?: Row; server?: Row; secret?: string | null }) {
    const row = (fullId: string) => ({ capability, fullId, params: {} });
    const models = { get: async () => (o.own ? row(o.own) : null), listGlobal: async () => (o.global ? [row(o.global)] : []) } as unknown as CapabilityModelsRepository;
    return describeEffectiveCapabilityTarget(capability, 'u1', { models, ...keyRepos(o) }).then(() => null, effectiveFailure);
}

beforeEach(() => { clearGlobalCapabilityCache(); mockBudget = null; });

const OR = { provider: 'openrouter' };
const own = 'openrouter:m';

test.each<[string, Parameters<typeof failureOf>[1], ModelSlotErrorCode, object | undefined]>([
    ['내 키가 없다', { own }, 'CAPABILITY_KEY_MISSING', { ...OR, keyOwner: 'user' }],
    ['서버 키가 없다', { global: own }, 'CAPABILITY_KEY_MISSING', { ...OR, keyOwner: 'server' }],
    ['내 키가 꺼져 있다', { own, mine: { ...KEY, enabled: false } }, 'CAPABILITY_KEY_INACTIVE', { ...OR, keyOwner: 'user' }],
    ['서버 키가 꺼져 있다', { global: own, server: { ...SERVER, isActive: false } }, 'CAPABILITY_KEY_INACTIVE', { ...OR, keyOwner: 'server' }],
    ['내 키를 풀 수 없다', { own, mine: KEY }, 'CAPABILITY_KEY_MISSING', { ...OR, keyOwner: 'user' }],
    ['내 키의 주소가 다르다', { own, mine: { ...KEY, baseUrl: CUSTOM } }, 'CAPABILITY_CUSTOM_ENDPOINT', { ...OR, keyOwner: 'user' }],
    ['서버 키의 주소가 다르다', { global: own, server: { ...SERVER, baseUrl: CUSTOM } }, 'CAPABILITY_CUSTOM_ENDPOINT', { ...OR, keyOwner: 'server' }],
    ['OAuth 연결이다', { own, mine: { ...KEY, authMethod: 'oauth' } }, 'CAPABILITY_PROVIDER_NOT_GATEWAY', { ...OR, keyOwner: 'user', oauth: true }],
    ['서버가 부르지 못하는 제공자다', { own: 'nvidia:m' }, 'CAPABILITY_PROVIDER_NOT_GATEWAY', { provider: 'nvidia' }],
])('실효: %s', async (_name, state, code, errorParams) => {
    expect(await failureOf('audio.speech', state)).toEqual({ error: expect.any(String), code, errorParams });
});

test('실효: 서버 키의 상한을 다 썼으면 서버 키의 일이라고 알린다', async () => {
    mockBudget = '일 토큰 상한 초과';
    expect(await failureOf('audio.speech', { global: own, server: SERVER, secret: 'k' })).toEqual({ error: mockBudget, code: 'CAPABILITY_KEY_BUDGET', errorParams: { ...OR, keyOwner: 'server' } });
});

test('실효: 넣을 값이 없으면 errorParams 를 싣지 않고, 해석기 밖의 오류도 코드를 단다', async () => {
    const unassigned = effectiveFailure(await describeEffectiveCapabilityTarget('text.embed', 'u1', {
        models: { get: async () => null, listGlobal: async () => [] } as unknown as CapabilityModelsRepository, ...keyRepos({}),
    }).catch((e: unknown) => e));
    expect(unassigned).toEqual({ error: expect.stringContaining('배정되어 있지 않습니다'), code: 'CAPABILITY_UNASSIGNED' });
    expect(effectiveFailure(new Error('connection refused'))).toEqual({ error: 'connection refused', code: 'CAPABILITY_LOOKUP_FAILED' });
});

test.each<[string, string, string, Parameters<typeof keyRepos>[0], object]>([
    ['내 키가 없다', 'u1', own, {}, { reason: 'CAPABILITY_KEY_MISSING', ...OR, keyOwner: 'user' }],
    ['내 키가 꺼져 있다', 'u1', own, { mine: { ...KEY, enabled: false } }, { reason: 'CAPABILITY_KEY_INACTIVE', ...OR, keyOwner: 'user' }],
    ['OAuth 연결이다', 'u1', own, { mine: { ...KEY, authMethod: 'oauth' } }, { reason: 'CAPABILITY_PROVIDER_NOT_GATEWAY', ...OR, keyOwner: 'user', oauth: true }],
    ['내 키의 주소가 다르다', 'u1', own, { mine: { ...KEY, baseUrl: CUSTOM } }, { reason: 'CAPABILITY_CUSTOM_ENDPOINT', ...OR, keyOwner: 'user' }],
    ['서버 키가 없다', GLOBAL_CAPABILITY_SCOPE, own, {}, { reason: 'CAPABILITY_KEY_MISSING', ...OR, keyOwner: 'server' }],
    ['서버 키가 꺼져 있다', GLOBAL_CAPABILITY_SCOPE, own, { server: { ...SERVER, isActive: false } }, { reason: 'CAPABILITY_KEY_INACTIVE', ...OR, keyOwner: 'server' }],
    ['서버 키의 주소가 다르다', GLOBAL_CAPABILITY_SCOPE, own, { server: { ...SERVER, baseUrl: CUSTOM } }, { reason: 'CAPABILITY_CUSTOM_ENDPOINT', ...OR, keyOwner: 'server' }],
    ['서버가 부르지 못하는 제공자다', 'u1', 'nvidia:m', {}, { reason: 'CAPABILITY_PROVIDER_NOT_GATEWAY', provider: 'nvidia' }],
    ['서버 모델의 이름을 읽을 수 없다', 'u1', 'local-llm:', {}, { reason: 'MODEL_ID_INVALID' }],
    ['모델 id 가 비었다', 'u1', 'openrouter:', {}, { reason: 'MODEL_ID_INVALID' }],
])('배정 거절: %s', async (_name, scope, fullId, keys, details) => {
    expect((await validateCapabilityAssignment(scope, fullId, keyRepos(keys)))!.details).toEqual(details);
});

test('API 문서는 계약의 코드를 모두 설명하고, 목록으로 닫지 않는다 — 코드가 늘어도 생성된 클라이언트가 응답을 읽는다', () => {
    // 타입에 코드를 더하거나 빼면 여기서 컴파일되지 않는다
    const codes: Record<ModelSlotErrorCode, true> = {
        CAPABILITY_UNASSIGNED: true, CAPABILITY_DISABLED: true, CAPABILITY_PROVIDER_UNKNOWN: true, CAPABILITY_PROVIDER_NOT_GATEWAY: true, CAPABILITY_KEY_MISSING: true,
        CAPABILITY_KEY_INACTIVE: true, CAPABILITY_KEY_BUDGET: true, CAPABILITY_LOOKUP_FAILED: true, CAPABILITY_UNSUPPORTED: true, CAPABILITY_CUSTOM_ENDPOINT: true,
    };
    const { code } = coreSchemas.ModelSlotEffective.properties;
    expect(code).not.toHaveProperty('enum');
    expect((code.description.match(/CAPABILITY_[A-Z_]+/g) ?? []).sort()).toEqual(Object.keys(codes).sort());
});
