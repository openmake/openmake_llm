/** 카탈로그 설명 번역 — 모델이 JSON 을 코드 블록에 담아 주거나 깨진 글을 줘도 읽거나 금방 그만둔다. */
import { translateCatalogDescriptions } from '../catalog-translator';

/** 모델이 `reply` 로 답할 때 붙은 번역 */
async function translated(reply: string): Promise<string | undefined> {
    const plugins: Parameters<typeof translateCatalogDescriptions>[1] = [{ name: 'p', description: 'Reads files', skills: [] } as unknown as Parameters<typeof translateCatalogDescriptions>[1][number]];
    await translateCatalogDescriptions({ chat: async () => ({ role: 'assistant', content: reply }) }, plugins);
    return plugins[0].description_ko;
}

it.each(['{"translations":["파일을 읽는다"]}', '```json\n{"translations":["파일을 읽는다"]}\n```', '번역입니다.\n```\n\n  {"translations":["파일을 읽는다"]}  \n\n```\n끝', '```json{"translations":["파일을 읽는다"]}```'])('번역을 읽는다 — %j', async (reply) => {
    expect(await translated(reply)).toBe('파일을 읽는다');
});

it('코드 블록이 닫히지 않은 채 공백이 아주 길어도 금방 그만둔다', async () => {
    for (const reply of [`\`\`\`json${' '.repeat(100_000)}x`, `\`\`\`x${'\n'.repeat(100_000)}y`]) {
        const started = performance.now();
        expect(await translated(reply)).toBeUndefined();
        expect(performance.now() - started).toBeLessThan(1_000);
    }
});
