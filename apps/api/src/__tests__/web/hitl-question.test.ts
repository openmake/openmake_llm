/** 웹 구조화 질문 보조(apps/web/lib/hitl-question.ts) — 승인 인자에서 질문 구조를 읽고, 고른 답을 글 하나로 엮는다. */
// apps/api tsconfig rootDir 밖 파일이라 require 로 런타임만 불러온다(ts-jest 가 변환)
export {};
type Q = { question: string; options?: string[]; recommended?: string };
const lib = require('../../../../web/lib/hitl-question') as {
    structuredQuestions: (toolName: string, args?: Record<string, unknown>) => { intro: string; questions: Q[] } | null;
    composeStructuredAnswer: (questions: readonly Q[], picks: Readonly<Record<number, string>>) => string;
    isBrowserHandoffQuestion: (toolName: string, args?: Record<string, unknown>) => boolean;
    isApprovalQuestion: (toolName: string, args?: Record<string, unknown>) => boolean;
};

describe('web hitl-question — 구조화 질문', () => {
    const args = {
        question: '배포 전 확인\n1) 어느 리전을 쓸까요? — 선택지: 서울 / 도쿄 (권장: 서울)\n2) 예산 상한은요?',
        intro: '배포 전 확인',
        questions: [{ question: '어느 리전을 쓸까요?', options: ['서울', '도쿄'], recommended: '서울' }, { question: '예산 상한은요?' }],
    };

    it('ask_human 인자의 questions 를 읽는다', () => {
        expect(lib.structuredQuestions('ask_human', args)).toEqual({ intro: '배포 전 확인', questions: args.questions });
    });

    it('구조가 없거나 모양이 다르면 null — 종전 문자열 표시로 떨어진다', () => {
        expect(lib.structuredQuestions('ask_human', { question: '계속할까요?' })).toBeNull();
        expect(lib.structuredQuestions('ask_human', { question: 'q', questions: 'oops' })).toBeNull();
        expect(lib.structuredQuestions('ask_human', { question: 'q', questions: [{ nope: 1 }] })).toBeNull();
        expect(lib.structuredQuestions('ask_human', undefined)).toBeNull();
        expect(lib.structuredQuestions('mcp_elicit', args)).toBeNull();
        expect(lib.structuredQuestions('bash', args)).toBeNull();
    });

    it('문자열이 아닌 선택지는 버린다', () => {
        const out = lib.structuredQuestions('ask_human', { question: 'q', questions: [{ question: '색은?', options: ['빨강', 3, null] }] });
        expect(out?.questions).toEqual([{ question: '색은?', options: ['빨강'] }]);
    });

    it('질문이 하나면 고른 답 그대로, 여럿이면 번호를 붙여 한 줄로 엮는다', () => {
        expect(lib.composeStructuredAnswer([args.questions[0]], { 0: '도쿄' })).toBe('도쿄');
        expect(lib.composeStructuredAnswer(args.questions, { 0: '서울', 1: '월 10만원' })).toBe('1) 서울; 2) 월 10만원');
        expect(lib.composeStructuredAnswer(args.questions, { 1: '월 10만원' })).toBe('2) 월 10만원');
        expect(lib.composeStructuredAnswer(args.questions, {})).toBe('');
    });
});

describe('web hitl-question — 브라우저 넘겨받기 질문', () => {
    it('ask_human 에 handoff:browser 가 있을 때만 "브라우저 열기" 대상이다', () => {
        expect(lib.isBrowserHandoffQuestion('ask_human', { question: '로그인해 주세요', handoff: 'browser' })).toBe(true);
        expect(lib.isBrowserHandoffQuestion('ask_human', { question: '계속할까요?' })).toBe(false);
        expect(lib.isBrowserHandoffQuestion('ask_human', { question: 'q', handoff: 'terminal' })).toBe(false);
        expect(lib.isBrowserHandoffQuestion('ask_human', undefined)).toBe(false);
        expect(lib.isBrowserHandoffQuestion('mcp_elicit', { handoff: 'browser' })).toBe(false);
    });
});

describe('web hitl-question — 승인·거절로 답하는 질문', () => {
    it('ask_human 에 answerMode:approval 이 실린 질문만 — 글 답은 서버가 거절로 처리하므로 승인 버튼을 보인다', () => {
        expect(lib.isApprovalQuestion('ask_human', { question: '다시 해도 될까요?', answerMode: 'approval' })).toBe(true);
        expect(lib.isApprovalQuestion('ask_human', { question: '어느 리전?' })).toBe(false);
        expect(lib.isApprovalQuestion('mcp_elicit', { answerMode: 'approval' })).toBe(false);
        expect(lib.isApprovalQuestion('ask_human')).toBe(false);
    });
});
