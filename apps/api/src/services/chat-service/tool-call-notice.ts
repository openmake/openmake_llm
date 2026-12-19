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
 * @module services/chat-service/tool-call-notice
 */
import { createLogger } from '../../utils/logger';
import { CHAT_TOOL_CARD } from '../../config/runtime-limits';
import { prepareToolArgs } from '../agent-task/tool-args';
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

/** 도구 호출 요약 — 채팅의 도구 카드가 보여 준다. */
export interface ToolCallSummary { ok: boolean; durationMs: number; args?: string; preview?: string }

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

type ToolResources = Array<{ uri: string; mimeType?: string; text?: string }>;

/** 실행부가 결과 글 말고 화면·답변에 따로 내는 것 — 리소스 카드, 웹검색 출처, 답변 조각, 불러온 스킬. */
export interface ToolSideOutput { resources: ToolResources; sources?: SearchSourceRef[]; answer?: string; activatedSkills?: string[] }

/** 알림 짝이 쓰는 콜백 — 채팅 경로의 deps 에서 두 개만 본다. */
export type ToolCallNoticeDeps = Pick<ExternalProviderDeps, 'mcpToolStartCallback' | 'mcpToolResultCallback'>;

/** 알림 콜백(WS 전송)의 실패가 도구 실행·결과 전달을 깨지 않게 한다. */
function notifySafely(what: string, fn: () => void): void {
    try { fn(); } catch (e) { logger.warn(`${what} 콜백 실패: ${e instanceof Error ? e.message : String(e)}`); }
}

function notifyResult(deps: ToolCallNoticeDeps, toolName: string, toolArgs: Record<string, unknown>, text: string, side: ToolSideOutput, startedAt: number): void {
    const cb = deps.mcpToolResultCallback;
    if (!cb) return;
    notifySafely('onMcpToolResult', () => cb({
        toolName, resources: side.resources, ...(side.sources ? { sources: side.sources } : {}),
        ...(side.activatedSkills ? { activatedSkills: side.activatedSkills } : {}),
        summary: summarizeToolCall(toolArgs, text, Date.now() - startedAt),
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
