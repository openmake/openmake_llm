import { answerHandoffQuestion, type HandoffAnswerPorts } from './browser-handoff-answer';

type Row = Awaited<ReturnType<HandoffAnswerPorts['repo']['getForTask']>>;

function ports(row: Partial<NonNullable<Row>> | undefined, saved = false) {
    const calls = { wake: 0, resume: 0 };
    const p: HandoffAnswerPorts = {
        repo: {
            answerBrowserHandoff: async () => saved,
            getForTask: async () => (row ? { tool_name: 'ask_human', args: { handoff: 'browser' }, consumed_at: null, ...row } as Row : undefined),
        },
        wake: () => { calls.wake++; return true; },
        resume: async () => { calls.resume++; return true; },
    };
    return { p, calls };
}
const input = { taskId: 't1', approvalId: 'a1', text: '로그인했습니다', actorId: '3' };

describe('answerHandoffQuestion — 이미 닫힌 질문', () => {
    it('앞선 요청이 답을 저장했으면 already_answered', async () => {
        const { p } = ports({ status: 'approved', answer_text: '로그인했습니다', consumed_at: new Date().toISOString() });
        expect(await answerHandoffQuestion(input, p)).toEqual({ answer: 'already_answered', resumed: false });
    });

    it('글 없이 승인돼 닫힌 질문은 답이 저장된 적이 없으므로 already_answered 가 아니라 expired', async () => {
        for (const answer_text of [null, '', '   ']) {
            const { p, calls } = ports({ status: 'approved', answer_text });
            expect(await answerHandoffQuestion(input, p)).toEqual({ answer: 'expired', resumed: false });
            expect(calls.resume).toBe(0);
        }
    });

    it('거절·만료된 질문은 expired', async () => {
        const { p } = ports({ status: 'rejected', answer_text: null });
        expect(await answerHandoffQuestion(input, p)).toEqual({ answer: 'expired', resumed: false });
    });

    it('이번 요청이 저장했으면 answered — 기다리는 쪽이 있으면 깨우고 재개하지 않는다', async () => {
        const { p, calls } = ports(undefined, true);
        expect(await answerHandoffQuestion(input, p)).toEqual({ answer: 'answered', resumed: false });
        expect(calls).toEqual({ wake: 1, resume: 0 });
    });
});
