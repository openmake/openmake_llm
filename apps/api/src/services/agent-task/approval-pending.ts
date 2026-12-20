/**
 * 승인 대기 진입 알림 — 부모 턴의 승인(turn-executor)과 delegate 서브에이전트 안의 승인이 같은 발행을 쓴다.
 *
 * @module services/agent-task/approval-pending
 */
import { getUnifiedDatabase } from '../../data/models/unified-database';
import { HITL_ALWAYS_WAIT_TOOLS } from '../../config/tool-policy';
import { MODEL_SWITCH_QUESTION_TOOL } from '../../config/role-model-fallback';
import { APPROVAL_PUSH_EXCERPT_TOOLS, APPROVAL_PUSH_FOLD_PATTERN, APPROVAL_PUSH_QUESTION_MAX_CHARS } from '../../config/agent-task-approval';
import { APPROVAL_PUSH_ELLIPSIS, MODEL_SWITCH_PUSH_SUBJECT, getQuestionPendingPush, getToolApprovalPendingPush } from '../../prompts/agent-task-approval-push';
import { redactEmails, redactSecrets } from '../../utils/redact';
import { getPushService } from '../PushService';
import type { BridgeNoticeQuestionInfo } from '../local-bridge/registry';
import type { TaskRuntime } from '../task-sandbox/runtime';

type AgentTaskUpdatePayload = Parameters<ReturnType<typeof getUnifiedDatabase>['updateAgentTask']>[1];

interface ApprovalPendingContext {
    userId: string;
    taskId: string;
    update: (u: AgentTaskUpdatePayload) => Promise<void>;
    taskRuntime: Pick<TaskRuntime, 'notifyApprovalPending'> | null;
}

/**
 * PURE: 푸시에 실을 질문 앞부분 — 한 줄로 접고 자격증명·이메일 주소를 가린 뒤 자른다(자른 뒤에 가리면 경계에 걸린 토큰 앞부분이
 * 패턴에 맞지 않아 그대로 나간다 — 알림 메일 제목 monitoring/alert-email 과 같은 순서). 글이 아니거나 비면 null.
 * 승인 행의 인자는 이미 가린 사본(approval-redact)이지만, 그 가림은 env 로 끌 수 있고 잠금 화면은 승인함보다 넓게 보여 다시 가린다.
 */
export function questionPushExcerpt(text: unknown): string | null {
    if (typeof text !== 'string') return null;
    const masked = redactEmails(redactSecrets(text.replace(APPROVAL_PUSH_FOLD_PATTERN, ' '))).trim();
    if (!masked) return null;
    const chars = Array.from(masked);
    if (chars.length <= APPROVAL_PUSH_QUESTION_MAX_CHARS) return masked;
    return `${chars.slice(0, APPROVAL_PUSH_QUESTION_MAX_CHARS).join('').trimEnd()}${APPROVAL_PUSH_ELLIPSIS}`;
}

/**
 * PURE: 승인 대기가 질문이면 무엇을 묻는지 — 도구 실행 승인이면 null. 질문형 판정은 HITL_ALWAYS_WAIT_TOOLS 한 곳이고,
 * 푸시(approvalPendingPush)와 실행 디바이스 알림(approvalPendingNoticeQuestion)이 같은 판정을 쓴다.
 * 역할 모델 전환 질문은 고정된 뜻(model_switch)이고, 질문 글을 에이전트·서버가 쓰는 질문(APPROVAL_PUSH_EXCERPT_TOOLS)만
 * 질문 앞부분을 싣는다(외부 MCP 서버의 입력 요청은 제3자 글이라 null). args 는 승인 행의 인자(PendingApproval.args)다.
 */
export function pendingQuestion(toolName: string, args?: Record<string, unknown>): { kind: 'model_switch' } | { kind: 'ask'; excerpt: string | null } | null {
    if (!HITL_ALWAYS_WAIT_TOOLS.has(toolName)) return null;
    if (toolName === MODEL_SWITCH_QUESTION_TOOL) return { kind: 'model_switch' };
    return { kind: 'ask', excerpt: APPROVAL_PUSH_EXCERPT_TOOLS.has(toolName) ? questionPushExcerpt(args?.question) : null };
}

/**
 * PURE: 승인 대기 푸시의 글자와 링크. 질문형이면 "답을 기다립니다" 꼴로, 역할 모델 전환 질문은 도구 이름 대신 뜻을,
 * 질문 앞부분이 있으면 그것을 싣는다(pendingQuestion). 링크는 작업 상세로 바로 연다.
 */
export function approvalPendingPush(taskId: string, toolName: string, args?: Record<string, unknown>): { title: string; body: string; url: string } {
    const url = `/agent-tasks?task=${encodeURIComponent(taskId)}`;
    const q = pendingQuestion(toolName, args);
    if (!q) return { ...getToolApprovalPendingPush(toolName), url };
    return { ...getQuestionPendingPush(q.kind === 'model_switch' ? MODEL_SWITCH_PUSH_SUBJECT : q.excerpt), url };
}

/**
 * PURE: 실행 디바이스 알림(bridge_notice)에 더 싣는 질문 정보 — 도구 실행 승인이면 null(종전 프레임 그대로).
 * 글은 디바이스가 자기 언어로 만든다. 질문 앞부분은 푸시와 같은 글(서버가 접고 가리고 자른 것)이다.
 */
export function approvalPendingNoticeQuestion(toolName: string, args?: Record<string, unknown>): BridgeNoticeQuestionInfo | null {
    const q = pendingQuestion(toolName, args);
    if (!q) return null;
    if (q.kind === 'model_switch') return { question: 'model_switch' };
    return q.excerpt ? { question: 'ask', questionExcerpt: q.excerpt } : { question: 'ask' };
}

/**
 * status='paused' + 알림. 알림은 두 채널: 푸시(웹 푸시 — 설정에서 켠 사용자만, 운영 구독 0건이던 opt-in — 와 iOS 네이티브 푸시가
 * 같은 글) + 로컬 실행 작업이면 실행 디바이스(컴패니언 네이티브 알림, 2026-09-11). 디바이스 알림엔 도구 이름과, 질문형이면
 * 질문 정보를 더 싣는다(2026-12-20) — 그 정보를 아는 디바이스는 "답을 기다린다"는 글을, 모르는 구 디바이스는 도구 이름으로 종전 글을 만든다.
 */
export function notifyApprovalPending(c: ApprovalPendingContext, toolName: string, args?: Record<string, unknown>): void {
    void c.update({ status: 'paused' }).catch(() => { /* noop */ });
    void getPushService().sendPush(c.userId, approvalPendingPush(c.taskId, toolName, args)).catch(() => { /* noop */ });
    const question = approvalPendingNoticeQuestion(toolName, args);
    try {
        if (question) c.taskRuntime?.notifyApprovalPending(toolName, question);
        else c.taskRuntime?.notifyApprovalPending(toolName);
    } catch { /* 알림 실패는 작업에 영향 없음 */ }
}

/**
 * delegate 서브에이전트 안의 승인 대기 훅 — 유예 안에서도 부모 턴의 승인처럼 부모를 paused 로 두고,
 * 결정(승인·거절)이 나면 running 으로 되돌린다. 주차되면 결정 훅이 불리지 않아 paused 로 남는다.
 */
export function buildSubagentApprovalHooks(p: Omit<ApprovalPendingContext, 'taskRuntime'> & {
    getCurStatus: () => string;
    /** 런타임은 delegate 팩토리보다 늦게 만들어진다 — 호출 시점에 읽는다. */
    getTaskRuntime: () => ApprovalPendingContext['taskRuntime'];
}): { onApprovalPending: (toolName: string, args?: Record<string, unknown>) => void; onApprovalDecided: () => void } {
    return {
        onApprovalPending: (toolName, args) => notifyApprovalPending({ userId: p.userId, taskId: p.taskId, update: p.update, taskRuntime: p.getTaskRuntime() }, toolName, args),
        onApprovalDecided: () => {
            if (p.getCurStatus() === 'paused') void p.update({ status: 'running' }).catch(() => { /* noop */ });
        },
    };
}
