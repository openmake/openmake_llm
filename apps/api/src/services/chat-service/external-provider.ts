/**
 * ============================================================
 * External Provider — 외부 LLM provider stream + tool calling
 * ============================================================
 *
 * ChatService 의 streamFromExternalProvider / executeExternalTool /
 * recordExternalUsageFireAndForget 3 메서드를 helper module 로 추출.
 *
 * ChatService state (lastProviderUsage / currentUserContext /
 * mcpToolResultCallback) 는 deps 객체의 callback 으로 전달 — class state
 * 의존성 0, function pure.
 *
 * @module services/chat-service/external-provider
 */
import { randomUUID } from 'crypto';
import { createLogger } from '../../utils/logger';
import { SPAWN_AGENTS_TOOL_NAME } from '../agent-spawn/spawn-agents';
import { AGENT_LOOP_LIMITS, SPAWN_INTENT_PATTERNS, EXTERNAL_LLM_INPUT_TOKEN_BUDGET, EXTERNAL_CHAT_FALLBACK } from '../../config/runtime-limits';
import { createChatToolRouter, forcedToolForAttempt, hasDeterministicAnswerOf, preSearchMet } from './external-tool-routing';
import { collectIntegrationSystemPromptParts, collectUserSystemPromptParts, detectIntegrationIntents } from './turn-integrations';
import { estimateMessageTokens, truncateMessagesPreservingSystem } from '../../llm/model-pool';
import { buildExternalToolPlan, detectOrchestrationIntents, hasOrchestrationIntent, offeredOrchestration, toolRequirementOf } from './external-tool-plan';
import { buildExternalMessages } from './external-messages';
import { withHistoryArtifacts } from './history-artifacts';
import { buildChatProvenance, CHAT_EMPTY_ANSWER_CODE, chatErrorCodeOf, classifyChatOutcome, recordChatRequestFireAndForget } from './chat-request-recorder';
import { getEmptyAnswerNotice } from '../../prompts/chat-empty-answer';
import { captureReplay } from '../../observability/replay-capture';
import { createToolBatchState, noteSearchResultUrls, resolveToolCallNames, runToolCallBatch } from './external-tool-batch';
import { carriedToolMessages, noteToolTurn } from './fallback-tool-ledger';
import { applyRepeatedBatchGuard, applyToolOveruseGuard, applyTurnLimitGuard, applyWallClockGuard, handoffCallsOf, handoffToolsOf, type BatchRepeat } from './external-loop-guards';
import { DELEGATE_AGENT_TASK_TOOL_NAME, isOrchestrationTool } from './orchestration-dispatch';
import { ASK_USER_TOOL_NAME, findAskUserCall, formatAskUserQuestion } from './ask-user';
import type { ChatMessageRequest } from '../chat-service-types';
import type { ChatMessage } from '../../llm';
import type { ResolvedProvider } from '../../providers/provider-router';

import { recordExternalUsageFireAndForget } from './external-tool-exec';

import { resolveModelCapabilities } from './model-capabilities';
import { markModelUnusableFireAndForget } from './external-model-availability';
import { appendDeterministicBlocks } from './external-deterministic-append';
import { DelegationNotMadeError } from './confirmed-delegation';
import { delegatedResult } from './delegated-turn';
import { createThinkingCap } from './thinking-cap';
import { createGenerationProgress } from './generation-progress';
import { dropUnfinishedCalls, limitEndOf, limitEnding } from './output-limit';
import { toolRouteOf } from '../../llm/external-tool-policy';
import { withoutAnsweredChoices } from './install-intent';

const logger = createLogger('ChatExternalProvider');

// 공개 타입은 external-provider-types 로 분리(600줄 CI 가드) — 기존 import 경로 호환 재노출.
export type { ExternalProviderDeps, StreamFromExternalContext } from './external-provider-types';
import type { ExternalProviderDeps, ChatTimings, StreamFromExternalContext } from './external-provider-types';
import { detectAnswerLanguageMismatch } from './tool-result-language';
import { toolErrorMessage } from '../../tool-contract/tool-error-classifier';

/** context-fit 안전망 — 예산을 넘으면 system 보존 + 최근 우선으로 절단. 첫 턴 사전 검색 판정과 실제 호출이 같은 결과를 본다 */
const fitExternal = (messages: ChatMessage[]): ChatMessage[] =>
    estimateMessageTokens(messages) > EXTERNAL_LLM_INPUT_TOKEN_BUDGET ? truncateMessagesPreservingSystem(messages, EXTERNAL_LLM_INPUT_TOKEN_BUDGET) : messages;

/**
 * 외부 LLM provider stream + multi-turn tool calling.
 */
/**
 * thinking 옵션 결정 — 토글이 켜져 있으면 사용자가 고른 추론 강도를 그대로 넘긴다.
 * 강도 미지정(구 클라이언트)은 `true` 로 기존 동작을 유지하며, 모델이 받지 않는 값은
 * config/reasoning-effort 가 정규화한다.
 */
function resolveThinking(
    req: { thinkingMode?: boolean; thinkingLevel?: 'low' | 'medium' | 'high' },
    supportsThinking: boolean,
): boolean | 'low' | 'medium' | 'high' {
    if (req.thinkingMode !== true) return false;
    // 모델이 thinking 을 지원하지 않으면 요청하지 않는다. vision·tools 와 달리 차단이 아니라
    // 조용한 degrade — 다만 이유는 로그로 남긴다.
    //
    // 왜 필요한가: enable_thinking=true 를 보내면 stream-parser 가 스트림 **시작부터** reasoning
    // 으로 간주하고 `</think>` 경계를 기다린다(chat_template 이 여는 태그를 prepend 하는 모델
    // 규약). 그 태그를 쓰지 않는 모델이면 답변 전체가 thinking 채널로 흘러들어가 접힌 영역에
    // 그려지다가 종료 시 recovery 로 승격된다 — 죽지는 않지만 스트리밍 UX 가 무너진다.
    if (!supportsThinking) return false;
    return req.thinkingLevel ?? true;
}

/**
 * 클라이언트 중단 가드 — LLM 스트림은 중단되면 끝난 것처럼 돌아오므로(잘린 본문·깨진 도구 호출),
 * 호출 직후와 턴 경계에서 확인한다. 중단이면 도구 실행·추가 턴·정상 완료(이력 저장) 없이
 * 기존 관례대로 'ABORTED' 를 던진다 — 상위(request-handler)는 저장 전에 빠져나간다.
 */
function throwIfAborted(req: ChatMessageRequest, pendingToolCalls: number): void {
    if (!req.abortSignal?.aborted) return;
    logger.warn(`요청 중단 — 도구 ${pendingToolCalls}건 미실행, 루프 종료`);
    throw new Error('ABORTED');
}

export async function runExternalStream(
    deps: ExternalProviderDeps,
    resolved: ResolvedProvider,
    req: ChatMessageRequest,
    onToken: (token: string, thinking?: string) => void,
    ctx: StreamFromExternalContext = {},
): Promise<string> {
    // TTFT 분해 계측 기준점 — 이 뒤로 프롬프트 조립·도구 계획이 진행된다.
    const enteredAtMs = Date.now();
    // 통합(add-on) 의도·프롬프트 조각 — 원 메시지 기준으로 한 번 계산해 프롬프트·관측에 함께 쓴다.
    const integrationIntents = detectIntegrationIntents(req.message ?? '');
    const integrationPromptParts = collectIntegrationSystemPromptParts(req);
    // 오케스트레이션 자동 배정 의도 — 프롬프트 가이드 주입(아래)과 도구 노출(플랜)이 공유.
    const orchestrationIntents = detectOrchestrationIntents(req.message);
    const orchestration = offeredOrchestration(orchestrationIntents, req);
    // 병렬 위임 의도 — 매칭 턴에만 spawn_agents 사용 가이드를 주입한다 (도구는 상시 노출이나
    // description 의 보수적 경고 탓에 자발 채택이 0 이던 갭 보완).
    const wantsSpawn = SPAWN_INTENT_PATTERNS.some((re) => re.test(req.message ?? ''));


    // 토큰 쿼터 정책(2026-07-26 결정): 이 경로는 LLMClient 를 우회하므로 로컬 쿼터
    // (LLM_HOURLY/WEEKLY_TOKEN_LIMIT)를 타지 않는다. **의도된 면제**다 — 그 한도는 로컬
    // vLLM 용량 보호용이고 외부 provider 는 사용자 본인 키·과금으로 서버 GPU 를 쓰지 않는다.
    // 비용 가시성은 external_provider_usage 기록(recordExternalUsageFireAndForget)이 담당.
    // role 경로도 같은 정책으로 맞춰져 있다 (LLMConfig.quotaExempt).

    // capability 는 카탈로그 우선으로 해석한다 — provider.getCapabilities() 는 외부의 경우
    // 모델 ID 휴리스틱이라 실제 비전 모델을 vision:false 로 오판한다(실측).
    const { caps, source: capsSource } = await resolveModelCapabilities(
        resolved, req.userId, deps.providerRouter?.getExternalKeysRepo(),
    );

    const hasImages = (req.images && req.images.length > 0)
        || (req.history ?? []).some((h) => h.images && h.images.length > 0);
    // 사용자가 thinking 을 켰는데 모델이 미지원이면 요청당 1회 고지(조용한 축소 방지).
    if (req.thinkingMode === true && !caps.thinking) {
        logger.warn(
            `[Thinking] '${resolved.fullId}' 는 thinking 미지원(capabilities.thinking=false, source=${capsSource}) — ` +
            '이번 요청은 추론 없이 처리합니다. 지원 모델이면 LLM_MODEL_CAPABILITIES_JSON 으로 켜세요.',
        );
    }

    // 채팅 모델이 비전을 못 보면 이미지를 제거하고 진행한다 — 첨부 이해는 멀티모달 오케스트레이터(Planner 가
    // vision.describe 작업을 계획 → 관찰 기록이 enhancedMessage 에 실림)가 맡는다. 종전 400/브리지 분기 폐기(2026-09-12).
    let effectiveReq: ChatMessageRequest = req;
    if (hasImages && !caps.vision) {
        if (capsSource === 'heuristic') {
            logger.warn(`[Vision] '${resolved.fullId}' vision 판정이 휴리스틱(부정) — 차단하지 않고 진행`);
        } else {
            logger.info(`[Vision] '${resolved.fullId}' 는 비전 미지원 — 이미지 제거(오케스트레이터 vision 작업 결과로 대체)`);
            effectiveReq = { ...req, images: undefined, history: (req.history ?? []).map((h) => (h.images ? { ...h, images: undefined } : h)) };
        }
    }
    // 이력의 `[[artifact:id]]` 표기를 같은 대화의 최신 `<artifact>` 로 펼친다 — 고칠 원본을 보고 표기를 흉내 내지 않게.
    effectiveReq = await withHistoryArtifacts(effectiveReq);

    // 도구 노출·억제·첫 턴 강제 결정은 external-tool-plan 으로 분리 (동작 동일). 사용자별 조각이 이 턴의 도구를 보므로 메시지보다 먼저 정한다.
    const { tools, forcedFirstTurnToolName, forcedWebSearch, presetToolCalls, presetOnly, delegating, presetsAfter, requirement } = buildExternalToolPlan({
        allowedTools: deps.allowedTools,
        req,
        toolCalling: caps.toolCalling,
        ...(ctx.tailWebGround !== undefined ? { tailWebGround: ctx.tailWebGround } : {}),
        orchestration,
        ...(deps.skillRequiredToolNames ? { skillRequiredToolNames: deps.skillRequiredToolNames } : {}),
        delegation: req.delegation,
    });
    if (req.delegation && !delegating) throw new DelegationNotMadeError('이 턴에 위임 도구를 쓸 수 없다');
    // 통합(add-on)의 사용자별 고정 조각(연결된 서버 목록 등) — 이 턴에 실리는 도구 이름을 넘겨, 부를 수 없는 것은 알리지 않게 한다.
    const userPromptParts = req.userId ? await collectUserSystemPromptParts({
        userId: req.userId, toolNames: tools.map((t) => t.function.name), language: ctx.resolvedLanguage, artifactGuide: !!ctx.artifactGuideBlock, turn: req,
    }) : [];

    // 메시지 배열 조립(시스템 프롬프트 + history + 현재 turn)은 external-messages 로 분리.
    let promptParts: { staticParts: string[]; dynamicParts: string[] } | undefined;
    const messages = buildExternalMessages({ req: effectiveReq, resolved, toolCalling: caps.toolCalling, ctx, integrationPromptParts, userPromptParts, orchestration, wantsSpawn, onPromptParts: (p) => { promptParts = p; } });
    // 폴백 시도면 앞 시도가 끝낸 도구 턴을 이어 붙인다 — 끝난 동작을 보고 이어서 답한다(하네스 C2, 첫 시도는 빈 배열)
    const carried = carriedToolMessages(ctx, caps.toolCalling);
    messages.push(...carried);
    // 서버 사전 검색이 같은 요청의 결과를 첫 턴에 실제로 보낼 메시지에 실었으면 검색 강제는 이미 충족됐다 — 필수 판정도 강제 몫을 뺀다
    const preSearchCovered = preSearchMet({ fullId: resolved.fullId, forcedWebSearch, evidence: req.preSearch, message: req.message, sent: fitExternal(messages) });
    const routeRequirement = preSearchCovered ? toolRequirementOf({ tools, presetOnly, presetCount: presetToolCalls.length, skillRequiredToolNames: deps.skillRequiredToolNames }) : requirement;
    // 외부 도구 판정·전환(하네스 P1, 기본 off) — 필수 여부는 도구를 빼기 전에 정했다. 내부 전환 실행은 external-fallback 이 한다.
    const toolRouter = createChatToolRouter({ resolved, userId: req.userId, requirement: routeRequirement, allowLocal: EXTERNAL_CHAT_FALLBACK.ENABLED && !!deps.providerRouter, requestId: req.clientRequestId, preSearchCovered });
    const progress = createGenerationProgress(deps.onSystemEvent);
    onToken = progress.track(toolRouter.trackTokens(onToken));
    /** 첫 턴 강제 도구 — 앞 시도가 이미 실행했거나 사전 검색이 충족했으면 다시 강제하지 않는다(enforce, 같은 검색 중복 방지) */
    const forcedName = forcedToolForAttempt(forcedFirstTurnToolName, carried, preSearchCovered);
    ctx.toolRoute = toolRouter.summary;
    // Stage 2 셰도우 계측 — 의도 매칭 턴만 텔레메트리를 초기화(호출 시 아래 루프가 갱신).
    // 병렬 위임(spawn) 의도 턴도 적재 — 노출→채택률을 재야 설명문·가이드 조정의 효과를 안다(110).
    if (hasOrchestrationIntent(orchestrationIntents) || wantsSpawn) {
        ctx.orchestrationTelemetry = {
            addonToolIntent: orchestration.contributedTools.length > 0,
            taskDelegateIntent: orchestrationIntents.taskDelegate,
            spawnIntent: wantsSpawn,
            exposed: tools
                .filter((t) => isOrchestrationTool(t.function.name) || t.function.name === SPAWN_AGENTS_TOOL_NAME)
                .map((t) => t.function.name),
        };
    }

    // 요청 지문(F24.2) — 조립된 프롬프트·도구 집합의 sha256. 기록은 종료 시 chat_requests 1행(fire-and-forget)
    const provenance = buildChatProvenance({ req, ctx, promptParts, tools, flags: { integrations: Object.keys(integrationIntents).filter((id) => integrationIntents[id]), orchestration: hasOrchestrationIntent(orchestration), spawn: wantsSpawn } });
    const startedAt = Date.now();
    // TTFT 분해 계측 — 구간 계산은 호출부(ws-chat-handler)가 상위 시작 시각과 함께 수행.
    const timings: ChatTimings = {
        enteredAt: ctx.timings?.enteredAt ?? enteredAtMs, firstLlmCallAt: 0, firstChunkAt: 0, toolMs: 0, turns: 0,
    };
    ctx.timings = timings;
    let errorCode: string | null = null;
    /** 본문 없이 끝나 안내문으로 답했는가(하네스 C3) — 요청 기록을 정상 완료와 구분한다 */
    let emptyAnswer: { reasoningOnly: boolean } | null = null;
    /** 마지막 턴이 길이로 끝났으면 그 까닭 */
    let result: import('../../providers/i-provider').ChatStreamResult | undefined;
    let inputTokensTotal = 0;
    let outputTokensTotal = 0;
    let directCostUsdMicrosTotal: number | undefined;
    const MAX_TOOL_TURNS = AGENT_LOOP_LIMITS.MAX_TURNS;

    const repeat: BatchRepeat = { sig: null, count: 0 };
    let suppressTools = false;
    /** 시간·횟수로 도구를 껐다 — 위임 도구가 있던 턴이면 그것만은 남긴다(external-loop-guards) */
    let handoffLeft = false;
    let thinkingOff = false; // 추론만 이어져 끊었거나(thinking-cap) 맡기고 끝낼 턴이다 — 남은 호출은 추론을 끈다
    const thinkingNow = (): boolean | 'low' | 'medium' | 'high' => (thinkingOff ? false : resolveThinking(req, caps.thinking));
    /** 도구명별 누적 호출 수 — 인자를 바꿔가며 같은 도구를 반복하는 경우를 잡는다. */
    const toolUseCounts = new Map<string, number>();
    /** 도구별 과다 사용 경고를 이미 넣었는지 (중복 주입 방지). */
    const warnedTools = new Set<string>();
    // 도구 배치가 누적하는 값(호출 집계·결정적 첨부 블록)은
    // external-tool-batch 가 소유한다 — 각 필드의 의미는 그 모듈의 ToolBatchState 참고.
    const said = req.originalMessage ?? req.message;
    const state = createToolBatchState(said);
    const handoffTools = (): typeof tools => handoffToolsOf(tools, { toolUseCounts, orchestrationCalls: state.orchestrationCalls });
    // 오케스트레이터 산출물(성공분만) — 모델이 최종 응답에서 빠뜨려도 결정적으로 첨부한다
    if (ctx.orchestratorMedia?.length) state.generatedMediaMarkdowns.push(...ctx.orchestratorMedia);
    // 오케스트레이터 검색 출처 — 도구 출처와 같이 번호표(state.toolSources, 시도마다 새 state)에 넣고, 화면·저장(search_sources)은
    // 도구와 같은 콜백으로 턴에 한 번만 알린다(폴백 재시도가 같은 ctx 로 다시 돈다)
    for (const list of ctx.orchestratorSources ?? []) if (list.length > 0) state.toolSources.push(list);
    // 도구 루프 전에 모델이 본 검색 결과(오케스트레이터 검색·사전 주입 검색)는 검색어를 사용자 말에서 골랐다 — 그 주소 그대로 읽는 것은 오염 뒤에도 묻지 않는다
    noteSearchResultUrls(state, (ctx.orchestratorSources ?? []).flat());
    noteSearchResultUrls(state, (req.injectedSearchResultUrls ?? []).map((url) => ({ url })));
    if (ctx.orchestratorSources?.length && !ctx.orchestratorSourcesEmitted && deps.mcpToolResultCallback) {
        ctx.orchestratorSourcesEmitted = true;
        try {
            for (const sources of ctx.orchestratorSources) if (sources.length > 0) deps.mcpToolResultCallback({ toolName: 'web.search', resources: [], sources });
        } catch (e) { logger.warn(`오케스트레이터 출처 콜백 실패: ${e instanceof Error ? e.message : String(e)}`); }
    }


    // 모델을 부르지 않고 실행할 호출 — presetsEnd 면 그 결과로 답이 끝난다
    let nextPresets = presetToolCalls;
    let presetsEnd = presetOnly;
    const recordUsage = (outcome: Pick<Parameters<typeof recordExternalUsageFireAndForget>[1], 'finishReason' | 'errorCode'>): void => recordExternalUsageFireAndForget(deps, {
        userId: req.userId, resolved, inputTokens: inputTokensTotal, outputTokens: outputTokensTotal, durationMs: Date.now() - startedAt, ...outcome,
        ...(directCostUsdMicrosTotal !== undefined ? { directCostUsdMicros: directCostUsdMicrosTotal } : {}),
    });

    try {
        // 턴을 다 써도 위임 도구가 남아 있으면 그것만으로 한 번 더 돈다
        for (let turn = 0; turn < MAX_TOOL_TURNS || (turn === MAX_TOOL_TURNS && (!suppressTools || handoffLeft) && handoffTools().length > 0); turn++) {
            // 도구 실행 중 중단됐으면 다음 턴(최종 턴 전환 포함)을 돌지 않는다.
            throwIfAborted(req, 0);
            // Wall-clock 예산 가드 — 상세는 external-loop-guards.
            // 채팅 승인 대기(사람이 결정하는 시간, W3 S3)는 예산에서 뺀다 — 시작 시각을 기다린 만큼 뒤로 민다.
            const handoff = handoffTools().length > 0;
            if (!suppressTools && (applyWallClockGuard({ startedAt: startedAt + state.approvalWaitMs, messages, handoff })
                || applyTurnLimitGuard({ turn, maxTurns: MAX_TOOL_TURNS, messages, handoff }))) {
                suppressTools = handoffLeft = true;
            }
            const offered = !suppressTools ? tools : handoffLeft ? handoffTools() : [];
            if (suppressTools && offered.length > 0) thinkingOff = true; // 한도를 넘긴 뒤의 호출이 둘(맡기기, 못 맡긴 까닭)까지 는다 — 오래 생각하지 않게 한다
            const forcedGuard = turn === 0 ? toolRouter.forcedTurn(forcedName, offered, onToken) : null;
            const turnTools = toolRouter.beforeCall(offered, forcedGuard);
            const forced = turnTools.length > 0 ? forcedGuard : null; // 도구를 실제로 보낸 턴만 확인한다
            // A. context-fit 안전망: external 경로는 LLMClient.chat 의 model-pool truncate 를
            // 우회하므로, 도구 루프로 누적된 messages 가 예산을 넘으면 system 보존 + 최근 우선
            // 으로 절단한다(큰 컨텍스트가 그대로 전달돼 모델이 빈 응답을 내는 회귀의 극단 방어).
            const fittedMessages = fitExternal(messages);
            const presets = nextPresets;
            nextPresets = [];
            if (presets.length > 0) {
                result = { content: '', toolCalls: presets.map((call) => ({ id: `call_${randomUUID()}`, ...call })), usage: {}, finishReason: 'tool_calls' };
            } else {
                if (!timings.firstLlmCallAt) {
                    timings.firstLlmCallAt = Date.now();
                    // 사전 단계(에이전트 선택 뒤 ~ 첫 LLM 호출) 소요 — 외부 무응답 진단 시 사전 단계 지연을 배제하는 값
                    logger.debug(`[ExternalStream] pre ${resolved.fullId} preMs=${timings.firstLlmCallAt - timings.enteredAt}`);
                }
                timings.turns++;
                const replayTool = turn === 0 && forcedName && turnTools.length > 0 ? { type: 'function', function: { name: forcedName } } : undefined;
                captureReplay(req.sessionId, { requestId: provenance.requestId, provider: resolved, messages: fittedMessages, tools: turnTools, tool_choice: replayTool, thinking: thinkingNow() }); // 재현 번들(F24.7)
                const thinking = thinkingNow();
                const cap = createThinkingCap({ thinkingRequested: thinking !== false, model: resolved.fullId, callerSignal: req.abortSignal });
                const received = await resolved.provider.streamChat(
                    {
                        messages: fittedMessages,
                        modelId: resolved.modelId,
                        thinking,
                        ...(turnTools.length > 0 ? { tools: turnTools } : {}),
                        // 첫 턴만 도구 강제(통합 의도 또는 명시적 웹 검색) — 이후 턴은 auto(모델이 결과로 답변 작성).
                        // 외부 OpenAI 호환은 enforce + 프로필 실측 지원일 때만 실제로 싣는다(sendToolChoice, forced.wire)
                        ...(turn === 0 && forcedName && turnTools.length > 0
                            ? { tool_choice: { type: 'function' as const, function: { name: forcedName } }, ...(forced?.wire.sendToolChoice ? { sendToolChoice: true } : {}) }
                            : {}),
                        ...(cap.signal ? { abortSignal: cap.signal } : {}),
                    },
                    {
                        // 첫 청크는 content·thinking 중 먼저 오는 쪽 — 모델 큐잉+prefill 종료점.
                        onToken: (token) => {
                            if (!timings.firstChunkAt) timings.firstChunkAt = Date.now();
                            if (token) cap.onOutput();
                            if (forced) forced.emit(token); else onToken(token, undefined); // 강제 턴(enforce)은 확인 전까지 붙잡는다
                        },
                        onThinking: (thinking) => {
                            if (!timings.firstChunkAt) timings.firstChunkAt = Date.now();
                            onToken('', thinking);
                            cap.onThinking(thinking);
                        },
                        ...progress.call(cap.onOutput),
                        onUsage: (usage) => {
                            deps.onUsage?.(usage);
                            inputTokensTotal += usage.prompt_tokens ?? 0;
                            outputTokensTotal += usage.completion_tokens ?? 0;
                            if (usage.cost_usd_micros !== undefined) {
                                directCostUsdMicrosTotal = (directCostUsdMicrosTotal ?? 0) + usage.cost_usd_micros;
                            }
                        },
                    },
                ).catch((err: unknown) => { const cut = cap.cut(); if (cut) return cut; if (toolRouter.afterError(err, turnTools) !== 'rethrow') return null; throw err; });
                // 자동 도구 선택 거절(선택적 도구)이면 도구 없이, named 강제 거절이면 named 없이 같은 모델로 한 번 다시(외부 하네스 P1). 턴 한도는 쓰지 않는다(재시도는 1회뿐)
                if (!received) { turn--; continue; }
                // 추론만 이어져 끊은 호출은 본문 없이 끝난 턴이다 — 아래 빈 응답 방어가 추론도 끄고 다시 답하게 한다
                const cutTurn = cap.cut();
                if (cutTurn) thinkingOff = true;
                const streamed = dropUnfinishedCalls(cutTurn ?? received);
                result = streamed;
                toolRouter.afterResult(streamed, turnTools);
                // 강제 도구 대신 본문·다른 도구로 끝났으면 내부 전환·중단(enforce). 빈 턴은 null — 아래 빈 응답 규칙이 맡는다
                const forcedErr = forced?.settle(streamed);
                if (forcedErr) throw forcedErr;
            }
            throwIfAborted(req, result.toolCalls?.length ?? 0);

            const handedOff = suppressTools ? handoffCallsOf(result.toolCalls, turnTools) : null;
            if (handedOff) result = { ...result, toolCalls: handedOff };
            if ((suppressTools && !handedOff) || !result.toolCalls || result.toolCalls.length === 0) {
                // B. 빈 응답 방어: 도구를 아직 끄지 않았는데 모델이 도구 호출도 텍스트도 없이
                // 종료하면(큰 컨텍스트에서 관측된 회귀 — 텍스트 스트리밍 0) 도구를 끈 최종 턴으로
                // 한 번 더 유도해 답변 본문을 강제한다. (재시도는 1회 — suppressTools 진입 후 break)
                const noText = !(result.content && result.content.trim());
                const noTools = !result.toolCalls || result.toolCalls.length === 0;
                if (!suppressTools && noText && noTools) {
                    // 확정한 위임인데 모델이 작업 목표를 쓰지 못했다 — 아래 강제 도구 규칙(실패로 끝낼 수 있다) 대신 일반 경로로 답한다
                    if (delegating && turn === 0) throw new DelegationNotMadeError('모델이 작업 목표를 쓰지 못했다', thinkingOff);
                    // 필수 도구를 쓰기 전 확정된 빈 stop 은 재질문 대신 내부 전환(외부 하네스 P1 — enforce + EXTERNAL_EMPTY_FALLBACK)
                    const routeErr = toolRouter.emptyStop(result, 'first', hasDeterministicAnswerOf(state));
                    if (routeErr) throw routeErr;
                    // enforce 강제 턴은 도구 없는 재질문으로 필수 도구 미실행 성공을 만들지 않는다 — 결정적 결과만으로 끝내거나 명시적 실패
                    const forcedEmpty = forced?.afterEmpty(hasDeterministicAnswerOf(state));
                    if (forcedEmpty === 'keep') break;
                    if (forcedEmpty) throw forcedEmpty;
                    if (limitEndOf(result)) break; // 길이로 끝난 턴은 다시 묻지 않는다 — 또 그만큼 쓴다
                    toolRouter.noteEmptyRetry();
                    logger.warn('⚠️ 외부 LLM 빈 응답(텍스트·도구 모두 없음) — 도구 비활성 최종 턴으로 답변 강제');
                    suppressTools = true;
                    messages.push({
                        role: 'user',
                        content: '답변 본문이 비어 있습니다. 추가 도구 호출 없이 사용자 요청에 대한 답변(필요 시 <artifact> 산출물 포함)을 반드시 작성하세요.',
                    });
                    continue;
                }
                break;
            }

            await resolveToolCallNames(deps, result.toolCalls, req.abortSignal);
            req.evalToolObserver?.onToolCalls(result.toolCalls.map((tc) => ({ name: tc.name, args: tc.args as Record<string, unknown> })), turn);

            // 사용자 확인 질문(ask_user): 도구를 실행하지 않고 질문을 답변 본문으로 흘려보낸 뒤 턴을 끝낸다 —
            // 사용자 답은 다음 턴 history 로 이어진다. 같은 배치의 다른 도구 호출도 실행하지 않는다
            // (질문에 대한 답이 그 호출의 전제일 수 있다).
            const askUser = findAskUserCall(result.toolCalls);
            if (askUser) {
                const question = formatAskUserQuestion(askUser.args);
                logger.info(`[AskUser] 사용자 확인 질문으로 턴 종료 (turn ${turn + 1}, 동반 도구 ${result.toolCalls.length - 1}개 미실행)`);
                const separator = result.content?.trim() ? '\n\n' : '';
                // 본문 없이 도구 호출만 온 턴은 첫 청크가 여기서 나간다 — TTFT 계측(ttfc)이 -1 로 남지 않게.
                if (!timings.firstChunkAt) timings.firstChunkAt = Date.now();
                onToken(`${separator}${question}`, undefined);
                result = { ...result, content: `${result.content || ''}${separator}${question}`, toolCalls: [], finishReason: 'stop' };
                break;
            }
            // 질문이 아닌 글로 ask_user 만 부른 턴은 산출물을 쓰려던 턴이다 — 그 호출을 버리고 도구 없이 다시 쓰게 한다(도구를 켜 두면 절반이 또 부른다).
            if (result.toolCalls.every((tc) => tc.name === ASK_USER_TOOL_NAME)) {
                logger.warn(`[AskUser] 질문이 아닌 호출 — 도구 비활성 턴으로 다시 작성 (turn ${turn + 1})`);
                suppressTools = true;
                continue;
            }

            // 같은 도구 배치의 연속 반복 — 상세는 external-loop-guards
            if (applyRepeatedBatchGuard({ toolCalls: result.toolCalls, repeat, messages, handoff: handoffTools().length > 0 })) {
                suppressTools = handoffLeft = true;
                continue;
            }

            logger.info(`🛠️ 외부 LLM tool calls (turn ${turn + 1}): ${result.toolCalls.length}개`);

            const toolTurnStart = messages.length;
            messages.push({
                role: 'assistant',
                content: result.content || '',
                // 직전 추론을 다음 턴에 보존 — 로컬 wire(toOpenAIMessages)만 reasoning_content 로 싣는다.
                ...(result.thinking ? { thinking: result.thinking } : {}),
                // OpenRouter 추론 블록 — 다음 턴 요청의 이 assistant 메시지에 그대로 되돌린다(#1657).
                ...(result.reasoningDetails ? { reasoning_details: result.reasoningDetails } : {}),
                tool_calls: result.toolCalls.map((tc) => ({
                    type: 'function' as const,
                    id: tc.id,
                    // Gemini 3 thought signature 등 — 다음 턴 요청에 그대로 되돌려야 400 이 나지 않는다.
                    ...(tc.extra_content && { extra_content: tc.extra_content }),
                    function: {
                        name: tc.name,
                        arguments: tc.args as Record<string, unknown>,
                    },
                })),
            });

            // 도구 실행 시간 누적 — TTFT 분해에서 "모델이 느린가 / 도구가 느린가"를 가른다.
            const toolBatchStartedAt = Date.now();
            const approvalWaitBefore = state.approvalWaitMs;
            const answersBefore = state.answers.length;
            // 도구 호출 배치 실행(이미지 병렬 선실행 · 위임/오케스트레이션 분기와 호출 캡 ·
            // 결정적 첨부 블록 수집)은 external-tool-batch 로 분리.
            const toolResults = await runToolCallBatch({
                deps, req, ctx, tools, messages, toolCalls: result.toolCalls, state,
            });
            noteToolTurn(ctx, messages.slice(toolTurnStart)); // 폴백 시도가 이어 붙일 끝난 도구 턴(하네스 C2)
            toolRouter.noteToolTurn();

            // 승인 대기는 도구 시간이 아니다(W3 S3) — 이 배치에서 기다린 몫을 뺀다.
            timings.toolMs += Date.now() - toolBatchStartedAt - (state.approvalWaitMs - approvalWaitBefore);

            // 작업을 맡겼으면 이 턴은 끝이다 — 모델이 이어 쓰면 아직 하지 않은 일을 했다고 적는다. 답변은 서버가 정한 글이다.
            if (state.delegatedAnswer) {
                if (!timings.firstChunkAt) timings.firstChunkAt = Date.now();
                result = delegatedResult(result, state.delegatedAnswer, onToken);
                break;
            }
            // 확정한 위임이 실패했다(작업 생성 오류) — 건너뛴 검색·사전 작업까지 하고 일반 경로로 답한다(message-pipeline). 이미 글이 나갔으면 모델이 이어 간다
            if (delegating && turn === 0 && !result.content?.trim() && result.toolCalls.some((tc) => tc.name === DELEGATE_AGENT_TASK_TOOL_NAME)) {
                throwIfAborted(req, 0);
                throw new DelegationNotMadeError(toolErrorMessage(toolResults[0] ?? '').split('\n')[0]);
            }

            // 다른 말이 섞인 요청 — 나머지가 방금 읽은 것에서 고르는 말이면 마저 부르고 끝난다. 아니면 모델이 결과를 받아 이어 간다
            if (presets.length > 0 && !presetsEnd) {
                nextPresets = presetsAfter(state.answers[answersBefore]);
                presetsEnd = nextPresets.length > 0;
                if (presetsEnd) continue;
            }
            // 요청이 정해진 호출뿐이고 모두 답변을 냈으면 그것이 답이다 — 모델을 부르지 않는다. 답변 없이 실패한 것이 있으면 모델이 사용자 말로
            // 설명하고(나온 답변은 끝에 붙는다), 도구를 모르는 모델에게는 결과를 넘길 수 없어 그대로 답한다.
            const unanswered = presets.length > state.answers.length - answersBefore;
            const presetAnswer = presets.length === 0 || !presetsEnd || (unanswered && caps.toolCalling) ? ''
                : [...withoutAnsweredChoices(state.answers, said), ...(unanswered ? toolResults.filter((r) => r.startsWith('Error:')).map((r) => toolErrorMessage(r).split('\n')[0]) : [])].join('\n\n');
            if (presetAnswer) {
                throwIfAborted(req, 0);
                if (!timings.firstChunkAt) timings.firstChunkAt = Date.now();
                onToken(presetAnswer, undefined);
                result = { ...result, content: presetAnswer, toolCalls: [], finishReason: 'stop' };
                break;
            }

            // 같은 도구 반복 사용 가드 (인자 무관, WARN/BREAK) — 상세는 external-loop-guards.
            if (applyToolOveruseGuard({ toolCalls: result.toolCalls, toolUseCounts, warnedTools, messages, handoff: () => handoffTools().length > 0 })) {
                suppressTools = handoffLeft = true;
                continue;
            }
        }
        if (!result) throw new Error('streamChat 호출 결과 없음');

        // C. 턴 소진 방어: 마지막 턴까지 도구 호출로 끝나면(리서치형 요청이 전 턴을 도구에
        // 소진) 최종 답변 본문이 없어 빈/스텁 content 가 반환된다 — wall-clock·doom-loop
        // 가드와 동일하게 도구를 끈 마무리 턴을 1회 실행해 답변을 강제한다.
        throwIfAborted(req, 0);
        if (result.toolCalls && result.toolCalls.length > 0) {
            logger.warn(`⏳ 외부 LLM 턴 예산 소진(${MAX_TOOL_TURNS}턴) — 도구 비활성 최종 턴으로 답변 강제`);
            messages.push({
                role: 'user',
                content: '도구 호출 한도에 도달했습니다. 추가 도구 호출 없이 지금까지 수집한 정보로 사용자 요청에 대한 답변(필요 시 <artifact> 산출물 포함)을 반드시 완성하세요. (이 제한은 이번 응답 1회에만 적용되는 일시 조치입니다 — 당신의 웹 검색·도구 능력이 사라진 것이 아니므로, 답변에서 "검색 불가/오프라인"이라고 말하지 마세요.)',
            });
            const fittedFinal = fitExternal(messages);
            captureReplay(req.sessionId, { requestId: provenance.requestId, provider: resolved, messages: fittedFinal, thinking: thinkingNow() });
            result = await resolved.provider.streamChat(
                {
                    messages: fittedFinal,
                    modelId: resolved.modelId,
                    thinking: thinkingNow(),
                    ...(req.abortSignal ? { abortSignal: req.abortSignal } : {}),
                },
                {
                    onToken: (token) => onToken(token, undefined),
                    onThinking: (thinking) => onToken('', thinking),
                    ...progress.call(),
                    onUsage: (usage) => {
                        deps.onUsage?.(usage);
                        inputTokensTotal += usage.prompt_tokens ?? 0;
                        outputTokensTotal += usage.completion_tokens ?? 0;
                        if (usage.cost_usd_micros !== undefined) {
                            directCostUsdMicrosTotal = (directCostUsdMicrosTotal ?? 0) + usage.cost_usd_micros;
                        }
                    },
                },
            );
            throwIfAborted(req, result.toolCalls?.length ?? 0);
        }

        // 길이로 끝난 답이면 왜 끝났는지 답 끝에 알린다 — 마지막 호출로 정한다(위 C 의 강제 답도). API 응답은 글을 그대로 두고 finish_reason 으로 알린다
        const endedBy = limitEndOf(result);
        if (endedBy) req.onAnswerLimited?.(endedBy);
        if (endedBy && req.limitNotice !== false) {
            const ending = limitEnding(result.content ?? '', endedBy, ctx.resolvedLanguage || req.userLanguagePreference);
            if (ending) onToken(ending, undefined);
            result = { ...result, content: `${result.content ?? ''}${ending}` };
        }
        // D. 본문 없이 끝난 턴(하네스 C3): 위 B 의 재요청도 본문 없이(추론만 또는 아무것도 없이) 끝났으면 추론을 답변으로 올리지 않는다
        // (CLAUDE.md "추론만 나온 턴" — 종전 최후 수단은 깨진 추론이 답변으로 저장됐다). 붙일 결정적 답(미디어·통합 블록·산출물·도구 답변)도
        // 없으면 정해진 안내문을 본문으로 보내고 기록에 EMPTY_ANSWER 로 남긴다. 추론은 thinking 채널에만 남는다.
        const hasDeterministicAnswer = hasDeterministicAnswerOf(state);
        // 길이로 끝난 API 답은 비어 있어도 그대로 둔다 — finish_reason 이 알린다(채팅은 위에서 까닭이 붙었다).
        if (!endedBy && !result.content?.trim() && !result.toolCalls?.length && !hasDeterministicAnswer) {
            // 선택적 도구 턴이 기존 재질문 1회 뒤에도 확정된 빈 stop 이면 안내문 대신 내부 전환(외부 하네스 P1) — 안내문·완료 기록 전에 정한다
            const routeErr = toolRouter.emptyStop(result, 'final', false);
            if (routeErr) throw routeErr;
            logger.warn(`⚠️ 외부 LLM 본문 없이 끝남(추론 ${result.thinking?.trim() ? '있음' : '없음'}) — 추론을 올리지 않고 안내문으로 답함 (${resolved.fullId})`);
            const notice = getEmptyAnswerNotice(ctx.resolvedLanguage || req.userLanguagePreference);
            onToken(notice, undefined);
            result = { ...result, content: notice };
            emptyAnswer = { reasoningOnly: !!result.thinking?.trim() };
        }
    } catch (err) {
        // 맡기지 못해 일반 경로로 다시 가는 요청은 실패가 아니다 — 요청 기록은 다시 간 쪽이 남긴다. 모델을 불렀으면 그 사용량만 남긴다.
        // 첫 호출에서 위임 도구를 부르지 못해 외부 하네스가 막거나 모델을 바꾸려는 것도 같다(서버가 강제한 도구다. 그 호출은 글을 내보내지 않았다)
        const missed = err instanceof DelegationNotMadeError ? err
            : delegating && timings.turns <= 1 && toolRouteOf(err) ? new DelegationNotMadeError(String((err as Error).message)) : null;
        if (missed) {
            if (timings.turns > 0) recordUsage({ finishReason: result?.finishReason });
            throw missed;
        }
        errorCode = chatErrorCodeOf(err, req.abortSignal);
        // 접근 불가 판정 자동 학습 — provider 카탈로그에는 있으나 이 계정으로는 못 쓰는
        // 모델(Ollama Cloud 구독 전용 403, NVIDIA 계정별 404 등)을 목록에서 걸러내기 위해
        // 실패를 영속화한다. fire-and-forget — 기록 실패가 채팅 오류를 덮지 않는다.
        markModelUnusableFireAndForget(deps, req.userId, resolved, errorCode, err);
        // 보내기 전에 내부로 돌린 요청(외부 하네스 P1)은 외부 호출이 없었다 — 앞 턴 사용량이 없으면 외부 사용량 행을 남기지 않는다
        const noExternalCall = (err as { preSend?: boolean } | null)?.preSend === true && inputTokensTotal + outputTokensTotal === 0;
        if (!noExternalCall) recordUsage({ errorCode });
        ctx.recordFailure = () => recordChatRequestFireAndForget({ provenance, req, resolved, ctx, status: classifyChatOutcome(err, req.abortSignal), errorCode, inputTokens: inputTokensTotal, outputTokens: outputTokensTotal, costUsdMicros: directCostUsdMicrosTotal });
        throw err;
    }

    logger.info(
        `외부 provider 호출 완료: ${resolved.fullId} ` +
        `(in=${inputTokensTotal}, out=${outputTokensTotal}, tools=${tools.length}, prompt=${provenance.promptStaticHash?.slice(0, 12) ?? '-'}, toolset=${provenance.toolManifestHash.slice(0, 12)})`,
    );
    recordChatRequestFireAndForget({ provenance, req, resolved, ctx, status: emptyAnswer ? 'error' : 'ok', ...(emptyAnswer ? { errorCode: CHAT_EMPTY_ANSWER_CODE, ...emptyAnswer } : {}), inputTokens: inputTokensTotal, outputTokens: outputTokensTotal, costUsdMicros: directCostUsdMicrosTotal });

    // 모델을 부르지 않은 턴(정해진 호출만으로 끝남)은 사용량이 없다
    if (timings.turns > 0) recordUsage({ finishReason: result.finishReason });

    // 도구 루프 중 수집한 블록(생성 미디어·통합 블록·웹검색 출처·보고서)을 최종
    // 응답에 결정적으로 첨부 — 상세는 external-deterministic-append (LLM 의 도구/인용 지시 누락 보정).
    const finalContent = appendDeterministicBlocks({
        finalContent: result.content || '',
        onToken,
        generatedMediaMarkdowns: state.generatedMediaMarkdowns,
        integrationBlocks: state.integrationBlocks,
        odArtifact: state.odArtifact,
        toolSources: state.toolSources,
        answers: withoutAnsweredChoices(state.answers, said),
        noSources: state.delegatedAnswer !== undefined,
        req,
        ctx,
    });

    // 답변 언어 가드 — 관측만(재생성 없음). 도구 결과 리마인더의 효과를 이 로그로 재측정한다.
    try {
        const guardLang = ctx.resolvedLanguage || req.userLanguagePreference;
        if (detectAnswerLanguageMismatch(finalContent, guardLang)) {
            const toolTurns = messages.filter((m) => m.role === 'tool').length;
            logger.warn(`[LanguageGuard] 답변 문자 체계 불일치: target=${guardLang} model=${resolved.fullId} toolResults=${toolTurns} len=${finalContent.length}`);
        }
    } catch { /* 관측 실패는 무시 */ }

    return finalContent;
}

