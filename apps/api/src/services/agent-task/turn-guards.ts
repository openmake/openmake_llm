/**
 * 턴 응답 가드 — 빈 응답 판별과 같은 응답 반복 감지(AgentTaskService 에서 분리 — 파일 크기 가드).
 *
 * @module services/agent-task/turn-guards
 */
import type { ToolCall } from '../../llm/types';
import { isConfirmedEmptyStop } from '../../llm/external-tool-policy';

interface TurnResult {
    content?: string | null;
    tool_calls?: ToolCall[];
}

/**
 * PURE: 빈 응답 중에서도 "확정된 빈 stop" — 상류가 stop 으로 끝냈고 본문·도구 호출·추론이 모두 없으며 깨진 도구 인자도 없다.
 * 외부 필수 턴의 내부 전환(하네스 P1)만 이것을 쓴다. 종료 사유를 모르거나 length·거절이면 거짓 — 기존 빈 응답 유도(isEmptyTurn)로 둔다.
 */
export function isConfirmedEmptyToolTurn(result: TurnResult & { thinking?: string; metrics?: { finish_reason?: string } }): boolean {
    return isConfirmedEmptyStop({
        finishReason: result.metrics?.finish_reason ?? null, content: result.content, toolCallCount: result.tool_calls?.length ?? 0,
        thinking: result.thinking, droppedToolFragment: (result.tool_calls ?? []).some((c) => c.argumentsInvalid),
    });
}

/**
 * PURE: 본문도 도구 호출도 없는 응답. 로컬 모델이 가끔 내는 일시적 빈 응답을 그대로 최종 답변으로 받으면
 * 작업이 빈 결과로 끝나거나(판정 통과) 체크포인트가 지워진 채 실패한다(판정 미달성).
 */
export function isEmptyTurn(result: TurnResult): boolean {
    return (!result.tool_calls || result.tool_calls.length === 0) && !(result.content ?? '').trim();
}

/**
 * 같은 응답(본문 + 도구 호출의 이름·인자)이 threshold 회 연속인지. signatures 는 제자리 갱신한다(최근 threshold 개만 유지).
 * OpenManus BaseAgent.is_stuck 패턴 — 무한 루프·제자리 맴돌기 방지.
 */
export function pushStuckSignature(signatures: string[], result: TurnResult, threshold: number): boolean {
    const sig = JSON.stringify({
        c: result.content ?? '',
        t: (result.tool_calls ?? []).map((x) => ({ n: x.function.name, a: x.function.arguments })),
    });
    signatures.push(sig);
    if (signatures.length > threshold) signatures.shift();
    return signatures.length >= threshold && signatures.every((s) => s === sig);
}
