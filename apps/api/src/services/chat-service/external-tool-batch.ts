/**
 * External Provider 도구 호출 배치 실행.
 *
 * 한 턴의 tool_calls 를 실행해 tool 메시지로 messages 에 싣는다 — 읽기 전용 도구 병렬
 * 선실행, 위임(chat_delegate/spawn_agents)·오케스트레이션 분기와 호출 캡, 그리고 최종
 * 응답에 결정적으로 첨부할 블록(통합 블록·토론 출처·OD 산출물) 수집까지.
 *
 * external-provider 본체(600줄 CI 가드)에서 분리. 배치가 누적하는 값은 호출부 클로저
 * 대신 ToolBatchState 한 객체로 주고받는다.
 *
 * @module services/chat-service/external-tool-batch
 */
import { CHAT_SUBAGENT, AGENT_SPAWN, ORCHESTRATION_DISPATCH, OD_ARTIFACT_ECHO } from '../../config/runtime-limits';
import { extractIntegrationBlocks, type IntegrationBlocks } from './turn-integrations';
import { ASK_USER_NOT_A_QUESTION, ASK_USER_TOOL_NAME } from './ask-user';
import { CHAT_DELEGATE_TOOL_NAME, runChatDelegate } from './chat-delegate';
import { SPAWN_AGENTS_TOOL_NAME, runChatSpawnAgents } from '../agent-spawn/spawn-agents';
import { isOrchestrationTool, runOrchestrationTool } from './orchestration-dispatch';
import { abortedToolResult, executeExternalTool } from './external-tool-exec';
import { recordDelegatedTask } from './delegated-task-record';
import { captureOdArtifactHtml, normalizeOdToolCall, type OdArtifactCapture } from './external-deterministic-append';
import { prefetchReadOnlyCalls } from '../tool-parallel';
import type { ChatMessage, ToolDefinition } from '../../llm';
import type { ChatMessageRequest } from '../chat-service-types';
import type { ChatStreamResult } from '../../providers/i-provider';
import type { ExternalProviderDeps, StreamFromExternalContext } from './external-provider-types';
import type { SearchSourceRef } from '../../tools/web-search/types';
import { withLanguageNote } from './tool-result-language';
import { CHAT_TOOL_APPROVAL } from '../../config/chat-approval';
import { INSTALL_TOOL_NAME } from '../../config/install';
import { addressPlace } from '../../install/address';
import { bringsExternalContent } from '../../config/tool-policy';
import type { TaskSandboxApprovalPolicy } from '../../config/task-sandbox';
import { requiresApproval, stripApprovalGatedTools } from '../task-sandbox/approval-gate';
import { floorDeniedUnderPolicy } from '../task-sandbox/approval-floor';
import { hasChatApprovalChannel, rejectWithoutApprovalChannel, requestChatApproval, resolveChatApprovalPolicy } from './chat-approval';
import { wroteAddressOf } from './install-intent';
import { exactUrlKey, isWithinMessageUrls } from '../../config/message-urls';
import { getChatApprovalDeniedResult } from '../../prompts/chat-approval';
import { createLogger } from '../../utils/logger';

const logger = createLogger('ChatToolApproval');

type ExternalToolCall = NonNullable<ChatStreamResult['toolCalls']>[number];

/** 평가 dry-run 도구 결과(F26.2) */
export const EVAL_DRY_RUN_TOOL_RESULT = '[evaluation dry-run] The tool was not executed. Answer briefly without calling more tools.';

/** 도구 루프 전체에 걸쳐 누적되는 배치 상태. */
interface ToolBatchState {
    /** 채팅 서브에이전트 호출 집계 — 메시지당 캡(CHAT_SUBAGENT.MAX_CALLS) 초과 시 위임 거부. */
    delegateCalls: number;
    /** 병렬 fan-out 호출 집계 — 메시지당 캡(AGENT_SPAWN.MAX_CALLS_PER_MESSAGE) 초과 시 거부. */
    spawnCalls: number;
    /** 오케스트레이션 배정 호출 집계 — 메시지당 캡(ORCHESTRATION_DISPATCH.MAX_CALLS_PER_MESSAGE). */
    orchestrationCalls: number;
    /**
     * 오케스트레이터 산출물(이미지·영상·음성)의 미디어 마크다운 — external-provider 가 채운다.
     * 모델이 최종 응답에서 링크를 빠뜨려도 루프 종료 후 결정적으로 첨부한다.
     */
    generatedMediaMarkdowns: string[];
    /**
     * 통합(add-on)별 결정적 첨부 블록 — 도구 결과에서 떼어 최종 응답에 정확히 1회 붙인다(모델 복사에 의존하지 않음).
     * 예: 지도 통합의 지도 블록. 모델에게는 블록을 뺀 텍스트만 간다(turn-integrations.extractIntegrationBlocks).
     */
    integrationBlocks: IntegrationBlocks;
    /**
     * 오픈디자인 산출물(HTML) — create_artifact/write_file 인자에서 캡처, 마지막 저장본 유지.
     * 모델이 최종 응답에 <artifact> 를 생략하면 결정적 첨부한다(위 블록들과 동일 패턴).
     */
    odArtifact: OdArtifactCapture | null;
    /**
     * 도구(web_search)가 낸 구조화 출처 — 호출 1회당 목록 1개, 결과가 나온 순서.
     * 답변 끝 출처 목록의 번호표에 사전 주입 출처와 함께 들어간다(external-deterministic-append).
     */
    toolSources: SearchSourceRef[][];
    /** 도구가 사용자에게 그대로 보이라고 낸 답변 조각 — 최종 답변에 빠져 있으면 끝에 붙인다 */
    answers: string[];
    /**
     * 외부 내용(검색·MCP·브라우저 결과)이 대화에 들어왔는가(W3 S3) — 켜지면 승인 정책이 읽기·제어 아닌 호출도 묻는다
     * (CHAT_TOOL_APPROVAL.TAINT_ENABLED). 한 번 켜지면 요청 끝까지 유지.
     */
    tainted: boolean;
    /** 사용자가 이 메시지에 쓴 글 — 스킬 명령이 펼친 글이 아니라 원문. */
    said: string;
    /** 이 요청에서 설치하려고 이미 읽은 곳. */
    installPlaces: Set<string>;
    /**
     * 이 답변에서 **오염 전에 고른 검색어** 의 결과로 검색 provider 가 돌려준 주소(`exactUrlKey`) — 사전 주입 검색·오케스트레이터 `web.search`(external-provider 가 채운다)와
     * 오염 전에 부른 검색 도구(CHAT_TOOL_APPROVAL.SEARCH_RESULT_TOOLS). 읽은 페이지가 등록한 출처(`readPage`)는 넣지 않는다(noteSearchResultUrls).
     * 오염 문맥이어도 이 주소를 그대로 읽는 페이지 읽기는 taint 로 묻지 않는다(readsSearchResultUrl).
     */
    searchResultUrls: Set<string>;
    /** 승인 대기로 흐른 시간 누적(ms, W3 S3) — 사람이 결정하는 시간이라 도구 루프 wall-clock 예산·도구 시간(toolMs)에서 뺀다. */
    approvalWaitMs: number;
    /**
     * 승인 요청이 무응답(timeout)으로 끝났는가(W3 S3) — 켜지면 같은 요청의 다음 승인 대상 호출은 기다리지 않고 시간 초과 문구로 거절한다
     * (사용자가 자리를 비웠다 — 턴마다 TIMEOUT_MS 씩 쌓이지 않게). 도구 목록은 줄이지 않는다.
     */
    approvalUnanswered: boolean;
}

/** 빈 배치 상태 — 요청 1건마다 새로 만든다. */
export function createToolBatchState(said = ''): ToolBatchState {
    return {
        delegateCalls: 0,
        spawnCalls: 0,
        orchestrationCalls: 0,
        generatedMediaMarkdowns: [],
        integrationBlocks: {},
        odArtifact: null,
        toolSources: [],
        answers: [],
        tainted: false,
        said,
        installPlaces: new Set(),
        searchResultUrls: new Set(),
        approvalWaitMs: 0,
        approvalUnanswered: false,
    };
}

/** PURE: 설치 준비 호출이 읽을 곳 */
const installPlaceOf = (tc: ExternalToolCall): string => addressPlace(String((tc.args as { address?: unknown } | undefined)?.address ?? ''));

/** PURE: 외부 내용을 보고 새로 고른 곳인가 — 사용자가 이 메시지에 적은 곳과 이 요청에서 이미 읽은 곳은 아니다 */
function isNewInstallPlace(place: string, { said, installPlaces }: ToolBatchState): boolean {
    return !installPlaces.has(place) && !wroteAddressOf(said, place);
}

/**
 * PURE: 사용자가 이 메시지에 적은 주소(그 아래 페이지)를 읽는 페이지 읽기 호출인가 — 외부 내용을 보고 새로 고른 곳이 아니라
 * 오염 문맥이어도 taint 로 묻지 않는다(CHAT_TOOL_APPROVAL.USER_URL_READ_TOOLS, 설치의 isNewInstallPlace 와 같은 생각).
 */
function readsUserGivenUrl(tc: ExternalToolCall, said: string): boolean {
    if (!CHAT_TOOL_APPROVAL.USER_URL_READ_TOOLS.has(tc.name)) return false;
    const url = (tc.args as { url?: unknown } | undefined)?.url;
    return typeof url === 'string' && isWithinMessageUrls(said, url);
}

/**
 * 검색 provider 가 돌려준 결과 주소를 이 답변의 근거 주소로 남긴다 — 호출부는 **오염 전에 고른 검색어** 의 결과만 넘긴다(검색 도구는 아래 runToolCallBatch,
 * 사전 주입 검색·오케스트레이터 검색은 external-provider). 읽은 페이지가 등록한 출처(`readPage` — 리디렉션 끝 주소)는 provider 가 준 결과가 아니라 넣지 않는다.
 */
export function noteSearchResultUrls(state: Pick<ToolBatchState, 'searchResultUrls'>, sources: Iterable<{ url: string; readPage?: boolean }>): void {
    for (const s of sources) {
        const key = s.readPage === true ? null : exactUrlKey(s.url);
        if (key !== null) state.searchResultUrls.add(key);
    }
}

/**
 * PURE: 이 답변에서 오염 전에 고른 검색어의 결과 주소와 **정확히 같은 주소** 를 읽는 페이지 읽기 호출인가 — 주소를 provider 가 정했으니 외부 내용이
 * 새 데이터를 실어 보낼 수 없어 오염 문맥이어도 taint 로 묻지 않는다(CHAT_TOOL_APPROVAL.SEARCH_RESULT_READ_TOOLS). 쿼리·경로가 다르면 다른 주소다.
 */
function readsSearchResultUrl(tc: ExternalToolCall, { searchResultUrls }: ToolBatchState): boolean {
    if (!CHAT_TOOL_APPROVAL.SEARCH_RESULT_READ_TOOLS.has(tc.name)) return false;
    const url = (tc.args as { url?: unknown } | undefined)?.url;
    const key = typeof url === 'string' ? exactUrlKey(url) : null;
    return key !== null && searchResultUrls.has(key);
}

/** 승인 알림 콜백(WS 전송) 실패가 대기·실행을 깨지 않게 — onPending 은 레지스트리 Promise 안에서 돈다. */
function notifySafely(what: string, fn: () => void): void {
    try { fn(); } catch (e) {
        logger.warn(`채팅 승인 ${what} 알림 실패(무시): ${e instanceof Error ? e.message : String(e)}`);
    }
}

/**
 * 채팅 도구 승인(W3 S3) — 정책이 요구하는 호출이면 사람의 결정을 기다린다. 실행해도 되면 null, 아니면 모델에게 줄 거절 결과.
 * 대기 키는 대화 id(없으면 — REST 경로 — 사용자 id). 정책 none 에서 늘 거절되는 바닥(외부 MCP·자격증명/지시 파일 쓰기)은
 * 승인 채널·앞선 무응답과 무관하게 레지스트리가 대기 없이 policy_floor 로 거절하고 감사한다(바닥은 정책으로 내려가지 않는다 — #1469,
 * 설계 2026-10-22 §2.3). 묻는 바닥(memory_save·사이트 쓰기)은 none 에서도 종전 승인 경로를 탄다.
 * 대기 없이 끝난 거절(승인 채널 없음·앞선 무응답·policy_floor)은 알릴 대기 카드가 없어 decided 를 보내지 않는다.
 */
async function gateChatToolCall(p: {
    deps: ExternalProviderDeps;
    req: ChatMessageRequest;
    tc: ExternalToolCall;
    policy: TaskSandboxApprovalPolicy;
    taintedContext: boolean;
    /** 승인 채널이 있는가(hasChatApprovalChannel) — 없으면 기다리지 않고 바로 거절한다. */
    hasChannel: boolean;
    userId: string;
    langCode: string | undefined;
    state: ToolBatchState;
}): Promise<string | null> {
    const { deps, req, tc, policy, userId } = p;
    const args = tc.args as Record<string, unknown>;
    if (!requiresApproval(policy, tc.name, args, { taintedContext: p.taintedContext })) return null;
    const chatId = req.sessionId || userId;
    const floorDenied = floorDeniedUnderPolicy(policy, tc.name, args) !== null;
    if (!floorDenied && !p.hasChannel) {
        const r = rejectWithoutApprovalChannel({ chatId, userId, toolName: tc.name, args });
        return getChatApprovalDeniedResult(tc.name, r.reason, p.langCode);
    }
    if (!floorDenied && p.state.approvalUnanswered) {
        logger.info(`[chat:${chatId}] 앞선 승인이 무응답으로 끝나 대기 없이 거절: ${tc.name}`);
        return getChatApprovalDeniedResult(tc.name, 'timeout', p.langCode);
    }
    const shown: { approvalId?: string } = {};
    const r = await requestChatApproval({
        chatId,
        userId,
        toolName: tc.name,
        args,
        policy,
        ...(req.abortSignal ? { signal: req.abortSignal } : {}),
        onPending: (pa) => {
            shown.approvalId = pa.approvalId;
            notifySafely('대기', () => deps.chatApprovalPendingCallback?.({
                approvalId: pa.approvalId, toolName: pa.toolName, args: pa.args, riskClass: pa.riskClass,
                expiresAt: pa.createdAt + CHAT_TOOL_APPROVAL.TIMEOUT_MS,
            }));
        },
    });
    p.state.approvalWaitMs += r.waitedMs;
    if (r.reason === 'timeout') p.state.approvalUnanswered = true;
    const approvalId = shown.approvalId;
    if (approvalId) {
        notifySafely('결정', () => deps.chatApprovalDecidedCallback?.({ approvalId, decision: r.decision, ...(r.reason ? { reason: r.reason } : {}) }));
    }
    return r.decision === 'approved' ? null : getChatApprovalDeniedResult(tc.name, r.reason, p.langCode);
}

/**
 * 한 턴의 tool_calls 를 실행해 tool 메시지로 messages 에 push 한다.
 * messages·state 를 직접 변형한다(호출부와 공유). 호출 순서대로 모델에게 준 결과를 돌려준다.
 */
export async function runToolCallBatch(params: {
    deps: ExternalProviderDeps;
    req: ChatMessageRequest;
    ctx: StreamFromExternalContext;
    /** 이번 요청의 노출 도구 — 위임 서브에이전트에 그대로 물려준다. */
    tools: ToolDefinition[];
    messages: ChatMessage[];
    toolCalls: ExternalToolCall[];
    state: ToolBatchState;
}): Promise<string[]> {
    const { deps, req, ctx, tools, messages, toolCalls, state } = params;
    const results: string[] = [];

    // 평가 dry-run(F26.2) — 호출은 관찰만 하고 실행하지 않는다. 결과 문구는 모델이 재호출 없이 마무리하도록 유도.
    if (req.evalToolObserver?.dryRun) {
        for (const tc of toolCalls) {
            messages.push({ role: 'tool', content: EVAL_DRY_RUN_TOOL_RESULT, tool_name: tc.name, tool_call_id: tc.id });
        }
        return results;
    }

    // 채팅 도구 승인(W3 S3) — 정책(채팅 기본 ∨ 조직 하한)은 배치당 1회 정한다. none 에서도 게이트는 돈다 — 해 없는 호출은
    // requiresApproval 이 false 라 즉시 실행되고, 바닥 호출은 작업 경로와 같은 규칙으로 거절·승인된다(#1469).
    const userCtx = deps.currentUserContext ?? { userId: 'guest', role: 'guest' };
    const userId = String(userCtx.userId);
    const policy = await resolveChatApprovalPolicy({ userId, role: userCtx.role });
    const hasChannel = hasChatApprovalChannel({
        hasPendingCallback: !!deps.chatApprovalPendingCallback, userId, role: userCtx.role, approvalCards: req.approvalCards,
    });
    // 오염 문맥 — 읽기성 조회 예외(TAINT_EXEMPT_TOOLS)는 taint 로 묻지 않는다(자기 등급이 승인 대상이면 그대로 묻는다).
    // 설치 준비는 주소를 인자로 받아 예외에 넣지 않는다 — 대신 외부 내용을 본 뒤에 고른 새로운 곳일 때만 묻는다. 한 번에 고른 여럿은 서로의
    // 결과를 보고 정해진 것이 아니라 배치가 시작할 때의 문맥으로 본다. 어느 쪽이든 이 도구는 확인할 계획만 만든다(설치는 사람이 확인 화면에서
    // 누를 때 된다 — tools/install-tool).
    // 페이지 읽기도 같은 생각이다 — 사용자가 이 메시지에 적은 주소(그 아래 페이지)를 읽는 것은 외부 내용을 보고 고른 곳이 아니다(readsUserGivenUrl).
    // 오염 전에 고른 검색어의 결과 주소를 그대로 읽는 것도 묻지 않는다 — 주소를 provider 가 정했다(readsSearchResultUrl).
    const taintedAtStart = state.tainted;
    const inTaintedContext = (tc: ExternalToolCall) => (tc.name === INSTALL_TOOL_NAME
        ? taintedAtStart && isNewInstallPlace(installPlaceOf(tc), state)
        : state.tainted && !readsUserGivenUrl(tc, state.said) && !readsSearchResultUrl(tc, state));
    const taintedFor = (tc: ExternalToolCall) => CHAT_TOOL_APPROVAL.TAINT_ENABLED && inTaintedContext(tc) && !CHAT_TOOL_APPROVAL.TAINT_EXEMPT_TOOLS.has(tc.name);
    // 서브에이전트에는 승인 창이 없어(skipApprovalGate — 대기만 생략) 승인이 필요한 도구는 주지 않고, 실제 인자로 승인이 필요해지는
    // 호출은 서브가 같은 정책(parentPolicy)으로 거절한다 — 부모가 승인 뒤 직접 부른다(#1469).
    // 설치 도구도 주지 않는다 — 확인 화면은 이 답변에만 붙는다.
    const subagentTools = stripApprovalGatedTools(tools, policy).filter((t) => t.function.name !== INSTALL_TOOL_NAME);
    // 위임 경계의 오염 문맥 — 서브는 지금의 taint 를 물려받고, 외부 결과를 받으면 부모에 알려 다음 부모 호출도 오염 문맥으로 판정한다
    // (spawn_agents 는 제어 등급이라 이름만으로는 외부 결과를 알 수 없다). 판정 규칙은 같은 TAINT_ENABLED·예외 도구·requiresApproval.
    const subagentTaint = () => ({ inherited: state.tainted, onExternalOutput: () => { state.tainted = true; } });
    // 도구 실행 — 출처는 호출마다 따로 받아 턴 출처(state.toolSources)에 쌓는다. 검색 도구의 결과 주소는 검색어를 오염 전에 골랐을 때만
    // 근거 주소로 남긴다: 한 번에 부른 호출들은 배치가 시작할 때의 문맥을 보고 정해졌다(taintedAtStart). 오염 뒤의 검색어는 외부 내용이 고르게 할 수 있다.
    const runTool = async (tc: ExternalToolCall): Promise<string> => {
        const sources: SearchSourceRef[][] = [];
        const text = await executeExternalTool(deps, tc.name, tc.args as Record<string, unknown>, sources, req.abortSignal, state.answers);
        state.toolSources.push(...sources);
        if (!taintedAtStart && CHAT_TOOL_APPROVAL.SEARCH_RESULT_TOOLS.has(tc.name)) noteSearchResultUrls(state, sources.flat());
        return text;
    };

    // 읽기 전용 도구(web_search·extract_webpage …) 2건 이상이면 동시에 선실행 — 결과는 아래
    // 순차 루프가 원래 호출 순서대로 배치한다. 승인이 필요한 호출은 선실행하지 않는다(루프에서 묻는다).
    const parallelReadOnlyResults = await prefetchReadOnlyCalls(
        toolCalls,
        (tc) => !requiresApproval(policy, tc.name, tc.args as Record<string, unknown>, { taintedContext: taintedFor(tc) }),
        runTool,
        { path: 'chat', ...(req.abortSignal ? { signal: req.abortSignal } : {}) },
    );
    // 요청 중단(#1474) — 앞선 호출·승인 대기 중에 끊겼으면 이 호출은 어느 분기(외부 도구·위임·병렬 위임·오케스트레이션)도
    // 시작하지 않는다. tool 결과는 남겨 대화 구조(호출마다 결과 1개)를 지킨다.
    const skipIfAborted = (tc: ExternalToolCall): boolean => {
        if (!req.abortSignal?.aborted) return false;
        messages.push({ role: 'tool', content: abortedToolResult(tc.name), tool_name: tc.name, tool_call_id: tc.id });
        return true;
    };
    for (const tc of toolCalls) {
        let toolResult: string;
        if (skipIfAborted(tc)) continue;
        // 질문이면 앞에서 턴이 끝났다 — 여기까지 온 ask_user 는 실행할 것이 없다.
        // 선실행된 호출은 이미 실행됐다(배치 시작 시점의 문맥에서 승인 불요로 판정) — 다시 묻지 않는다.
        const denied = tc.name === ASK_USER_TOOL_NAME ? ASK_USER_NOT_A_QUESTION
            : parallelReadOnlyResults.has(tc.id) ? null
            : await gateChatToolCall({
                deps, req, tc, policy, taintedContext: taintedFor(tc), hasChannel, userId,
                langCode: ctx.resolvedLanguage || req.userLanguagePreference, state,
            });
        if (denied === null && skipIfAborted(tc)) continue; // 승인 대기 중 중단 — 승인이 났어도 실행하지 않는다(거절이면 그 문구를 그대로 쓴다)
        if (denied !== null) {
            toolResult = denied;
        } else if (tc.name === CHAT_DELEGATE_TOOL_NAME) {
            // 서브에이전트 위임 — 부모 채팅 활성 도구 서브셋으로 depth=1 tool-loop.
            deps.mcpToolStartCallback?.({ toolName: tc.name });
            state.delegateCalls++;
            toolResult = state.delegateCalls > CHAT_SUBAGENT.MAX_CALLS
                ? `Error: 이 메시지의 전문가 위임 한도(${CHAT_SUBAGENT.MAX_CALLS}회)에 도달했습니다. 지금까지의 정보로 직접 답변하세요.`
                : await runChatDelegate({
                    args: tc.args as Record<string, unknown>,
                    chatTools: subagentTools,
                    parentPolicy: policy,
                    chatTaint: subagentTaint(),
                    userCtx: deps.currentUserContext ?? { userId: 'guest', role: 'guest' },
                    ...(req.abortSignal ? { signal: req.abortSignal } : {}),
                });
        } else if (tc.name === SPAWN_AGENTS_TOOL_NAME) {
            // 병렬 서브에이전트 fan-out — 부모 채팅 활성 도구 서브셋으로 depth=1 × N.
            deps.mcpToolStartCallback?.({ toolName: tc.name });
            state.spawnCalls++;
            toolResult = state.spawnCalls > AGENT_SPAWN.MAX_CALLS_PER_MESSAGE
                ? `Error: 이 메시지의 병렬 위임 한도(${AGENT_SPAWN.MAX_CALLS_PER_MESSAGE}회)에 도달했습니다. 지금까지의 결과로 직접 답변하세요.`
                : await runChatSpawnAgents({
                    args: tc.args as Record<string, unknown>,
                    chatTools: subagentTools,
                    parentPolicy: policy,
                    chatTaint: subagentTaint(),
                    userCtx: deps.currentUserContext ?? { userId: 'guest', role: 'guest' },
                    ...(req.abortSignal ? { signal: req.abortSignal } : {}),
                });
            // 셰도우 계측(110) — 이 턴에서 처음 호출된 오케스트레이션류 도구로 기록.
            if (ctx.orchestrationTelemetry && !ctx.orchestrationTelemetry.called) {
                ctx.orchestrationTelemetry.called = tc.name;
                ctx.orchestrationTelemetry.success = !toolResult.startsWith('Error');
            }
        } else if (isOrchestrationTool(tc.name)) {
            // 오케스트레이션 자동 배정 — 토론 인라인 실행 / 백그라운드 작업 위임.
            deps.mcpToolStartCallback?.({ toolName: tc.name });
            state.orchestrationCalls++;
            toolResult = state.orchestrationCalls > ORCHESTRATION_DISPATCH.MAX_CALLS_PER_MESSAGE
                ? `Error: 이 메시지의 오케스트레이션 호출 한도(${ORCHESTRATION_DISPATCH.MAX_CALLS_PER_MESSAGE}회)에 도달했습니다. 지금까지의 결과로 직접 답변하세요.`
                : await runOrchestrationTool({
                    name: tc.name,
                    args: tc.args as Record<string, unknown>,
                    userCtx: deps.currentUserContext ?? { userId: 'guest', role: 'guest' },
                    ...(req.userLanguagePreference ? { userLanguage: req.userLanguagePreference } : {}),
                    ...(req.abortSignal ? { signal: req.abortSignal } : {}),
                    attachments: req.attachments,
                });
            // 위임한 백그라운드 작업을 ctx 에 남긴다 — REST 응답의 agent_tasks 로 나가 클라이언트가 지켜본다.
            recordDelegatedTask(ctx, tc.name, tc.args as Record<string, unknown>, toolResult);
            // Stage 2 셰도우 계측 — 첫 호출의 도구명·성공 여부 기록.
            if (ctx.orchestrationTelemetry && !ctx.orchestrationTelemetry.called) {
                ctx.orchestrationTelemetry.called = tc.name;
                ctx.orchestrationTelemetry.success = !toolResult.startsWith('Error');
            }
        } else {
            // 병렬 선실행된 읽기 전용 결과가 있으면 재실행 없이 소비.
            toolResult = parallelReadOnlyResults.get(tc.id)
                ?? await runTool(tc);
        }
        if (denied === null && bringsExternalContent(tc.name, tc.args as Record<string, unknown>)) state.tainted = true;
        if (denied === null && tc.name === INSTALL_TOOL_NAME) state.installPlaces.add(installPlaceOf(tc));
        // 오픈디자인 HTML 산출물 캡처 — 저장 성공한 자체완결 HTML 만, 마지막 것 유지.
        // mcp_call 메타 도구 경유 간접 호출도 server::tool 로 정규화해 동일 캡처한다.
        if (OD_ARTIFACT_ECHO.ENABLED) {
            const eff = normalizeOdToolCall(tc.name, tc.args as Record<string, unknown>);
            if (OD_ARTIFACT_ECHO.TOOL_NAMES.includes(eff.name)) {
                const captured = captureOdArtifactHtml(eff.args, toolResult);
                if (captured) state.odArtifact = captured;
            }
        }
        // 통합 블록 수집 + 모델용 텍스트에서 제거 — 큰 블록 JSON 을 컨텍스트에서 보면 qwen 이 블록을 반복
        // 복사(degeneration)한다. 블록은 최종 응답에 결정적으로 정확히 1회만 첨부한다.
        const modelFacingResult = extractIntegrationBlocks(toolResult, state.integrationBlocks);
        results.push(modelFacingResult);
        // 도구 결과가 대상 언어와 다른 문자 체계(영문 문서·파일 조작 결과 등)면 말미에 언어 리마인더 —
        // 시스템 프롬프트 지시만으론 긴 영문 결과 뒤 답변이 영어로 드리프트(90일 실측 10.7%).
        const langCode = ctx.resolvedLanguage || req.userLanguagePreference;
        messages.push({
            role: 'tool',
            content: withLanguageNote(modelFacingResult, langCode),
            tool_name: tc.name,
            tool_call_id: tc.id,
        });
    }
    return results;
}
