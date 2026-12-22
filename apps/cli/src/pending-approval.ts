/**
 * 서버 승인 대기 한 건을 터미널에서 묻고 서버에 보낸다 — 판정·글은 `approval-question`, 여기는 묻기·보내기만 한다.
 * 입출력(터미널·REST)은 주입받아 시험이 보내는 본문을 그대로 확인한다. 서버가 준 글은 보이는 꼴(`visible`)로 찍는다.
 *
 * 보내는 곳: 결정은 `POST /approvals/:id/approve|reject`(본문 없음), 답은 `POST /approvals/:id/answer {text}`.
 * 정해진 선택지 질문은 선택지 **id** 를 답으로 보낸다(웹 카드와 같다 — 서버는 id·번호·이름을 모두 받는다).
 */
import { approvalQuestionText, composeAnswer, interpretAnswer, renderInputHint, renderQuestion } from './ask-human';
import {
    TEXT, answerChoices, choiceQuestionIntro, elicitHint, interpretChoice, interpretHandoff, interpretTextAnswer, interpretYesNo,
    isRejectInput, pendingAnswerKind, renderChoices, structuredOf,
} from './approval-question';
import type { OpenDialog, Terminal } from './tty';
import { visibleLine, visibleQuestion } from './visible';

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

/** approved·rejected·answered 는 서버에 보냈다는 뜻, left 는 보내지 않고 웹에서 답하도록 둔 것. */
export type PendingOutcome = 'approved' | 'rejected' | 'answered' | 'left';

const YELLOW = '\x1b[33m';
const DIM = '\x1b[2m';
const RESET = '\x1b[0m';

/** 사람이 정한 것 — left 는 보내지 않고 웹에서 답하도록 둔다. */
type Reply = { kind: 'approve' | 'reject' | 'left' } | { kind: 'answer'; text: string };

const REJECT: Reply = { kind: 'reject' };

/** 묻는 중에 입력이 끝났다(Ctrl+D·끊긴 터미널). */
class InputEnded extends Error {}

/**
 * 승인 대기 한 건 처리 — 보내기가 실패하면 예외를 그대로 던진다(호출부가 다음 폴링에서 다시 묻는다).
 * 터미널은 묻는 동안만 쥔다 — 보내기가 늦어도 셸 실행 확인을 막지 않는다.
 */
export async function handlePendingApproval(p: PendingItem, api: ApprovalSender, open: OpenDialog): Promise<PendingOutcome> {
    const reply = await open((term) => decide(p, term));
    switch (reply.kind) {
        case 'approve': await api.answerApproval(p.approvalId, 'approve'); return 'approved';
        case 'reject': await api.answerApproval(p.approvalId, 'reject'); return 'rejected';
        case 'answer': await api.answerQuestion(p.approvalId, reply.text); return 'answered';
        case 'left': return 'left';
    }
}

/** 답할 사람이 없으면(비대화형, 입력이 끝남) 모두 거절한다 — 질문을 승인으로 풀지 않는다(서버 자동 승인이 질문을 풀지 않는 것과 같은 원칙). */
async function decide(p: PendingItem, term: Terminal): Promise<Reply> {
    if (!term.interactive) return REJECT;
    try {
        return await askReply(p, term);
    } catch (e) {
        if (e instanceof InputEnded) return REJECT;
        throw e;
    }
}

async function askReply(p: PendingItem, term: Terminal): Promise<Reply> {
    const ask = async (question: string): Promise<string> => {
        const input = await term.ask(question);
        if (input === null) throw new InputEnded();
        return input;
    };
    const text = p.question || approvalQuestionText(p.args);
    const kind = pendingAnswerKind(p.toolName, p.args);
    if (kind === 'tool') {
        const desc = text ? visibleQuestion(text) : visibleLine(`${p.toolName}${p.kind ? ` (${p.kind})` : ''}`);
        return { kind: interpretYesNo(await ask(`\n${YELLOW}${TEXT.toolHead}${RESET}: ${desc}\n  ${TEXT.toolChoices}: `)) };
    }

    /** `shown` 은 보이는 꼴이다. */
    const head = (shown: string): void => term.say(`\n${YELLOW}${TEXT.questionHead}${RESET}${shown ? `: ${shown}` : ''}`);
    const body = text ? visibleQuestion(text) : visibleLine(p.toolName);
    /** 글 답 — 빈 입력은 다시 묻고, /거절 은 거절. */
    const askText = async (): Promise<Reply> => {
        for (;;) {
            const got = interpretTextAnswer(await ask(`  ${TEXT.textHint}: `));
            if (got.kind !== 'retry') return got;
            term.say(`  ${got.message}`);
        }
    };

    switch (kind) {
        case 'choices': {
            // 선택지가 곧 답이다 — 웹 카드처럼 거절은 없다(중단도 선택지 하나다). 빈 입력·모르는 답은 다시 묻는다.
            const choices = answerChoices(p.toolName, p.args);
            head(visibleQuestion(choiceQuestionIntro(text)));
            term.say(renderChoices(choices));
            for (;;) {
                const got = interpretChoice(choices, await ask(`  ${TEXT.choiceHint(choices.length)}: `));
                if (got.ok) return { kind: 'answer', text: got.id };
                term.say(`  ${got.message}`);
            }
        }
        case 'approval':
            head(body);
            return { kind: interpretYesNo(await ask(`  ${TEXT.approvalChoices}: `)) };
        case 'browserHandoff':
            head(body);
            term.say(`  ${TEXT.handoffNotice}`);
            if (interpretHandoff(await ask(`  ${TEXT.handoffChoices}: `)) === 'reject') return REJECT;
            term.say(`  ${DIM}${TEXT.handoffLeft}${RESET}`);
            return { kind: 'left' };
        case 'structured': {
            const asked = structuredOf(p.toolName, p.args);
            if (!asked) return askText();
            head(visibleQuestion(asked.intro));
            term.say(`  ${DIM}${TEXT.rejectHint}${RESET}`);
            const picks: string[] = [];
            for (const [i, q] of asked.questions.entries()) {
                term.say(renderQuestion(q, i, asked.questions.length));
                for (;;) {
                    const input = await ask(`  ${renderInputHint(q)}`);
                    if (isRejectInput(input)) return REJECT;
                    const got = interpretAnswer(q, input);
                    if (got.ok) { picks.push(got.answer); break; }
                    term.say(`  ${got.message}`);
                }
            }
            return { kind: 'answer', text: composeAnswer(asked.questions, picks) };
        }
        case 'elicit':
            head(body);
            term.say(`  ${elicitHint(p.args)}`);
            return askText();
        default:
            head(body);
            return askText();
    }
}
