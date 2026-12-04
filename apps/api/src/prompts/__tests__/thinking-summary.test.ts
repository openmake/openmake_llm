/**
 * 사고 요약 프롬프트 — 모델이 그대로 베낄 수 있는 예시 문장을 싣지 않는다.
 */
import { getThinkingSummaryMessages } from '../thinking-summary';

it.each(['ko', 'en'] as const)('예시 문장이 없다 (%s)', (language) => {
    for (const mode of ['progress', 'final'] as const) {
        const { system } = getThinkingSummaryMessages('질문', '생각', mode, language);
        expect(system).not.toMatch(/예:|e\.g\.|이동 수단|travel/);
    }
});

it('진행 중과 끝남의 말투를 구분한다', () => {
    const system = (mode: 'progress' | 'final') => getThinkingSummaryMessages('질문', '생각', mode).system;
    expect(system('progress')).toContain('하는 중입니다');
    expect(system('final')).toContain('했습니다');
});

it('한국어 외 언어는 영어 프롬프트에서 같은 시제 규칙만 남긴다', () => {
    const system = (mode: 'progress' | 'final') => getThinkingSummaryMessages('question', 'reasoning', mode, 'en').system;
    expect(system('progress')).toContain('present progressive');
    expect(system('final')).toContain('past tense');
});
