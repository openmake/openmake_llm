/**
 * 선택지가 정해진 질문의 답 알아보기 — id · 번호 · 라벨.
 */
import { fixedAnswerChoices, resolveFixedChoiceAnswer } from '../fixed-choice-answer';

const args = {
    question: '…',
    answerChoices: ['local_once', 'local_always', 'retry', 'abort'],
    answerChoiceLabels: { local_once: '로컬 모델로 계속', local_always: '이 역할은 앞으로도 로컬로', retry: '다시 시도', abort: '작업 중단' },
};

describe('fixedAnswerChoices', () => {
    it('answerChoices 가 없거나 비었거나 모양이 다르면 null(자유 답 질문)', () => {
        expect(fixedAnswerChoices({ question: 'q' })).toBeNull();
        expect(fixedAnswerChoices({ answerChoices: [] })).toBeNull();
        expect(fixedAnswerChoices({ answerChoices: 'local_once' })).toBeNull();
        expect(fixedAnswerChoices(null)).toBeNull();
        expect(fixedAnswerChoices(args)).toEqual(args.answerChoices);
    });
});

describe('resolveFixedChoiceAnswer', () => {
    it.each([
        ['retry', 'retry'], [' Abort ', 'abort'],
        ['1', 'local_once'], ['2)', 'local_always'], ['3.', 'retry'], ['4번', 'abort'],
        ['다시 시도', 'retry'], ['  이 역할은 앞으로도 로컬로 ', 'local_always'],
    ])('%j → %s', (text, id) => {
        expect(resolveFixedChoiceAnswer(text, args)).toBe(id);
    });

    it('알아보지 못하면 null — 범위 밖 번호·모르는 글·빈 글', () => {
        expect(resolveFixedChoiceAnswer('0', args)).toBeNull();
        expect(resolveFixedChoiceAnswer('5', args)).toBeNull();
        expect(resolveFixedChoiceAnswer('네 좋아요', args)).toBeNull();
        expect(resolveFixedChoiceAnswer('  ', args)).toBeNull();
    });

    it('선택지가 정해진 질문이 아니면 null', () => {
        expect(resolveFixedChoiceAnswer('1', { question: 'q' })).toBeNull();
    });
});
