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
        });
    });

    afterEach(() => {
        jest.restoreAllMocks();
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
    });
});
