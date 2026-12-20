/**
 * 미해결 쓰기 확인 — 결과를 알 수 없는 브라우저 쓰기가 있으면 다음 쓰기 전에 사용자에게 묻는다(승인 정책 none 이어도).
 *
 * 질문 채널(ask_human)로 묻는다: 자동 승인·무인 실행이 대신 답하지 않는 유일한 채널이다. 확인은 미해결 호출 id 들과 이번 호출 id 에
 * 묶이고(인자 해시), 명시적 승인만 허가다 — 글 답변·거절·만료는 실행하지 않는다. 유예가 지나면 주차하고, 재개된 같은 호출이
 * 같은 인자로 다시 물어 그 사이 내린 결정을 이어받는다.
 *
 * @module services/task-sandbox/browser-unresolved-gate
 */
import { getBrowserUnresolvedWriteQuestion } from '../../prompts/agent-task-browser-session';
import { getApprovalRegistry } from './approval-gate';
import type { UnresolvedWriteGate } from './browser-call-runner';

/** 사용자 질문으로 묻는 도구 이름 — 승인함·재개 이어받기가 질문으로 다룬다 */
const QUESTION_TOOL = 'ask_human';
/**
 * 글이 아니라 승인·거절로 답하는 질문 표시 — 웹(apps/web/lib/hitl-question.ts isApprovalQuestion)이 입력란 대신 승인 버튼을 보이고
 * `/approve` 로 보낸다. 글 답은 여전히 거절이다
 */
export const APPROVAL_ANSWER_MODE = 'approval';

export function createUnresolvedWriteGate(taskId: string, approvalTimeoutMs: number): UnresolvedWriteGate {
    return {
        ask: async ({ callId, unresolvedIds, ctx, signal }) => {
            const r = await getApprovalRegistry().request(
                {
                    taskId, userId: ctx.userId, toolName: QUESTION_TOOL,
                    args: {
                        question: getBrowserUnresolvedWriteQuestion(unresolvedIds.length), answerMode: APPROVAL_ANSWER_MODE,
                        toolName: 'browser', callId, unresolvedCallIds: [...unresolvedIds].sort(),
                    },
                },
                { timeoutMs: approvalTimeoutMs, signal, onPending: (p) => ctx.onApprovalPending?.(p.toolName, p.args), parkable: true },
            );
            if (r.reason === 'parked') return { decision: 'parked', waitedMs: r.waitedMs };
            if (r.reason === 'abort') return { decision: 'aborted', waitedMs: r.waitedMs };
            const approved = r.decision === 'approved' && !r.text?.trim();
            // 승인은 레지스트리가 결정할 때 소비 표시를 남긴다(살아 있는 대기·재시작 이어받기 모두). 선점 트랜잭션은 승인한 id 묶음이
            // 지금 미해결 묶음과 같은지만 확인한다 — 비동기 저장을 다시 읽으면 경합으로 방금 내린 승인을 못 볼 수 있다
            return approved ? { decision: 'approved', waitedMs: r.waitedMs, consume: async () => true } : { decision: 'denied', waitedMs: r.waitedMs };
        },
    };
}
