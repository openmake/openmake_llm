/** 모델 목록의 컨텍스트 크기 — provider 가 준 값만 싣고, 주지 않으면 비운다. */
import { OpenAICompatProvider } from '../openai-compat-provider';

async function contexts(providerId: string, models: object[]): Promise<Array<number | undefined>> {
    const provider = new OpenAICompatProvider({ providerId, apiKey: 'test-key', baseUrl: 'https://provider.example.com/v1' });
    (provider as unknown as { catalogClient: { models: { list: () => Promise<{ data: object[] }> } } }).catalogClient.models.list = async () => ({ data: models });
    return (await provider.listModels()).map((m) => m.contextWindow);
}

describe('OpenAICompatProvider.listModels — 컨텍스트 크기', () => {
    it.each(['openrouter', 'groq'])('%s: provider 마다 다른 이름의 칸을 읽는다', async (id) => {
        expect(await contexts(id, [{ id: 'a', context_length: 128_000 }, { id: 'b', context_window: 131_072 }, { id: 'c', max_model_len: 65_536 }])).toEqual([128_000, 131_072, 65_536]);
    });

    it.each(['openrouter', 'groq'])('%s: 주지 않았거나 토큰 수가 아니면 비운다 — 짐작한 값을 넣지 않는다', async (id) => {
        expect(await contexts(id, [{ id: 'a' }, { id: 'b', context_length: null }, { id: 'c', context_length: 0 }, { id: 'd', context_length: '128000' }])).toEqual([undefined, undefined, undefined, undefined]);
    });
});
