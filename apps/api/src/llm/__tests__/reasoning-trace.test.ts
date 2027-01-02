/** 모델 호출에 추론의 흔적이 있었는가 — 상류의 조각을 나누기 전에 본다 */
import { watchReasoning } from '../reasoning-trace';

type Delta = { content?: string | null; reasoning?: string | null; reasoning_content?: string | null };
/** @returns 흘려보낸 조각 수와, 알렸을 때 이미 흘려보낸 조각 수들 */
async function watch(deltas: Delta[], failure?: Error): Promise<{ passed: number; told: number[] }> {
    async function* source() {
        for (const delta of deltas) yield { choices: [{ delta }] };
        if (failure) throw failure;
    }
    let passed = 0;
    const told: number[] = [];
    const read = async (): Promise<void> => { for await (const _ of watchReasoning(source(), () => told.push(passed))) passed += 1; };
    if (failure) await expect(read()).rejects.toBe(failure); else await read();
    return { passed, told };
}
const texts = (...parts: string[]): Delta[] => parts.map((content) => ({ content }));

it.each([
    ['추론 필드', [{ reasoning_content: '생각' }, { reasoning: '더' }], [0]],
    ['본문 속 태그', texts('하나', '<think>생각</think>', '<think>'), [1]],
    ['한 글자씩 온 닫는 태그', texts('생각', ...'</think>', '답'), [8]],
    ['빈칸이 길게 낀 태그', texts(`<${' '.repeat(40)}`, '/ THINK', '>'), [2]],
    ['끝에서 쓰다 만 태그', texts('생각', '</th'), [2]],
])('%s 를 보면 그 조각을 흘리기 전에 한 번 알린다', async (_name, deltas, told) => {
    expect(await watch(deltas)).toEqual({ passed: deltas.length, told });
});

it('끊겨서 오류로 끝나도 쓰다 만 태그를 알리고 오류는 그대로 낸다', async () => {
    expect((await watch(texts('생각', '</thi'), new Error('끊김'))).told).toEqual([2]);
});

it('흔적이 없으면 알리지 않는다', async () => {
    expect(await watch([{ content: null, reasoning_content: '' }, ...texts('예시 <Think', 'Pad> 와 x < thinking', 'Budget, <t', 'able> 그리고 x < t')])).toEqual({ passed: 5, told: [] });
});
