/** capability-resolver(우선순위·게이트웨이 불변식·BYOK 상태·조회 장애) + preflight(미지원·입력·미배정·쿼터) */
const mockConfig = { llmBaseUrl: 'http://127.0.0.1:13401/', llmApiKey: 'master', llmGatewayProviders: ['openrouter', 'hasa', 'gemini'] };
jest.mock('../../../config', () => ({ getConfig: () => mockConfig }));
jest.mock('../../../config/capabilities', () => ({ ...jest.requireActual('../../../config/capabilities'), CAPABILITY_DEFAULTS: { ...jest.requireActual('../../../config/capabilities').CAPABILITY_DEFAULTS, 'image.generate': 'local-llm:img-gen' } })); // 코드 기본값이 없어졌으므로 테스트는 고정값을 주입한다
jest.mock('../../../data/models/unified-database', () => ({ getPool: () => ({}) }));
const quota = { exceeded: false };
jest.mock('../../../llm/user-quota', () => ({
    checkUserQuota: async () => { if (quota.exceeded) { const { QuotaExceededError } = jest.requireActual('../../../errors/quota-exceeded.error'); throw new QuotaExceededError('hourly', 10, 5, 1800); } },
    reserveUserQuota: async () => { if (quota.exceeded) { const { QuotaExceededError } = jest.requireActual('../../../errors/quota-exceeded.error'); throw new QuotaExceededError('hourly', 10, 5, 1800); } return null; },
    settleUserQuota: async () => undefined,
    recordUserUsage: async () => undefined,
}));
import { registerMediaStubForTest } from './helpers/media-stub';
beforeAll(() => registerMediaStubForTest());

import { resolveCapabilityTarget, validateCapabilityAssignment, clearGlobalCapabilityCache } from '../capability-resolver';
import { preflightPlan } from '../preflight';
import { validatePlan } from '../plan-schema';
import type { CapabilityModelsRepository, CapabilityModelRow } from '../../../data/repositories/capability-models-repo';
import type { ExternalKeysRepository } from '../../../data/repositories/external-keys-repo';
import type { ServerExternalKeysRepository } from '../../../data/repositories/server-external-keys-repo';
import type { ExecContext } from '../types';

/** 거절한 까닭의 글 — 코드와 값은 capability-refusal-codes.test 가 본다 */
const refusalText = async (...args: Parameters<typeof validateCapabilityAssignment>) => (await validateCapabilityAssignment(...args))?.message ?? null;

const row = (scope: string, capability: CapabilityModelRow['capability'], fullId: string, params: Record<string, string> = {}): CapabilityModelRow => ({ scope, capability, fullId, params, updatedAt: new Date() });
function deps(o: { user?: CapabilityModelRow[]; global?: CapabilityModelRow[]; userKey?: string | null; keyRow?: Record<string, unknown> | null; serverKey?: string | null; getThrows?: boolean } = {}) {
    const models = {
        get: jest.fn(async (scope: string, capability: string) => { if (o.getThrows) throw new Error('db down'); return (o.user ?? []).find((r) => r.scope === scope && r.capability === capability) ?? null; }),
        listGlobal: jest.fn(async () => o.global ?? []),
        insertIfAbsent: jest.fn(async () => true),
    } as unknown as CapabilityModelsRepository;
    const userKeys = {
        decryptKey: jest.fn(async () => o.userKey ?? null),
        getByUserAndProvider: jest.fn(async () => o.keyRow !== undefined ? o.keyRow : (o.userKey ? { isActive: true, enabled: true, authMethod: 'api_key', baseUrl: null } : null)),
    } as unknown as ExternalKeysRepository;
    const serverKeys = { decryptKey: jest.fn(async () => o.serverKey ?? null), get: jest.fn(async () => o.serverKey ? { isActive: true } : null) } as unknown as ServerExternalKeysRepository;
    return { models, userKeys, serverKeys };
}
beforeEach(() => { clearGlobalCapabilityCache(); quota.exceeded = false; });

describe('resolveCapabilityTarget', () => {
    it('사용자 > 전역 > 코드 기본값; 로컬은 게이트웨이+master', async () => {
        const t = await resolveCapabilityTarget('image.generate', 'u1', deps({ user: [row('u1', 'image.generate', 'local-llm:my-img')], global: [row('__global__', 'image.generate', 'local-llm:g')] }));
        expect(t).toMatchObject({ source: 'user', model: 'my-img', transport: 'gateway', baseUrl: 'http://127.0.0.1:13401', endpoint: '/v1/images/generations' });
        const d = await resolveCapabilityTarget('image.generate', 'u1', deps());
        expect(d).toMatchObject({ source: 'default', model: 'img-gen' });
        await expect(resolveCapabilityTarget('audio.speech', 'u1', deps())).rejects.toMatchObject({ code: 'CAPABILITY_UNASSIGNED' });
    });

    it('CAPABILITY_DISABLED 의 capability 는 배정이 있어도 CAPABILITY_DISABLED 로 거절(안내는 배정 권유가 아님), 목록 밖은 종전대로', async () => {
        const prev = process.env.CAPABILITY_DISABLED;
        process.env.CAPABILITY_DISABLED = ' music.generate , not.a.capability';
        try {
            const err = await resolveCapabilityTarget('music.generate', 'u1', deps({ user: [row('u1', 'music.generate', 'gemini:lyria-3.5')], userKey: 'k' })).catch((e) => e);
            expect(err).toMatchObject({ code: 'CAPABILITY_DISABLED' });
            expect(err.message).toContain('현재 사용할 수 없습니다');
            expect(err.message).not.toContain('모델 배정에서 배정하세요');
            const ok = await resolveCapabilityTarget('image.generate', 'u1', deps());
            expect(ok).toMatchObject({ source: 'default' });
        } finally {
            if (prev === undefined) delete process.env.CAPABILITY_DISABLED; else process.env.CAPABILITY_DISABLED = prev;
        }
        await expect(resolveCapabilityTarget('audio.speech', 'u1', deps())).rejects.toMatchObject({ code: 'CAPABILITY_UNASSIGNED' });
    });

    it('사용자 DB 조회 장애는 전역으로 넘어가지 않고 명시 실패', async () => {
        await expect(resolveCapabilityTarget('image.generate', 'u1', deps({ getThrows: true, global: [row('__global__', 'image.generate', 'local-llm:g')] })))
            .rejects.toMatchObject({ code: 'CAPABILITY_LOOKUP_FAILED' });
    });

    it('외부 BYOK: 게이트웨이 경유 헤더 계약·provider 기본 params(hasa tts KR/wav)·OAuth/누락은 각각 명시 실패', async () => {
        const ok = await resolveCapabilityTarget('audio.speech', 'u1', deps({ user: [row('u1', 'audio.speech', 'hasa:melotts-ko')], userKey: 'byok' }));
        expect(ok).toMatchObject({ model: 'hasa/melotts-ko', transport: 'gateway', params: { voice: 'KR', format: 'wav' } });
        expect(ok.headers).toEqual({ Authorization: 'Bearer master', 'x-api-key': 'byok' });
        await expect(resolveCapabilityTarget('audio.speech', 'u1', deps({ user: [row('u1', 'audio.speech', 'hasa:m')], userKey: 'k', keyRow: { isActive: true, enabled: true, authMethod: 'oauth' } }))).rejects.toMatchObject({ code: 'CAPABILITY_PROVIDER_NOT_GATEWAY' });
        await expect(resolveCapabilityTarget('audio.speech', 'u1', deps({ user: [row('u1', 'audio.speech', 'hasa:m')], userKey: null, keyRow: null }))).rejects.toMatchObject({ code: 'CAPABILITY_KEY_MISSING' });
        await expect(resolveCapabilityTarget('audio.speech', 'u1', deps({ user: [row('u1', 'audio.speech', 'nvidia:m')], userKey: 'k' }))).rejects.toMatchObject({ code: 'CAPABILITY_PROVIDER_NOT_GATEWAY' });
    });

    it('hasa 영상(jobs-v1)만 사용자 키 직결, OpenAI 규격은 게이트웨이', async () => {
        const v = await resolveCapabilityTarget('video.generate', 'u1', deps({ user: [row('u1', 'video.generate', 'hasa:Wan2.2-T2V')], userKey: 'byok' }));
        expect(v).toMatchObject({ transport: 'direct', baseUrl: 'https://open.hasa.re.kr/v1', endpoint: '/videos/generations', model: 'Wan2.2-T2V' });
        expect(v.headers).toEqual({ Authorization: 'Bearer byok' });
        const o = await resolveCapabilityTarget('video.generate', undefined, deps({ global: [row('__global__', 'video.generate', 'openrouter:sora')], serverKey: 's' }));
        expect(o).toMatchObject({ transport: 'gateway', endpoint: '/v1/videos', model: 'openrouter/sora' });
    });

    it('Lyria(gemini) 음악: 카탈로그의 네이티브 주소로 직결하고 키는 그 provider 의 헤더로 — 사용자가 등록한 base URL 은 쓰지 않는다', async () => {
        const t = await resolveCapabilityTarget('music.generate', 'u1', deps({
            user: [row('u1', 'music.generate', 'gemini:lyria-3.5')], userKey: 'AIza-byok',
            keyRow: { isActive: true, enabled: true, authMethod: 'api_key', baseUrl: 'https://proxy.example/v1' },
        }));
        expect(t).toMatchObject({ transport: 'direct', baseUrl: 'https://generativelanguage.googleapis.com/v1beta', endpoint: '/interactions', model: 'lyria-3.5', costOwner: 'user' });
        expect(t.headers).toEqual({ 'x-goog-api-key': 'AIza-byok' });
        // 배정 단계: lyria 가 아닌 gemini 모델은 거절
        expect(await refusalText('u1', 'gemini:gemini-2.5-flash', deps({ userKey: 'k' }), 'music.generate')).toMatch(/Lyria/);
        expect(await refusalText('u1', 'gemini:lyria-3.5', deps({ userKey: 'k' }), 'music.generate')).toBeNull();
    });

    it('음악 생성: 게이트웨이 base + master key, 경로만 pass-through (전용 주소·겉키 없음, 2026-09-23)', async () => {
        const t = await resolveCapabilityTarget('music.generate', undefined, deps({ global: [row('__global__', 'music.generate', 'local-llm:acestep-v15-xl-turbo')] }));
        expect(t).toMatchObject({
            providerId: 'local-llm', model: 'acestep-v15-xl-turbo',
            baseUrl: 'http://127.0.0.1:13401', endpoint: '/music/v1/chat/completions',
            transport: 'gateway', costOwner: 'local',
        });
        expect(t.headers).toEqual({ Authorization: 'Bearer master' });
    });

    it('validateCapabilityAssignment — 게이트웨이 미편입·키 없음 거절', async () => {
        expect(await refusalText('u1', 'nvidia:m', deps({ userKey: 'k' }))).toMatch(/LLM_GATEWAY_PROVIDERS/);
        expect(await refusalText('u1', 'openrouter:m', deps({ userKey: null, keyRow: null }))).toMatch(/키를 먼저 등록/);
        expect(await refusalText('u1', 'local-llm:img-gen')).toBeNull();
        expect(await refusalText('u1', 'openrouter:m', deps({ userKey: 'k' }), 'music.generate')).toMatch(/로컬 음악 서버/);
        expect(await refusalText('u1', 'local-llm:acestep-v15-xl-turbo', {}, 'music.generate')).toBeNull();
    });
});

describe('preflightPlan — 실행 승인 경계', () => {
    const ctx = (o: Partial<ExecContext> = {}): ExecContext => ({ lang: 'ko', userMessage: 'q', attachments: new Map(), results: new Map(), userId: 'u1', ...o });
    it('입력 누락·미배정을 실행 전에 거절하고 나머지(첨부 있는 분석 포함)는 통과', async () => {
        // UNSUPPORTED_CAPABILITIES 가 비어(2026-09-25 분석 계열 실행기 편입) 미지원 거절 케이스는 없다 —
        // video.analyze 는 영상 첨부가 있으면 통과하고, 없는 vision.describe 는 [input] 로 거절된다.
        const p = validatePlan({ complexity: 'multi', tasks: [
            { id: 'm', capability: 'video.analyze', input: { instruction: 'x', attachments: ['vid1'] } },
            { id: 'v', capability: 'vision.describe', input: { instruction: 'x' } },
            { id: 't', capability: 'audio.speech', input: { text: 'hi' } },
            { id: 'i', capability: 'image.generate', input: { instruction: 'x' } },
            { id: 's', capability: 'web.search', input: { instruction: 'x' }, depends_on: ['i'] }, // 레벨 병렬 상한(4) 준수
        ] }, new Set(['vid1']));
        if (!p.ok) throw new Error(p.reason);
        // 해석기는 실제 DB 를 안 쓰도록 audio.speech 만 미배정(기본값 없음), image.generate·video.analyze 는 코드 기본값(로컬)
        jest.spyOn(require('../capability-resolver'), 'resolveCapabilityTarget').mockImplementation(async (...args: unknown[]) => { const cap = String(args[0]);
            if (cap === 'audio.speech') { const { CapabilityUnavailableError } = jest.requireActual('../capability-resolver'); throw new CapabilityUnavailableError('미배정', 'CAPABILITY_UNASSIGNED'); }
            return { providerId: 'local-llm', fullId: 'local-llm:x', model: 'x', baseUrl: 'http://gw', endpoint: '/v1/x', headers: {}, params: {}, source: 'default', transport: 'gateway', capability: cap };
        });
        const videoAtt = new Map([['vid1', { id: 'vid1', kind: 'video' as const, name: 'clip.mp4', mime: 'video/mp4', base64: 'x' }]]);
        const r = await preflightPlan(p.plan, ctx({ attachments: videoAtt }));
        expect([...r.rejected.keys()].sort()).toEqual(['t', 'v']);
        expect(r.rejected.get('v')).toMatch(/input/); expect(r.rejected.get('t')).toMatch(/unassigned/);
        expect(r.targets.has('m')).toBe(true); // 영상 첨부가 있는 video.analyze 는 통과
        expect(r.hasLocal).toBe(true);
    });

    it('Planner 가 첨부 id 를 빠뜨리면 그 종류 첨부가 하나일 때만 채우고, 여러 개면 입력 누락으로 거절', async () => {
        const plan = () => {
            const v = validatePlan({ complexity: 'multi', tasks: [
                { id: 'v', capability: 'vision.ocr', input: { instruction: 'x' } },
                { id: 'a', capability: 'audio.transcribe', input: { instruction: 'x' } },
            ] }, new Set());
            if (!v.ok) throw new Error(v.reason);
            return v.plan;
        };
        jest.spyOn(require('../capability-resolver'), 'resolveCapabilityTarget').mockResolvedValue({ providerId: 'hasa', fullId: 'hasa:x', model: 'x', baseUrl: '', endpoint: '', headers: {}, params: {}, source: 'user', transport: 'gateway', capability: 'vision.ocr' });
        const one = new Map([
            ['a1', { id: 'a1', kind: 'image' as const, name: 'receipt.jpg', mime: 'image/jpeg' }],
            ['a2', { id: 'a2', kind: 'audio' as const, name: 'meeting.m4a', mime: 'audio/mp4' }],
        ]);
        const p1 = plan();
        const r1 = await preflightPlan(p1, ctx({ attachments: one }));
        expect(r1.rejected.size).toBe(0);
        expect(p1.tasks.map((t) => t.attachments)).toEqual([['a1'], ['a2']]);

        const two = new Map([...one, ['a3', { id: 'a3', kind: 'image' as const, name: 'other.png', mime: 'image/png' }]]);
        const p2 = plan();
        const r2 = await preflightPlan(p2, ctx({ attachments: two }));
        expect(r2.rejected.get('v')).toMatch(/input/);
        expect(r2.rejected.has('a')).toBe(false);
    });

    it('로컬 쿼터 초과면 로컬 대상 작업만 거절', async () => {
        quota.exceeded = true;
        const p = validatePlan({ complexity: 'multi', tasks: [{ id: 'i', capability: 'image.generate', input: { instruction: 'x' } }, { id: 's', capability: 'web.search', input: { instruction: 'x' } }] }, new Set());
        if (!p.ok) throw new Error(p.reason);
        jest.spyOn(require('../capability-resolver'), 'resolveCapabilityTarget').mockResolvedValue({ providerId: 'local-llm', fullId: 'local-llm:x', model: 'x', baseUrl: '', endpoint: '', headers: {}, params: {}, source: 'default', transport: 'gateway', capability: 'image.generate' });
        const r = await preflightPlan(p.plan, ctx());
        expect(r.rejected.get('i')).toMatch(/quota/); expect(r.rejected.has('s')).toBe(false);
    });
});
