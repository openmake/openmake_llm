import { emitCompletedAnswer } from '../emit-completed-answer';

describe('emitCompletedAnswer', () => {
    const run = (text: string, size?: number): string[] => {
        const out: string[] = [];
        emitCompletedAnswer(text, (t) => out.push(t), undefined, size);
        return out;
    };

    it('묶음 크기로 나눠 순서대로 보내고 합치면 원문과 같다', () => {
        expect(run('abcdefg', 3)).toEqual(['abc', 'def', 'g']);
    });
    it('긴 답변(2만 자)도 메시지 수가 글자 수보다 훨씬 적다', () => {
        const text = '가'.repeat(20_000);
        const out = run(text);
        expect(out.join('')).toBe(text);
        expect(out.length).toBeLessThan(1_000);
    });
    it('이모지를 두 메시지로 가르지 않는다', () => {
        expect(run('ab😀cd', 3)).toEqual(['ab😀', 'cd']);
        expect(run('😀😀', 1)).toEqual(['😀', '😀']);
    });
    it('빈 문자열이면 보내지 않는다', () => {
        expect(run('')).toEqual([]);
    });
    it('중단 확인이 던지면 그 묶음부터 보내지 않는다', () => {
        const out: string[] = [];
        let n = 0;
        expect(() => emitCompletedAnswer('abcdef', (t) => out.push(t), () => { if (++n === 2) throw new Error('ABORTED'); }, 3)).toThrow('ABORTED');
        expect(out).toEqual(['abc']);
    });
});
