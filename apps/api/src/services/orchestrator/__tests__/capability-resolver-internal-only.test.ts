/**
 * capability-resolver 내부 전용 해석(opts.internalOnly) — 역할 해석(role-client chooseAgentModel)과 같은 규칙:
 * 외부 배정은 건너뛰고 같은 우선순위(사용자 → 전역 → 코드 기본값)의 첫 내부 배정을 쓴다. 내부 배정이 없으면 외부로 보내지 않고 실패.
 * preflight 는 ExecContext.internalOnly 로 이 해석을 쓴다.
 */
const mockConfig = { llmBaseUrl: 'http://gw/', llmApiKey: 'master', llmGatewayProviders: ['openrouter'] };
jest.mock('../../../config', () => ({ getConfig: () => mockConfig }));
jest.mock('../../../data/models/unified-database', () => ({ getPool: () => ({}) }));
const mockDefaults: { vision: string | undefined } = { vision: 'local-llm:default-vlm' };
jest.mock('../../../config/capabilities', () => {
    const actual = jest.requireActual('../../../config/capabilities');
    return { ...actual, get CAPABILITY_DEFAULTS() { return { ...actual.CAPABILITY_DEFAULTS, 'vision.describe': mockDefaults.vision }; } };
});
jest.mock('../../../llm/user-quota', () => ({ reserveUserQuota: async () => null, settleUserQuota: async () => undefined, recordUserUsage: async () => undefined }));

import { resolveCapabilityTarget, clearGlobalCapabilityCache, CapabilityUnavailableError } from '../capability-resolver';
import { preflightPlan } from '../preflight';
import { validatePlan } from '../plan-schema';
import { resetCapabilityRuntimeForTest } from '../../../runtime-ports/capability-runtime';
import { ensureLegacyCapabilityBridge, resetLegacyCapabilityBridgeForTest } from '../../../addon-host/legacy-capability-bridge';
import type { CapabilityModelsRepository, CapabilityModelRow } from '../../../data/repositories/capability-models-repo';
import type { ExternalKeysRepository } from '../../../data/repositories/external-keys-repo';
import type { ServerExternalKeysRepository } from '../../../data/repositories/server-external-keys-repo';

const row = (scope: string, fullId: string): CapabilityModelRow => ({ scope, capability: 'vision.describe', fullId, params: {}, updatedAt: new Date() });
function deps(o: { user?: string; global?: string } = {}) {
    const models = {
        get: jest.fn(async () => (o.user ? row('u1', o.user) : null)),
        listGlobal: jest.fn(async () => (o.global ? [row('__global__', o.global)] : [])),
    } as unknown as CapabilityModelsRepository;
    const userKeys = {
        getByUserAndProvider: jest.fn(async () => ({ enabled: true, isActive: true, authMethod: 'api_key', baseUrl: null })),
        decryptKey: jest.fn(async () => 'sk-user'),
    } as unknown as ExternalKeysRepository;
    const serverKeys = { get: jest.fn(async () => ({ isActive: true, dailyTokenLimit: 0, monthlyTokenLimit: null })), decryptKey: jest.fn(async () => 'sk-server') } as unknown as ServerExternalKeysRepository;
    return { models, userKeys, serverKeys };
}

beforeEach(() => { clearGlobalCapabilityCache(); mockDefaults.vision = 'local-llm:default-vlm'; });

describe('resolveCapabilityTarget — internalOnly', () => {
    it('대조: 내부 전용이 아니면 사용자 외부 배정을 쓴다(종전 그대로)', async () => {
        const t = await resolveCapabilityTarget('vision.describe', 'u1', deps({ user: 'openrouter:openai/gpt-4o', global: 'local-llm:global-vlm' }));
        expect(t.providerId).toBe('openrouter');
    });

    it('사용자 외부 배정 → 건너뛰고 전역 내부 배정', async () => {
        const d = deps({ user: 'openrouter:openai/gpt-4o', global: 'local-llm:global-vlm' });
        const t = await resolveCapabilityTarget('vision.describe', 'u1', d, { internalOnly: true });
        expect(t).toMatchObject({ providerId: 'local-llm', model: 'global-vlm', source: 'global', costOwner: 'local' });
        expect(d.userKeys.decryptKey).not.toHaveBeenCalled(); // 외부 키를 꺼내지도 않는다
    });

    it('사용자·전역 모두 외부 → 코드 기본값(내부)', async () => {
        const t = await resolveCapabilityTarget('vision.describe', 'u1', deps({ user: 'openrouter:a/b', global: 'openrouter:c/d' }), { internalOnly: true });
        expect(t).toMatchObject({ providerId: 'local-llm', model: 'default-vlm', source: 'default' });
    });

    it('사용자 내부 배정이 있으면 그것을 쓴다', async () => {
        const t = await resolveCapabilityTarget('vision.describe', 'u1', deps({ user: 'local-llm:mine', global: 'openrouter:c/d' }), { internalOnly: true });
        expect(t).toMatchObject({ providerId: 'local-llm', model: 'mine', source: 'user' });
    });

    it('내부 배정이 하나도 없으면 외부로 보내지 않고 CAPABILITY_INTERNAL_ONLY', async () => {
        mockDefaults.vision = 'openrouter:e/f';
        const p = resolveCapabilityTarget('vision.describe', 'u1', deps({ user: 'openrouter:a/b' }), { internalOnly: true });
        await expect(p).rejects.toBeInstanceOf(CapabilityUnavailableError);
        await expect(resolveCapabilityTarget('vision.describe', 'u1', deps({ user: 'openrouter:a/b' }), { internalOnly: true })).rejects.toMatchObject({ code: 'CAPABILITY_INTERNAL_ONLY' });
    });
});

describe('preflight — ExecContext.internalOnly', () => {
    beforeEach(() => { resetCapabilityRuntimeForTest(); resetLegacyCapabilityBridgeForTest(); ensureLegacyCapabilityBridge(); });

    it('내부 배정이 없으면 [unavailable] 로 실행 전 거절한다(호출·과금 없음)', async () => {
        mockDefaults.vision = undefined;
        const v = validatePlan({ complexity: 'multi', tasks: [{ id: 't1', capability: 'vision.describe', input: { instruction: 'x', attachments: ['img'] } }] }, new Set(['img']));
        if (!v.ok) throw new Error(v.reason);
        const pre = await preflightPlan(v.plan, {
            userId: undefined, lang: 'ko', userMessage: 'x', results: new Map(), internalOnly: true,
            attachments: new Map([['img', { id: 'img', kind: 'image', name: 'a.png', mime: 'image/png', base64: 'data:image/png;base64,AA==' }]]),
        });
        expect(pre.rejected.get('t1')).toMatch(/^\[unavailable\].*내부 전용/);
        expect(pre.targets.size).toBe(0);
    });
});
