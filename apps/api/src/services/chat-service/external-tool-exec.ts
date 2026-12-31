/**
 * ============================================================
 * External Tool Exec — 외부 LLM tool calling 실행 + 사용량 기록
 * ============================================================
 *
 * external-provider.ts 에서 분리(600줄 CI 가드): 도구 루프 본체
 * (streamFromExternalProvider)와 독립적인 실행 유닛 2종.
 * - executeExternalTool: MCP 도구 실행 + user sandbox + 콜백 통지
 * - recordExternalUsageFireAndForget: 외부 provider 사용량 비차단 기록
 *
 * @module services/chat-service/external-tool-exec
 */
import { createLogger } from '../../utils/logger';
import { getActiveChatTurnIntegrations } from './turn-integrations';
import { recordByokCallUsage } from '../cost/byok-usage';
import { toolResultMaxChars } from '../../tools/tool-results';
import { toolContentToText } from '../../tool-contract/tool-content-text';
import { copyToolPolicyDenial } from '../../tool-contract/tool-denial';
import { recordChatToolEvidence } from '../../rsi/chat-evidence';
import { recordToolResultTruncation } from '../tool-result-truncation-recorder';
import { getToolRuntime } from '../../runtime-ports/tool-runtime';
import { resolvedCallOptions, type ApprovedDestination } from '../../tool-contract/canonical-tool-name';
import { isPersistableUserId } from '../../utils/user-id-validation';
import { runToolCallWithNotice, type AllowedServer, type ToolSideOutput } from './tool-call-notice';
import type { ResolvedProvider } from '../../providers/provider-router';
import type { ExternalProviderDeps } from './external-provider-types';

const logger = createLogger('ChatExternalProvider');

// 도구 카드 요약·중단 문구는 알림 짝(tool-call-notice)으로 옮겼다 — 종전 import 경로를 위해 재수출.
export { summarizeToolCall, abortedToolResult } from './tool-call-notice';

/**
 * 외부 LLM Tool Calling — MCP 도구 실행 + user sandbox. 시작을 알리고, 끝나면 결과 요약(+리소스·출처)을 콜백으로 한 번 알린다
 * (알림 짝 — tool-call-notice.runToolCallWithNotice, 이미 중단된 요청은 시작하지 않는다).
 * toolSources·answers 를 넘기면 이 호출의 출처 목록·답변 조각을 거기에 쌓는다 — 답변 끝에 붙이는 데 쓴다(콜백 유무와 무관).
 * signal: 채팅 요청의 중단 신호(#1474) — 런타임 포트 → 라우터 → 외부 MCP 호출까지 그대로 내려간다.
 * allowedServer: 사용자가 이 대화에서 계속 허용한 서버의 호출 — 도구 카드에 표시하고, 묻지 않고 실행한 것이면 감사(mcp_tool_call)에 남긴다.
 * to: 승인을 거친 외부 호출이 갈 곳 — 판정한 서버가 있으면 그 서버로만, 없으면 실행할 때 서버 하나를 정해 그리로만 보낸다.
 */
export async function executeExternalTool(
    deps: ExternalProviderDeps,
    toolName: string,
    toolArgs: Record<string, unknown>,
    toolSources?: NonNullable<ToolSideOutput['sources']>[],
    signal?: AbortSignal,
    answers?: string[],
    allowedServer?: AllowedServer,
    agentId?: string,
    to?: ApprovedDestination,
): Promise<string> {
    const side: ToolSideOutput = { resources: [], ...(allowedServer ? { allowedServer } : {}) };
    const text = await runToolCallWithNotice(deps, toolName, toolArgs, (s) => runExternalTool(deps, toolName, toolArgs, s, signal, agentId, to), {
        side, ...(signal ? { signal } : {}),
    });
    if (side.sources) toolSources?.push(side.sources);
    if (side.answer) answers?.push(side.answer);
    return text;
}

const toolUserId = (deps: ExternalProviderDeps): string | undefined => (deps.currentUserContext ? String(deps.currentUserContext.userId) : undefined);

/** 도구 실행 본체 — 결과를 LLM 컨텍스트 문자열로 돌려주고, 리소스·출처는 side 에 담는다. 절대 throw 하지 않는다. */
async function runExternalTool(
    deps: ExternalProviderDeps,
    toolName: string,
    toolArgs: Record<string, unknown>,
    side: ToolSideOutput,
    signal?: AbortSignal,
    agentId?: string,
    to?: ApprovedDestination,
): Promise<string> {
    try {
        const mcpClient = getToolRuntime();
        const baseCtx = deps.currentUserContext || {
            userId: 'guest',
            role: 'guest' as const,
        };
        // 사본에 싣는다 — 문맥은 턴이 함께 쓴다(다음 호출의 감사까지 따라가면 안 된다). 외부 서버 호출이라 문맥의 출처 번호를 미는 일도 없다.
        const userCtx = side.allowedServer && !side.allowedServer.asked ? { ...baseCtx, approvalBasis: 'chat_server_allowed' as const } : baseCtx;

        // 이름은 대화에 싣기 전에 풀었다(resolveToolCallNames) — 승인을 판정한 이름과 서버로만 부른다
        const result = await mcpClient.executeTool(toolName, toolArgs, userCtx, resolvedCallOptions(signal, to));

        if (Array.isArray(result.content)) {
            side.resources = result.content
                .filter((c): c is { type: 'resource'; resource: { uri: string; mimeType?: string; text?: string } } =>
                    c.type === 'resource' && !!c.resource && typeof c.resource.uri === 'string')
                .map(c => ({ uri: c.resource.uri, mimeType: c.resource.mimeType, text: c.resource.text }));
            // 웹검색류 도구의 구조화 출처(F19.4)도 같은 통로로 — 모델에게는 text 만 간다
            if (Array.isArray(result.sources) && result.sources.length > 0) side.sources = result.sources;
        }

        if (result.answer) side.answer = result.answer;
        if (result.isError) {
            // 정책이나 서킷이 막아 실행하지 않은 호출 — 거절한 자리가 실은 표지를 도구 카드 요약으로 넘긴다(모델에게 가는 글은 그대로).
            // 종류와 서킷의 남은 차단 시간만 옮긴다(copyToolPolicyDenial).
            if (result.denial) side.denial = copyToolPolicyDenial(result.denial);
            const message = toolContentToText(result.content);
            if (!signal?.aborted) recordChatToolEvidence({ userId: toolUserId(deps), agentId, toolName, message, denial: result.denial });
            return `Error: ${message}`;
        }
        // 실패한 호출의 스킬은 쓰이지 않았으니 성공했을 때만 알린다
        const activated = (result.activatedSkills ?? []).filter((n) => typeof n === 'string' && n.trim());
        if (activated.length > 0) side.activatedSkills = activated;
        const cap = toolResultMaxChars(toolName);
        if (typeof result.content === 'string') {
            // 문자열 분기는 캡 미적용 — 분모 확보를 위해 동일하게 계측한다 (G3).
            const contentStr: string = result.content;
            recordToolResultTruncation({
                path: 'chat', toolName, rawChars: contentStr.length, capChars: cap,
            });
            return contentStr;
        }
        // 통합(add-on)이 지정한 블록은 길이 상한(slice)·JSON.stringify 이스케이프에 소실되지 않도록
        // 원본 텍스트에서 뽑아 반환 문자열 앞에 붙인다 — 호출부가 이 블록을 결정적으로 첨부한다.
        let preservedPrefix = '';
        if (Array.isArray(result.content)) {
            const rawText = result.content
                .filter((c): c is { type: 'text'; text: string } =>
                    (c as { type?: unknown }).type === 'text' && typeof (c as { text?: unknown }).text === 'string')
                .map((c) => c.text)
                .join('\n');
            for (const integration of getActiveChatTurnIntegrations()) {
                preservedPrefix += integration.preserveFromRawResult?.(rawText) ?? '';
            }
        }
        // text 항목은 그대로 잇고 비텍스트(image·resource 등)만 JSON 으로 싣는다 — 에이전트 작업 경로
        // (task-sandbox resultToString)와 같은 방식. content 배열을 통째로 JSON.stringify 하면 줄바꿈·따옴표가
        // 이스케이프돼 길이가 늘고(open-design list_projects 7,765자 → 8,676자) 8000자 캡에 마지막 항목이
        // 잘렸다(2026-09-15). 모델도 이스케이프 없는 원문을 읽는다 — 규칙은 tool-contract/tool-content-text.
        const serialized = toolContentToText(result.content);
        // G3 셰도우 계측 — 8000자 절단 발생률/폭 실측 (chunk-요약 도입 판단 게이트)
        recordToolResultTruncation({
            path: 'chat', toolName, rawChars: serialized.length, capChars: cap,
        });
        return preservedPrefix + serialized.slice(0, cap);
    } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        logger.warn(`외부 LLM 도구 실행 실패 (${toolName}): ${msg}`);
        if (!signal?.aborted) recordChatToolEvidence({ userId: toolUserId(deps), agentId, toolName, message: msg });
        return `Error: ${msg}`;
    }
}

/**
 * 외부 provider 사용량 fire-and-forget 기록 — 요청 1건에 원장 이벤트 1건 + 사용량 표 1행(recordByokCallUsage, 금액은 원장과 같다).
 * FK 가드: guest / anon-* / anonymous sentinel 은 users 테이블에 없어 FK 위반 — 비인증 사용자 skip.
 */
export function recordExternalUsageFireAndForget(
    deps: ExternalProviderDeps,
    input: {
        userId: string | undefined;
        resolved: ResolvedProvider;
        inputTokens: number;
        outputTokens: number;
        durationMs: number;
        finishReason?: string;
        errorCode?: string | null;
        directCostUsdMicros?: number;
    },
): void {
    if (!isPersistableUserId(input.userId) || !deps.providerRouter) return;
    const repo = deps.providerRouter.getExternalKeysRepo();
    if (!repo) return;
    const userId = input.userId;

    // 비용 원장(F25)이 단일 진실 — 사용량 표(대시보드 호환)는 원장이 매긴 금액을 그대로 적는다
    recordByokCallUsage(repo, {
        userId,
        providerId: input.resolved.providerId,
        modelId: input.resolved.modelId,
        inputTokens: input.inputTokens,
        outputTokens: input.outputTokens,
        directCostUsdMicros: input.directCostUsdMicros,
        durationMs: input.durationMs,
        finishReason: input.finishReason,
        errorCode: input.errorCode ?? undefined,
        feature: 'chat',
    }).then(() => {
        return repo.touchLastUsed(userId, input.resolved.providerId);
    }).catch((err) => {
        logger.warn(`외부 사용량 기록 실패: ${err instanceof Error ? err.message : err}`);
    });
}
