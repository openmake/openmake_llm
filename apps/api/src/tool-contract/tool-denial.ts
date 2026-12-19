/**
 * 실행하지 않은 호출의 표지(ToolPolicyDenial)를 옮겨 싣는 한 규칙 — 디스패처(결과의 denial)·채팅 실행부(도구 카드 요약)·
 * 작업 실행부(스텝 표지)가 함께 쓴다. 종류(kind)와, 서킷 차단이면 남은 차단 시간(retryAfterMs)만 옮긴다.
 *
 * 남은 시간은 서킷 차단(circuit)이고 0 이상 정수일 때만 남는다 — 다른 종류에 붙었거나(정책 거절은 풀리는 시각이 없다)
 * 음수·소수·NaN 이면 버린다. 표지는 내장 도구·디스패처만 싣는다(외부 MCP 서버 결과의 것은 디스패처가 받지 않는다 — 그 규칙은 그대로).
 *
 * @module tool-contract/tool-denial
 */
import type { ToolPolicyDenial } from './types';

/** PURE: 표지의 남은 차단 시간(ms) — 서킷 차단이고 0 이상 정수일 때만, 아니면 undefined. */
export function denialRetryAfterMs(denial: ToolPolicyDenial): number | undefined {
    const ms = denial.retryAfterMs;
    return denial.kind === 'circuit' && typeof ms === 'number' && Number.isSafeInteger(ms) && ms >= 0 ? ms : undefined;
}

/** PURE: 표지를 옮겨 싣는다 — 종류와(서킷 차단이면) 남은 차단 시간만. 그 밖의 칸은 옮기지 않는다. */
export function copyToolPolicyDenial(denial: ToolPolicyDenial): ToolPolicyDenial {
    const retryAfterMs = denialRetryAfterMs(denial);
    return retryAfterMs === undefined ? { kind: denial.kind } : { kind: denial.kind, retryAfterMs };
}
