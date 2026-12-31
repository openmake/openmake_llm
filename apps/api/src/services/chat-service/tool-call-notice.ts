/**
 * 채팅 도구 호출 한 번의 화면 알림 짝 — "시작을 알리고 → 실행하고 → 결과 요약을 알린다"를 한 자리에 둔다.
 *
 * 웹 도구 카드는 시작(`mcp_tool_start`)으로 "실행 중" 카드를 만들고 결과(`mcp_tool_result.summary`)로 성공·실패를 닫는다.
 * 답변이 끝났는데 결과를 못 받은 카드는 실패로 닫는다(apps/web lib/tool-calls settleToolCalls — 결과를 못 받은 호출 = 중단·오류).
 * 그래서 서버 쪽 계약은 **시작을 알린 호출은 반드시 결과도 알린다(호출당 정확히 한 번)** 이다. 도구 실행부(executeExternalTool)와
 * 배치의 위임·병렬 위임·오케스트레이션 갈래가 모두 이 도우미를 거친다 — 2026-12-19 운영에서 위임 갈래가 시작만 알려
 * 성공한 delegate_agent_task 카드가 "실패"로 보였다.
 *
 * 성공·실패 판정은 도구 결과 글의 접두 하나로 한다(isToolErrorResult) — 실행부는 실패를 `Error: …` 글로 돌려준다.
 *
 * 승인을 받지 못해 실행하지 않은 호출(사람의 거절·무응답·승인 채널 없음·바닥 거절)은 시작을 알리지 않고 결과(거절 요약) 한 번만
 * 알린다(notifyToolCallDenied) — 웹은 시작 없이 온 거절 결과를 "거절됨" 카드로 붙인다(2026-12-19, 그전에는 카드가 아예 없었다).
 *
 * 실행부 안에서 정책이 막은 호출(역할 게이트·정책 훅·반출 관문·위험 인자/경로·SSRF)과 서킷이 잠시 막은 호출(circuit)은 시작을 알린 뒤
 * 결과로 거절을 알린다 — 실행부가 도구 결과의 거절 표지(MCPToolResult.denial, 거절한 자리가 싣는다)를 side 에 담으면 요약에
 * denied·deniedPolicy 를 싣는다. 결과 글로 되짚지 않는다(외부 API 의 401/403 은 종전대로 실패). 웹은 deniedPolicy 가 있는 거절로
 * "실행 중" 카드를 거절로 닫는다(circuit 이면 머리말이 "일시 차단").
 *
 * @module services/chat-service/tool-call-notice
 */
import { createLogger } from '../../utils/logger';
import { CHAT_TOOL_CARD } from '../../config/runtime-limits';
import { prepareToolArgs } from '../agent-task/tool-args';
import type { ApprovalRejectReason } from '../task-sandbox/approval-gate';
import type { ToolPolicyDenial, ToolPolicyDenialKind } from '../../tool-contract/types';
import { denialRetryAfterMs } from '../../tool-contract/tool-denial';
import type { ExternalProviderDeps } from './external-provider-types';
import type { SearchSourceRef } from '../../tools/web-search/types';

const logger = createLogger('ChatExternalProvider');

/** 실패한 도구 호출의 결과 글 접두 — 실행부(도구·위임·오케스트레이션)가 실패를 이 접두의 글로 모델에게 돌려준다. */
export const TOOL_ERROR_RESULT_PREFIX = 'Error:';

/** PURE: 도구 결과 글이 실패인가 — 도구 카드(summary.ok)와 오케스트레이션 셰도우 계측(success)이 같은 판정을 쓴다. */
export function isToolErrorResult(resultText: string): boolean {
    return resultText.startsWith(TOOL_ERROR_RESULT_PREFIX);
}

/** 요청 중단으로 실행하지 않은 도구 호출의 결과 문구(#1474) — 도구 실행부와 배치 루프가 같은 문구를 쓴다. */
export function abortedToolResult(toolName: string): string {
    return `${TOOL_ERROR_RESULT_PREFIX} 요청이 중단되어 도구를 실행하지 않았습니다: ${toolName}`;
}

/** PURE: 화면에 보낼 길이로 자른다 — 넘으면 말줄임표를 붙인다. */
function clip(text: string, max: number): string {
    return text.length > max ? `${text.slice(0, max)}…` : text;
}

/**
 * 도구 호출 요약 — 채팅의 도구 카드가 보여 준다.
 * denied: 승인을 받지 못했거나 정책·서킷이 막아 실행하지 않은 호출(ok 는 false — 이 필드를 모르는 클라이언트에는 종전 "실패" 카드로 보인다).
 * deniedReason: 승인 거절의 사유 — 승인 결정 알림(chat_approval_decided.reason)과 같은 어휘. 시작 알림 없이 온다.
 * deniedPolicy: 실행부 안 정책 거절·서킷 차단의 종류(MCPToolResult.denial.kind) — 시작 알림 뒤에 온다. deniedReason 과 함께 실리지 않는다.
 * deniedRetryAfterMs: 서킷 차단(deniedPolicy circuit)에만 — 막힌 순간 기준 차단이 풀릴 때까지 남은 시간(ms, MCPToolResult.denial.retryAfterMs).
 *   웹은 받은 시각 기준으로 "약 N분 뒤 다시"를 붙인다. 모르면 싣지 않는다.
 * allowedServerKey·allowedServerName: 사용자가 이 대화에서 계속 허용한 외부 서버의 호출(chat-approval-grant) — 웹이 표시하고 거기서 허용을 거둔다.
 */
export interface ToolCallSummary {
    ok: boolean;
    durationMs: number;
    args?: string;
    preview?: string;
    denied?: boolean;
    deniedReason?: ApprovalRejectReason;
    deniedPolicy?: ToolPolicyDenialKind;
    deniedRetryAfterMs?: number;
    allowedServerKey?: string;
    allowedServerName?: string;
}

/**
 * PURE: 도구 호출 한 번의 요약 — 채팅의 도구 카드가 보여 준다(성공·실패, 걸린 시간, 인자, 결과 앞부분).
 * 인자는 에이전트 작업과 같은 가림 규칙(prepareToolArgs)을 거친다. 결과 전문은 싣지 않는다.
 */
export function summarizeToolCall(toolArgs: Record<string, unknown>, resultText: string, durationMs: number): ToolCallSummary {
    const masked = prepareToolArgs(toolArgs);
    const args = masked === undefined ? undefined : clip(JSON.stringify(masked), CHAT_TOOL_CARD.ARGS_CHARS);
    const preview = resultText.trim() ? clip(resultText.trim(), CHAT_TOOL_CARD.PREVIEW_CHARS) : undefined;
    return { ok: !isToolErrorResult(resultText), durationMs, ...(args ? { args } : {}), ...(preview ? { preview } : {}) };
}

/**
 * PURE: 승인을 받지 못해 실행하지 않은 호출의 요약 — 인자 가림·결과 앞부분은 summarizeToolCall 과 같고(앞부분은 모델에게 돌려준 거절 글),
 * 실행하지 않았으니 걸린 시간은 0(승인을 기다린 시간은 도구 시간이 아니다 — 배치도 approvalWaitMs 로 따로 뺀다).
 */
export function summarizeDeniedToolCall(toolArgs: Record<string, unknown>, deniedText: string, reason: ApprovalRejectReason | undefined): ToolCallSummary {
    // 묻지 못한 것(서버를 고를 수 없다, 요청이 저장됐는지 모른다) — 거절이 아니라 오류다
    if (reason === 'unsaved' || reason === 'server_changed' || reason === 'server_unread' || reason === 'server_ambiguous') return { ...summarizeToolCall(toolArgs, deniedText, 0), ok: false };
    return { ...summarizeToolCall(toolArgs, deniedText, 0), ok: false, denied: true, ...(reason ? { deniedReason: reason } : {}) };
}

type ToolResources = Array<{ uri: string; mimeType?: string; text?: string }>;

/**
 * PURE: 실행부 안에서 정책이 막은 호출의 요약 — summarizeToolCall 에 거절 표시(denied·deniedPolicy)를 더한다.
 * 결과 글이 실패(`Error: …`)일 때만 거절로 싣는다(표지가 있어도 성공 글이면 종전 요약 그대로). 걸린 시간은 잰 값 그대로(웹은 거절 줄에 시간을 보이지 않는다).
 * 서킷 차단이면 남은 차단 시간(deniedRetryAfterMs)도 싣는다 — 값의 규칙은 tool-denial 한 곳(서킷·0 이상 정수일 때만).
 */
export function summarizePolicyDeniedToolCall(
    toolArgs: Record<string, unknown>, resultText: string, durationMs: number, denial: ToolPolicyDenial,
): ToolCallSummary {
    const summary = summarizeToolCall(toolArgs, resultText, durationMs);
    if (summary.ok) return summary;
    const retryAfterMs = denialRetryAfterMs(denial);
    return { ...summary, denied: true, deniedPolicy: denial.kind, ...(retryAfterMs !== undefined ? { deniedRetryAfterMs: retryAfterMs } : {}) };
}

/** 사용자가 이 대화에서 계속 허용한 외부 서버 — asked 는 이번 호출을 카드로 물었는가(카드에서 계속 허용을 고른 그 호출) */
export interface AllowedServer { key: string; name: string; asked: boolean }

/**
 * 실행부가 결과 글 말고 화면·답변에 따로 내는 것 — 리소스 카드, 웹검색 출처, 답변 조각, 불러온 스킬,
 * 정책 거절 표지(도구 결과의 denial — 도구 카드가 "실패" 대신 "거절됨 · 사유"로 닫는다).
 */
export interface ToolSideOutput {
    resources: ToolResources;
    sources?: SearchSourceRef[];
    answer?: string;
    activatedSkills?: string[];
    denial?: ToolPolicyDenial;
    /** 이 대화에서 계속 허용한 서버의 호출이면 그 서버 */
    allowedServer?: AllowedServer;
}

/** 알림 짝이 쓰는 콜백 — 채팅 경로의 deps 에서 두 개만 본다. */
export type ToolCallNoticeDeps = Pick<ExternalProviderDeps, 'mcpToolStartCallback' | 'mcpToolResultCallback'>;

/** 알림 콜백(WS 전송)의 실패가 도구 실행·결과 전달을 깨지 않게 한다. */
function notifySafely(what: string, fn: () => void): void {
    try { fn(); } catch (e) { logger.warn(`${what} 콜백 실패: ${e instanceof Error ? e.message : String(e)}`); }
}

function notifyResult(deps: ToolCallNoticeDeps, toolName: string, toolArgs: Record<string, unknown>, text: string, side: ToolSideOutput, startedAt: number): void {
    const cb = deps.mcpToolResultCallback;
    if (!cb) return;
    const durationMs = Date.now() - startedAt;
    notifySafely('onMcpToolResult', () => cb({
        toolName, resources: side.resources, ...(side.sources ? { sources: side.sources } : {}),
        ...(side.activatedSkills ? { activatedSkills: side.activatedSkills } : {}),
        summary: side.denial
            ? summarizePolicyDeniedToolCall(toolArgs, text, durationMs, side.denial)
            : {
                ...summarizeToolCall(toolArgs, text, durationMs),
                ...(side.allowedServer ? { allowedServerKey: side.allowedServer.key, allowedServerName: side.allowedServer.name } : {}),
            },
    }));
}

/**
 * 도구 호출 한 번을 알림 짝으로 감싸 실행한다 — 시작을 알리고, run 을 실행하고, 결과 요약(+run 이 side 에 담은 리소스·출처·스킬)을
 * 한 번 알린 뒤 결과 글을 돌려준다.
 * - 이미 중단된 요청(signal.aborted)은 run 을 부르지 않는다 — 진행 표시("실행 중")도 보내지 않고 결과는 실패로 알린다(#1474).
 * - run 은 실패를 `Error: …` 글로 돌려주는 계약이다. 어긋나 throw 해도 실패 결과를 알린 뒤 그대로 다시 던진다(던졌을 때의 처리는 호출부 몫).
 * - 알림 콜백이 throw 해도 결과 글은 그대로 돌려준다.
 * side 를 넘기면 run 이 거기에 담은 것을 호출부도 읽는다(출처·답변 조각 수집).
 */
export async function runToolCallWithNotice(
    deps: ToolCallNoticeDeps,
    toolName: string,
    toolArgs: Record<string, unknown>,
    run: (side: ToolSideOutput) => Promise<string>,
    opts: { signal?: AbortSignal; side?: ToolSideOutput } = {},
): Promise<string> {
    const side = opts.side ?? { resources: [] };
    const startedAt = Date.now();
    if (opts.signal?.aborted) {
        const text = abortedToolResult(toolName);
        notifyResult(deps, toolName, toolArgs, text, side, startedAt);
        return text;
    }
    const startCb = deps.mcpToolStartCallback;
    if (startCb) notifySafely('onMcpToolStart', () => startCb({ toolName }));
    let text: string;
    try {
        text = await run(side);
    } catch (err) {
        notifyResult(deps, toolName, toolArgs, `${TOOL_ERROR_RESULT_PREFIX} ${err instanceof Error ? err.message : String(err)}`, { resources: [] }, startedAt);
        throw err;
    }
    notifyResult(deps, toolName, toolArgs, text, side, startedAt);
    return text;
}

/**
 * 승인을 받지 못해 실행하지 않은 호출을 알린다 — 시작은 알리지 않고(실행하지 않았다) 거절 요약을 담은 결과를 한 번 알린다.
 * 배치의 거절 갈래(external-tool-batch)가 승인 게이트의 거절마다 부른다. 알림 콜백이 throw 해도 배치를 깨지 않는다.
 * - 중단(abort — 승인을 기다리던 중 요청이 끊김)은 거절이 아니다: 알리지 않는다(중단 건너뜀과 같이 카드 없음).
 */
export function notifyToolCallDenied(
    deps: ToolCallNoticeDeps,
    toolName: string,
    toolArgs: Record<string, unknown>,
    deniedText: string,
    reason: ApprovalRejectReason | undefined,
): void {
    if (reason === 'abort') return;
    const cb = deps.mcpToolResultCallback;
    if (!cb) return;
    notifySafely('onMcpToolResult', () => cb({ toolName, resources: [], summary: summarizeDeniedToolCall(toolArgs, deniedText, reason) }));
}
