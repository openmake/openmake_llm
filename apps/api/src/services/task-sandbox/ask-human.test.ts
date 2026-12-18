import {
    ASK_HUMAN_HANDOFF_PROPERTY,
    ASK_HUMAN_STRUCTURED_SCHEMA,
    hasAskHumanQuestion,
    normalizeAskHuman,
    withAskHumanHandoff,
} from './ask-human';

describe('ask_human 인자 정규화', () => {
    it('문자열 하나짜리 호출은 그대로다', () => {
        expect(normalizeAskHuman({ question: '계속할까요?' })).toEqual({ question: '계속할까요?' });
    });

    it('질문 여러 개·선택지·권장안을 구조로 남기고, 줄글 질문도 함께 만든다', () => {
        const out = normalizeAskHuman({
            questions: [
                { question: '어느 리전을 쓸까요?', options: ['서울', '도쿄'], recommended: '서울' },
                { question: '예산 상한은요?' },
            ],
        });
        expect(out.questions).toEqual([
            { question: '어느 리전을 쓸까요?', options: ['서울', '도쿄'], recommended: '서울' },
            { question: '예산 상한은요?' },
        ]);
        expect(out.question).toContain('1) 어느 리전을 쓸까요?');
        expect(out.question).toContain('서울');
        expect(out.question).toContain('도쿄');
        expect(out.question).toContain('권장: 서울');
        expect(out.question).toContain('2) 예산 상한은요?');
    });

    it('question 과 questions 를 함께 주면 question 은 머리말이 된다', () => {
        const out = normalizeAskHuman({ question: '배포 전에 확인이 필요합니다.', questions: [{ question: '진행할까요?', options: ['예', '아니오'] }] });
        expect(out.question.startsWith('배포 전에 확인이 필요합니다.')).toBe(true);
        expect(out.question).toContain('진행할까요?');
        expect(out.questions).toHaveLength(1);
        expect(out.intro).toBe('배포 전에 확인이 필요합니다.');
    });

    it('선택지 없는 질문 하나는 문자열 호출과 같다', () => {
        expect(normalizeAskHuman({ questions: [{ question: '이름은요?' }] })).toEqual({ question: '이름은요?' });
        expect(normalizeAskHuman({ questions: ['이름은요?'] })).toEqual({ question: '이름은요?' });
    });

    it('선택지에 없는 권장안은 버리고, 빈 질문·빈 선택지는 뺀다', () => {
        const out = normalizeAskHuman({ questions: [{ question: ' ', options: ['a'] }, { question: '색은?', options: ['빨강', '', 3, '파랑'], recommended: '초록' }] });
        expect(out.questions).toEqual([{ question: '색은?', options: ['빨강', '파랑'] }]);
    });

    it('개수 상한을 넘는 질문·선택지는 잘라 낸다', () => {
        const out = normalizeAskHuman({
            questions: Array.from({ length: 9 }, (_, i) => ({ question: `q${i}`, options: Array.from({ length: 12 }, (_, j) => `o${j}`) })),
        });
        expect(out.questions).toHaveLength(5);
        expect(out.questions![0].options).toHaveLength(6);
    });

    it('questions 가 쓸 수 없는 모양이면 question 만 쓴다', () => {
        expect(normalizeAskHuman({ question: 'q', questions: 'oops' })).toEqual({ question: 'q' });
        expect(normalizeAskHuman({ question: 'q', questions: [{}] })).toEqual({ question: 'q' });
        expect(normalizeAskHuman({})).toEqual({ question: '' });
    });

    it('끄면 questions 를 무시한다', () => {
        expect(normalizeAskHuman({ question: 'q', questions: [{ question: 'a', options: ['x', 'y'] }] }, false)).toEqual({ question: 'q' });
    });
});

describe('ask_human 물을 내용 판정(hasAskHumanQuestion)', () => {
    it.each([
        [{ question: '계속할까요?' }, true],
        [{ questions: [{ question: '어느 리전?' }] }, true],
        [{ question: '설명', questions: 'x' }, true],
        [{}, false],
        [{ question: '   ' }, false],
        [{ handoff: 'browser' }, false],
        [{ question: '', handoff: 'browser' }, false],
        [{ questions: [{ question: ' ' }, { options: ['a'] }] }, false],
        [{ question: '로그인해 주세요', handoff: 'browser' }, true],
    ] as const)('%j → %s — 인계 안내 줄은 물을 내용으로 치지 않는다', (args, expected) => {
        expect(hasAskHumanQuestion(args as Record<string, unknown>, true)).toBe(expected);
    });

    it('구조화를 끄면 questions 만 있는 호출은 물을 내용이 없다', () => {
        expect(hasAskHumanQuestion({ questions: [{ question: '어느 리전?' }] }, false)).toBe(false);
    });
});

describe('ask_human 브라우저 인계 스키마(withAskHumanHandoff)', () => {
    // strict 도구 호출은 선언 순서대로만 쓴다 — handoff 가 뒤에 있으면 먼저 쓴 모델이 question 을 못 쓴다
    it('handoff 를 properties 맨 앞에 두고 question·questions 는 원래 순서로 그 뒤에 남긴다', () => {
        const before = JSON.stringify(ASK_HUMAN_STRUCTURED_SCHEMA);
        const schema = withAskHumanHandoff(ASK_HUMAN_STRUCTURED_SCHEMA);

        expect(Object.keys(schema.properties)).toEqual(['handoff', 'question', 'questions']);
        expect(schema.properties).toMatchObject({ handoff: ASK_HUMAN_HANDOFF_PROPERTY });
        expect(schema.required).toEqual([]);
        // 원본 상수는 그대로다
        expect(JSON.stringify(ASK_HUMAN_STRUCTURED_SCHEMA)).toBe(before);
        expect(Object.keys(ASK_HUMAN_STRUCTURED_SCHEMA.properties)).toEqual(['question', 'questions']);
    });

    it('구조화를 끈 종전 스키마(question 하나)에도 handoff 가 맨 앞이다', () => {
        const legacy = {
            type: 'object' as const,
            properties: { question: { type: 'string' } } as Record<string, unknown>,
            required: ['question'],
        };
        const schema = withAskHumanHandoff(legacy);

        expect(Object.keys(schema.properties)).toEqual(['handoff', 'question']);
        expect(schema.required).toEqual(['question']);
        expect(Object.keys(legacy.properties)).toEqual(['question']);
    });
});
