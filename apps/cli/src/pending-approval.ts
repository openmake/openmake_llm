/**
 * 서버 승인 대기 한 건을 터미널에서 묻고 서버에 보낸다 — 판정·글은 `approval-question`, 여기는 묻기·보내기만 한다.
 * 입출력(터미널·REST)은 주입받아 시험이 보내는 본문을 그대로 확인한다.
 *
 * 보내는 곳: 결정은 `POST /approvals/:id/approve|reject`(본문 없음), 답은 `POST /approvals/:id/answer {text}`.
 * 정해진 선택지 질문은 선택지 **id** 를 답으로 보낸다(웹 카드와 같다 — 서버는 id·번호·이름을 모두 받는다).
 */
import { approvalQuestionText, composeAnswer, interpretAnswer, renderInputHint, renderQuestion } from './ask-human';
import {
    TEXT, answerChoices, choiceQuestionIntro, elicitHint, interpretChoice, interpretHandoff, interpretTextAnswer, interpretYesNo,
    isRejectInput, pendingAnswerKind, renderChoices, structuredOf,
} from './approval-question';

export interface PendingItem {
    approvalId: string;
    toolName: string;
    args?: unknown;
    /** 옛 서버가 싣던 필드 — 지금 서버는 보내지 않는다(인자의 question 을 쓴다). */
    kind?: string;
    question?: string;
}

export interface ApprovalSender {
    answerApproval(approvalId: string, decision: 'approve' | 'reject'): Promise<unknown>;
    answerQuestion(approvalId: string, text: string): Promise<unknown>;
}

export interface Terminal {
    /** 대화형(TTY)인가 — 아니면 답할 사람이 없다. */
    interactive: boolean;
    ask(question: string): Promise<string>;
    say(line: string): void;
}

/** approved·rejected·answered 는 서버에 보냈다는 뜻, left 는 보내지 않고 웹에서 답하도록 둔 것. */
export type PendingOutcome = 'approved' | 'rejected' | 'answered' | 'left';

const YELLOW = '\x1b[33m';
const DIM = '\x1b[2m';
const RESET = '\x1b[0m';

/** 승인 대기 한 건 처리 — 보내기가 실패하면 예외를 그대로 던진다(호출부가 다음 폴링에서 다시 묻는다). */
export async function handlePendingApproval(p: PendingItem, api: ApprovalSender, term: Terminal): Promise<PendingOutcome> {
    const reject = async (): Promise<PendingOutcome> => { await api.answerApproval(p.approvalId, 'reject'); return 'rejected'; };
    const answer = async (text: string): Promise<PendingOutcome> => { await api.answerQuestion(p.approvalId, text); return 'answered'; };
    // 비대화형 — 답할 사람이 없어 모두 거절한다. 질문을 승인으로 풀지 않는다(서버 자동 승인이 질문을 풀지 않는 것과 같은 원칙).
    if (!term.interactive) return reject();

    const kind = pendingAnswerKind(p.toolName, p.args);
    const body = p.question || approvalQuestionText(p.args);
    if (kind === 'tool') {
        const desc = body || `${p.toolName}${p.kind ? ` (${p.kind})` : ''}`;
        const decision = interpretYesNo(await term.ask(`\n${YELLOW}${TEXT.toolHead}${RESET}: ${desc}\n  ${TEXT.toolChoices}: `));
        await api.answerApproval(p.approvalId, decision);
        return decision === 'approve' ? 'approved' : 'rejected';
    }

    const head = (text: string): void => term.say(`\n${YELLOW}${TEXT.questionHead}${RESET}${text ? `: ${text}` : ''}`);
    /** 글 답 — 빈 입력은 다시 묻고, /거절 은 거절. */
    const askText = async (): Promise<PendingOutcome> => {
        for (;;) {
            const got = interpretTextAnswer(await term.ask(`  ${TEXT.textHint}: `));
            if (got.kind === 'reject') return reject();
            if (got.kind === 'answer') return answer(got.text);
            term.say(`  ${got.message}`);
        }
    };

    switch (kind) {
        case 'choices': {
            // 선택지가 곧 답이다 — 웹 카드처럼 거절은 없다(중단도 선택지 하나다). 빈 입력·모르는 답은 다시 묻는다.
            const choices = answerChoices(p.toolName, p.args);
            head(choiceQuestionIntro(body));
            term.say(renderChoices(choices));
            for (;;) {
                const got = interpretChoice(choices, await term.ask(`  ${TEXT.choiceHint(choices.length)}: `));
                if (got.ok) return answer(got.id);
                term.say(`  ${got.message}`);
            }
        }
        case 'approval': {
            head(body || p.toolName);
            const decision = interpretYesNo(await term.ask(`  ${TEXT.approvalChoices}: `));
            await api.answerApproval(p.approvalId, decision);
            return decision === 'approve' ? 'approved' : 'rejected';
        }
        case 'browserHandoff': {
            head(body || p.toolName);
            term.say(`  ${TEXT.handoffNotice}`);
            if (interpretHandoff(await term.ask(`  ${TEXT.handoffChoices}: `)) === 'reject') return reject();
            term.say(`  ${DIM}${TEXT.handoffLeft}${RESET}`);
            return 'left';
        }
        case 'structured': {
            const asked = structuredOf(p.toolName, p.args);
            if (!asked) return askText();
            head(asked.intro);
            term.say(`  ${DIM}${TEXT.rejectHint}${RESET}`);
            const picks: string[] = [];
            for (const [i, q] of asked.questions.entries()) {
                term.say(renderQuestion(q, i, asked.questions.length));
                for (;;) {
                    const input = await term.ask(`  ${renderInputHint(q)}`);
                    if (isRejectInput(input)) return reject();
                    const got = interpretAnswer(q, input);
                    if (got.ok) { picks.push(got.answer); break; }
                    term.say(`  ${got.message}`);
                }
            }
            return answer(composeAnswer(asked.questions, picks));
        }
        case 'elicit':
            head(body || p.toolName);
            term.say(`  ${elicitHint(p.args)}`);
            return askText();
        default:
            head(body || p.toolName);
            return askText();
    }
}
