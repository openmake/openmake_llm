import type { LocalModelEntry } from './local-models';

const DGX_MODELS = 'http://vllm.test:8002/v1/models';
const ROUTER_MODELS = 'http://router.test:13401/v1/models';
const ROUTER_CHAT = 'http://router.test:13401/v1/chat/completions';
const MODEL = 'qwen3.8-flash-next';
const model: LocalModelEntry = {
    id: MODEL,
    displayName: MODEL,
    description: 'vLLM chat',
    role: 'chat',
};

describe('local model context discovery', () => {
    beforeEach(() => {
        jest.resetModules();
        jest.replaceProperty(process, 'env', {
            ...process.env,
            LLM_LOCAL_MODELS_JSON: JSON.stringify([model]),
            LLM_TOKENIZE_URL: 'http://vllm.test:8002/tokenize',
            LLM_TOKENIZE_API_KEY: 'direct-key',
            LLM_CONTEXT_METADATA_ONLY: 'false',
        });
    });

    afterEach(() => {
        jest.restoreAllMocks();
    });

    it.each([undefined, 123456])('metadata-only discovery never sends a generation probe (%s)', async limit => {
        process.env.LLM_CONTEXT_METADATA_ONLY = 'true';
        const { probeContextLength } = await import('./local-models-ping');
        const requests = jest.spyOn(global, 'fetch')
            .mockResolvedValueOnce(new Response('', { status: 401 }))
            .mockResolvedValueOnce(Response.json({ data: [{ id: MODEL, max_model_len: limit }] }));
        expect(await probeContextLength('http://router.test:13401', 'router-key', MODEL, 1000)).toBe(limit);
        expect(requests).toHaveBeenCalledTimes(2);
        expect(requests).toHaveBeenLastCalledWith(new URL(ROUTER_MODELS), expect.objectContaining({
            headers: { Authorization: 'Bearer router-key' },
        }));
    });

    it.each([
        { maxModelLen: 1_000_000, expected: 1_000_000, legacyProbe: false },
        { maxModelLen: undefined, expected: 262_144, legacyProbe: true },
    ])('discovers the context limit with legacy probe=$legacyProbe', async ({ maxModelLen, expected, legacyProbe }) => {
        const { getLocalModels, probeLocalModelAvailability } = await import('./local-models');
        const requestedLimits: number[] = [];
        const fetchMock = jest.spyOn(global, 'fetch').mockImplementation(async (input, init) => {
            switch (String(input)) {
                case DGX_MODELS:
                    return Response.json({
                        data: [
                            { id: 'different-model', max_model_len: 4096 },
                            { id: MODEL, max_model_len: maxModelLen },
                        ],
                    });
                case ROUTER_MODELS:
                    return Response.json({ data: [{ id: MODEL }] });
                case ROUTER_CHAT: {
                    const limit = JSON.parse(String(init?.body)).max_tokens as number;
                    requestedLimits.push(limit);
                    if (limit === 99_999_999) {
                        return new Response('max_model_len=max_total_tokens=262144', { status: 400 });
                    }
                    return Response.json({});
                }
                default:
                    throw new Error('Unexpected test request');
            }
        });

        const result = await probeLocalModelAvailability('http://router.test:13401', 'router-key');

        expect(result.available).toEqual([MODEL]);
        expect(getLocalModels()[0]).toMatchObject({ contextLength: expected, contextLengthProbed: true });
        expect(fetchMock).toHaveBeenCalledWith(new URL(DGX_MODELS), expect.objectContaining({
            headers: { Authorization: 'Bearer direct-key' },
        }));
        expect(requestedLimits.includes(99_999_999)).toBe(legacyProbe);
        expect((await import('./model-pool')).knownContext(MODEL)).toBe(expected);
    });

    it('밖에는 운영자가 적었거나 잰 값만 알린다 — 코드의 기본 카탈로그 값은 짐작이라 모르는 것으로 본다', async () => {
        const known = async (env: Record<string, string>, id = MODEL) => {
            jest.resetModules();
            delete process.env.LLM_LOCAL_MODELS_JSON;
            delete process.env.LLM_POOL_DEFAULT_CTX;
            Object.assign(process.env, env);
            const pool = await import('./model-pool');
            return { known: pool.knownContext(id), used: pool.resolveEffectiveContext(id) > 0 };
        };
        expect(await known({})).toEqual({ known: undefined, used: true });
        expect((await known({ LLM_LOCAL_MODELS_JSON: 'not json' })).known).toBeUndefined();
        expect((await known({ LLM_LOCAL_MODELS_JSON: JSON.stringify([model]) })).known).toBeUndefined();
        const declared = { LLM_LOCAL_MODELS_JSON: JSON.stringify([{ ...model, contextLength: 65_536 }]) };
        expect((await known(declared)).known).toBe(65_536);
        expect((await known(declared, 'other-model')).known).toBeUndefined();
        expect((await known({ ...declared, LLM_POOL_DEFAULT_CTX: '40000' })).known).toBe(40_000);
    });
});
