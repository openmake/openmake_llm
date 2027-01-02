import { historyEvent } from '../utils/harness-history';
/**
 * WebSocket 채팅 메시지 처리
 * ChatRequestHandler를 통한 AI 채팅 스트리밍, 에러 핸들링을 담당합니다.
 * @module sockets/ws-chat-handler
 */
import { WebSocket } from 'ws';
import { collectActiveModes, DEFAULT_INPUT_POLICY, getChatModes, resolveActiveMode } from '../services/chat-service/chat-modes';
import { collectContextRefs, collectTurnContexts } from '../services/chat-service/turn-integrations';
import * as crypto from 'crypto';
import { ClusterManager } from '../cluster/manager';
import { selectOptimalModel } from '../chat/model-selector';
import { resolveCleanedContent } from './ws-chat-completion';
import { ChatRequestHandler } from '../chat/request-handler';
import { claimClientRequestShared } from '../chat/request-idempotency';
import { checkChatRateLimit } from '../middlewares/chat-rate-limiter';
import { createLogger } from '../utils/logger';
import { logChatSuccessMetrics } from './chat-metrics-log';
import { WSMessage, ExtendedWebSocket } from './ws-types';
import { WS_ERROR_MESSAGES, getLocalizedTemplate, requestErrorMessage, resolveNoticeLanguage, type WsRequestErrorKey } from './ws-chat-locales';
import { createArtifactStreamEmitter, replayFallbackArtifacts } from './ws-chat-artifacts';
import { partialAnswerToSave, sendChatError } from './ws-chat-errors';
import { detectLanguage, normalizeLanguagePreference } from '../chat/language-policy';
import { applySlashCommand, languageDetectionInput } from '../chat/slash-command';
import { createSkillsActivatedEmitter } from './ws-skills-activated';
import { FILE_ATTACH_LIMITS } from '../config/runtime-limits';
import { parseTaskApprovalPolicy } from '../config/task-sandbox';
import { validateHistoryImages } from './ws-chat-history-images';
import { detectInstallIntent } from '../services/chat-service/install-intent';
import { confirmedDelegationOf, type TurnDelegation } from '../services/chat-service/confirmed-delegation';
import { buildFileContext, buildUrlContext, composeAttachContext, getCachedAttachContext, appendCachedAttachContext, collectMediaFiles } from '../services/chat-service/attach-context';
import type { PdfVisionResult } from '../services/chat-service/pdf-vision';
import { buildTurnAttachments } from '../services/chat-service/turn-attachments';
import { saveAssistantMessage } from '../chat/request-persistence';
import { endedByStall } from '../chat/interrupted-answer';
import { NO_PRE_SEARCH, buildWebSearchContext } from '../tools/web-search/build-search-context';
import { createTurnSearchCounter, createTurnSourceEmitter, parseUserLocation } from './ws-chat-sources';
import { createServedModelEmitter, getInFlightStreamRegistry, resolveStreamKey } from './ws-stream-registry';
import { isAutoModel } from '../services/chat-service/agent-model-override';
import { countInlineImages, isStoredMessageImageUrl } from '../data/message-image-refs';

/**
 * AI 채팅 메시지를 처리합니다.
 * ChatRequestHandler를 통해 공통 로직(모델 해석, 세션 관리, DB 저장)을 재사용하고,
 * WebSocket 고유 기능(abort, 웹 검색 컨텍스트, 진행 콜백)을 추가합니다.
 * @param ws - WebSocket 클라이언트 인스턴스
 * @param msg - 채팅 메시지 데이터 (message, model, history 등)
 * @param options - 클러스터 매니저, ExtendedWebSocket, 로거
 */
export async function handleChatMessage(
    ws: WebSocket,
    msg: WSMessage,
    options: { cluster: ClusterManager; extWs: ExtendedWebSocket; logger: ReturnType<typeof createLogger> }
): Promise<void> {
    const { cluster, extWs, logger: log } = options;

    // 문서 docId: 2026-05-19 제거. images (base64 vision) + files (텍스트 내용/메타) 직접 지원.
    // 저장 이미지 경로(225 — 다시 연 대화의 이미지)는 유입 단계에서 버리므로(chat/inbound-images) 이미지로 세지 않는다
    const hasImages = Array.isArray(msg.images) && countInlineImages(msg.images) > 0;
    const hasFiles = Array.isArray(msg.files) && msg.files.length > 0;
    // WS 는 입력을 스키마로 검증하지 않는다 — 문자열이 아닌 message(숫자·객체)는 빈 메시지로 본다.
    // 빈 메시지 판정·거절 안내의 언어 감지·아래 원문(rawMessage)이 모두 이 값을 읽는다 — 어느 단계에서도 예외가 나지 않는다
    const messageText = typeof msg.message === 'string' ? msg.message.trim() : '';
    const hasMessage = messageText !== '';
    // 설정에서 선택한 답변 언어(없으면 아래에서 메시지로 감지) — 지원 언어 코드만, 그 밖(모르는 값·변형·프로토타입 키·문자열 아님)은 설정 없음.
    // 이 값이 검색 문맥·턴 문맥·오류 안내·답변 파이프라인으로 그대로 가므로 여기서 한 번 거른다
    const userLangPreference = normalizeLanguagePreference(msg.language);
    // 처리 전 거절 — 안내 언어는 거절할 때만 정한다(화면 언어, 없거나 모르는 값이면 답변 언어)
    const reject = (key: WsRequestErrorKey, vars?: Record<string, number>): void => {
        const answerLang = userLangPreference || detectLanguage(languageDetectionInput(messageText, messageText, msg.history)).language;
        ws.send(JSON.stringify({ type: 'error', message: requestErrorMessage(resolveNoticeLanguage(msg.uiLanguage, answerLang), key, vars) }));
    };

    if (!hasMessage && !hasImages && !hasFiles) {
        reject('messageRequired');
        return;
    }

    // 첨부 개수 상한 — REST/agent-task 스키마(FILE_ATTACH_LIMITS)와 동일 계약을 WS 채팅에도 적용한다.
    // WS 는 Zod 검증을 거치지 않아 개수 캡이 비어 있었고, 대량 배열로 파이프라인 자원을 소모할 수 있었다.
    if (hasImages && (msg.images as unknown[]).length > FILE_ATTACH_LIMITS.MAX_IMAGES) {
        reject('tooManyImages', { max: FILE_ATTACH_LIMITS.MAX_IMAGES });
        return;
    }
    // history 이미지(멀티턴 vision) — 항목별 형식·길이와 요청 전체(현재 턴 + history) 개수 상한
    const historyImages = validateHistoryImages(msg.history, hasImages ? countInlineImages(msg.images as unknown[]) : 0);
    if (!historyImages.ok) { reject(historyImages.error, historyImages.vars); return; }
    if (hasFiles && (msg.files as unknown[]).length > FILE_ATTACH_LIMITS.MAX_FILES) {
        reject('tooManyFiles', { max: FILE_ATTACH_LIMITS.MAX_FILES });
        return;
    }

    const { model, nodeId, history, sessionId, anonSessionId } = msg;
    // 이번 턴에 새로 붙인 이미지만 — 저장 이미지 경로는 모델에도 작업에도 가지 않으므로, 여기서 빼지 않으면 위임 판정이 첨부로 세고 작업 입력에 깨진 이미지가 실린다
    const images = Array.isArray(msg.images) ? msg.images.filter((img) => !isStoredMessageImageUrl(img)) : undefined;
    // 슬래시 명령(P-4): `/skill-slug ...` 가 active 스킬과 매칭되면 스킬 컨텍스트를 주입.
    // 비슬래시/미매칭/비활성은 원문 그대로(무영향·무비용), 오류는 graceful(원문 유지).
    const slashUserId = extWs._authenticatedUserId !== undefined ? String(extWs._authenticatedUserId) : undefined;
    const explicitSkillNames: string[] = [];
    const userInvokedIds: string[] = [];
    const rawMessage = messageText; // 사전 웹검색·URL 분석용 원문(문자열이 아니면 빈 글) — slash-expansion-not-search-query.test.ts
    const message = await applySlashCommand(rawMessage, {
        userId: slashUserId,
        onSkillApplied: (skillName, skillId) => { explicitSkillNames.push(skillName); if (skillId) userInvokedIds.push(skillId); },
    });

    // 사용자 언어 감지 — 설정에서 선택한 언어를 우선, 없으면 메시지(말이 드러나지 않으면 대화) 기반 자동 감지
    const detectedLang = detectLanguage(languageDetectionInput(rawMessage, message, history));
    const userLang = userLangPreference || detectedLang.language;
    // 오류 안내(error 이벤트)의 언어 — 화면 언어, 없거나 모르는 값이면 답변 언어. 답변·저장되는 부분 응답 안내는 userLang 그대로
    const noticeLang = resolveNoticeLanguage(msg.uiLanguage, userLang);

    // 통합(add-on) 컨텍스트 참조(예: 고정한 노트북) — 여기서 message 에 주입하지 않는다(주입 시 대화 저장·
    // 재로드 말풍선·사이드바 제목에 접두가 남음). message-pipeline 이 LLM 전용 enhancedMessage 채널에
    // 주입하도록 요청 필드로만 전달한다. 구 클라이언트의 최상위 필드 호환은 통합이 선언한다.
    const contextRefs = collectContextRefs(msg as unknown as Record<string, unknown>);

    // 중단 컨트롤러 생성 + 이어받기 레지스트리 등록 — 소켓이 끊겨도 생성은 계속되고(유예),
    // 이후 모든 클라이언트 이벤트는 out() 을 거쳐 attached 소켓으로 가거나 detach 버퍼에 쌓인다.
    const streamRegistry = getInFlightStreamRegistry();
    if (streamRegistry.stopping) return; // 준비하는 동안 서버가 꺼지기 시작했다 — 곧 연결이 닫힌다
    const abortController = new AbortController();
    extWs._abortController = abortController;
    const streamKey = resolveStreamKey(extWs, anonSessionId, msg.lane);
    const streamEntry = streamKey ? streamRegistry.open(streamKey, extWs, abortController, msg.streamId) : null; // 클라이언트 streamId(비교 레인) — 형식이 틀리면 서버 발급
    // 위 await 사이에 소켓이 닫혔으면 close 핸들러가 detach 할 엔트리가 없었다 — 지금 detach 해 유예 규약(재연결 시 이어받기, 만료 시 중단)에 태운다
    if (streamEntry && extWs.readyState !== extWs.OPEN) streamRegistry.detach(extWs);
    const out = (payload: Record<string, unknown>): void => {
        if (streamEntry) streamRegistry.send(streamEntry, payload);
        else if (ws.readyState === ws.OPEN) ws.send(JSON.stringify(payload));
    };

    // Phase 7 lifecycle hook — 여기서는 열린 채팅으로 적기만 한다. 서버는 내부 전용 턴이 아니라고 정해진 뒤 파이프라인이 startUserServers 로 띄운다.
    // chatId 식별자: 우선 sessionId, 없으면 anonSessionId, 없으면 timestamp.
    const chatHookUserId = extWs._authenticatedUserId !== undefined ? String(extWs._authenticatedUserId) : undefined;
    const chatHookId = sessionId || anonSessionId || `ws-${Date.now()}`;
    const chatStart = chatHookUserId
        ? async (startServers: boolean): Promise<void> => (await import('../runtime-ports/tool-runtime')).getToolRuntime().onChatStart(chatHookUserId, chatHookId, { startServers })
        : undefined;
    void chatStart?.(false).catch(() => { /* noop */ });

    // catch 블록(B4 디버그 큐)에서 접근하기 위해 try 외부에 선언.
    // try 안에서 실제 값으로 갱신된다.
    let selectedModel = model;
    let validSessionId: string | undefined;
    let tokenCount = 0;
    let partialAssistantResponse = '';
    // LLM 호출 관측(TTFT/TTLT)을 성공·에러 양쪽에서 기록하기 위해 try 외부 선언.
    let historyId: string | undefined;
    let firstTokenTime = 0;
    let generationStartTime = 0;

    try {
        // 자동이면 분류 로그·오류 경로 라벨용으로만 고른다 — 파이프라인에는 "자동"을 그대로 넘겨 에이전트 배정이 적용되게 한다
        if (isAutoModel(model)) {
            const optimalModel = await selectOptimalModel(message);
            selectedModel = optimalModel.model;
            log.debug(`[Chat] 🎯 자동 모델 선택: ${selectedModel} (${optimalModel.reason})`);
        }

        // 사용자 컨텍스트 구성 (ChatRequestHandler 통합)
        const userContext = ChatRequestHandler.resolveUserContextFromWebSocket(
            extWs._authenticatedUserId,
            extWs._authenticatedUserRole,
            msg.userId as string | undefined,
            anonSessionId,
        );

        // 채팅 레이트 리밋 체크
        const rateLimited = await checkChatRateLimit(
            extWs._authenticatedUserId,
            userContext.userRole,
            userContext.anonSessionId,
            extWs._clientIp,
        );
        if (rateLimited) {
            out({ type: 'error', message: requestErrorMessage(noticeLang, 'dailyChatLimit', { limit: rateLimited.limit }) });
            return;
        }
        // 첨부 파일(이미지 외) → LLM 주입용 컨텍스트 (transient — DB 미저장, webSearchContext 와 동급 채널)
        // 레이트 리밋 통과 후 조립 — 거부될 요청에 최대 300k 자 문자열 조립 비용을 쓰지 않는다.
        // 바이너리 문서(PDF/docx/xlsx/pptx 등)는 base64(data)를 텍스트로 추출해 content 를 채운다.
        // (무거운 파서는 첨부가 있을 때만 lazy 로딩)
        // PDF 하이브리드(2026-08-19): 추출(data 소거) 전 앞쪽 페이지 vision 렌더 주입 — 이미지 생성과 채팅 모드(add-on, 입력 정책 pdfVision=false) 제외
        // 켜진 채팅 모드(add-on)와 그 입력 정책
        const activeModes = collectActiveModes(msg as unknown as Record<string, unknown>);
        const inputPolicy = resolveActiveMode(activeModes)?.inputPolicy ?? DEFAULT_INPUT_POLICY;
        let mediaFiles: import('../services/chat-service-types').MediaFileInput[] = [];
        let pdfVision: PdfVisionResult = { images: [], note: '' };
        if (hasFiles && inputPolicy.pdfVision && msg.imageMode !== true) {
            const { buildPdfVisionAttachment } = await import('../services/chat-service/pdf-vision');
            pdfVision = await buildPdfVisionAttachment(msg.files, images?.length ?? 0);
        }
        const fileDataBeforeExtract = (msg.files ?? []).map((f) => f.data); // 위임 작업 첨부(uploads/)용 원본 — 아래 추출이 data 를 지운다
        if (hasFiles) {
            mediaFiles = collectMediaFiles(msg.files); // 오디오·영상·이미지 원본은 doc-extractor 가 소거하기 전에 명시 계약(mediaFiles)으로 보존
            await (await import('../services/chat-service/doc-extractor')).extractAttachedDocuments(msg.files);
        }
        const fileContext = buildFileContext(msg.files);

        // 첨부를 소비하지 않는 모드는 무음 폐기 대신 명시 거부한다 — 첨부가 반영된 것처럼 보이는 UX 기만 방지 (2026-06-13)
        if (inputPolicy.rejectFileAttachmentsMessages && fileContext) {
            out({ type: 'error', message: getLocalizedTemplate(inputPolicy.rejectFileAttachmentsMessages, noticeLang) });
            return;
        }

        // 메시지 내 URL 결정적 사전 분석 (2026-06-13) — 웹검색과 독립 I/O 이므로 병렬 시작.
        // 모델의 web_scrape 도구 호출에만 맡기면 비결정적(미호출 시 환각) — 사전 주입으로 보장.
        // 자체 검색·스크래핑으로 URL 을 다루는 모드는 사전 분석을 생략한다(입력 정책 urlPreanalysis=false).
        // 주소를 설치해 달라는 말뿐이면 설치 엔진이 그 주소를 읽는다 — 페이지를 긁지 않는다.
        // 에이전트 작업으로 보낼 것이 정해진 턴은 자료 읽기·검색을 그 작업이 한다 — 여기서 미리 하지 않고, 맡기지 못했을 때만 한다(delegation.prepare).
        // 맡긴 작업의 카드를 그리는 클라이언트(웹 채팅)만 — API 키로 붙은 연결은 그렇다고 해도 믿지 않는다(작업 화면에 닿지 못한다).
        const taskCards = msg.taskCards === true && extWs._apiKeyId === undefined;
        const attachments = buildTurnAttachments(msg.files, images, fileDataBeforeExtract); // 위임 작업에 넘길 첨부 — 위임 판정도 이것만 센다
        const delegated = confirmedDelegationOf({
            taskCards, message, originalMessage: rawMessage, userId: slashUserId, modes: activeModes, imageMode: msg.imageMode === true,
            artifactMode: msg.artifactMode === true, enabledTools: msg.enabledTools, history, contextRefs, attachments,
        });
        const readUrls = (): Promise<string> => inputPolicy.urlPreanalysis && !detectInstallIntent(rawMessage).only
            ? buildUrlContext(rawMessage)
            : Promise.resolve('');
        const urlContextPromise = delegated ? Promise.resolve('') : readUrls();

        // 웹 검색: 사용자가 명시적으로 활성화했거나, 시사 관련 질문이 감지된 경우 수행.
        // 구조화(/structured) 경로와 동일 헬퍼를 공유해 "한 경로만 검색되는" 분기 누락·로직 드리프트를 방지한다.
        // (WS 는 기존 동작 보존을 위해 signal 미전달 — 중단 시 진행 중 검색은 메인 LLM 루프에서 정리.)
        const searchBefore = (numberOffset: number) => buildWebSearchContext({
            message: rawMessage,
            userLang,
            webSearchEnabled: msg.webSearch === true,
            explicitlyDisabled: msg.enabledTools?.web_search === false,
            userId: extWs._authenticatedUserId ?? undefined,
            hasAttachments: hasFiles || hasImages,
            numberOffset,
        });
        const { webSearchContext, sources: injectedSources, searched: preSearched, evidence: preSearch } = delegated ? NO_PRE_SEARCH : await searchBefore(0);

        // URL 사전 분석 결과 합류 (위에서 웹검색과 병렬 시작) — 본문을 fileContext 채널에 합류.
        const urlContext = await urlContextPromise;
        if (urlContext) {
            log.info(`[Chat] URL 사전 분석 주입: ${urlContext.length}자`);
        }
        let attachContext = fileContext + urlContext;

        // WS 고유: 세션 생성 시 length < 10 체크 (노드 ID와 구별)
        validSessionId = (sessionId && sessionId.length >= 10) ? sessionId : undefined;

        // 멀티턴 재주입 (2026-06-13): fileContext 는 transient(DB 미저장)라 다음 턴 히스토리에
        // 없음 — 세션 캐시의 이전 턴 첨부/링크 컨텍스트를 앞에 합류해 후속 질문 근거를 유지.
        // 첨부 컨텍스트를 소비하지 않는 모드는 제외(입력 정책 reuseAttachContext=false).
        const cachedAttachContext = (validSessionId && inputPolicy.reuseAttachContext)
            ? getCachedAttachContext(validSessionId)
            : '';
        if (cachedAttachContext) {
            log.info(`[Chat] 이전 턴 첨부 컨텍스트 재주입: ${cachedAttachContext.length}자`);
        }

        // 채팅 통합의 턴 전 컨텍스트(세션에 연결된 문서 검색 등) — 이 턴에만 싣고 첨부 캐시에 넣지 않는다.
        // 출처 번호는 사전 주입 웹검색 출처 뒤로 이어 붙는다.
        const turnContexts = await collectTurnContexts({
            userId: extWs._authenticatedUserId ?? undefined,
            sessionId: validSessionId,
            message: rawMessage,
            userLang,
            sourceOffset: injectedSources?.length ?? 0,
        });

        const turnFileContext = (): string | undefined =>
            [composeAttachContext(cachedAttachContext, attachContext, msg.files?.length ?? 0) + pdfVision.note, turnContexts.contextBlock].filter(Boolean).join('\n\n') || undefined;

        // messageId 생성 (WS 고유: 토큰 스트리밍에 사용) — 같은 clientRequestId 재전송이면 이전 messageId 로 done 만 다시 보낸다(멱등 140)
        const messageId = crypto.randomUUID
            ? crypto.randomUUID()
            : `msg-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const { clientRequestId, priorMessageId } = await claimClientRequestShared(extWs._authenticatedUserId ? `u:${extWs._authenticatedUserId}` : `a:${anonSessionId ?? ''}`, msg.clientRequestId, messageId);
        historyId = clientRequestId ?? messageId;
        historyEvent(priorMessageId ? 'chat_duplicate' : 'chat_start', { requestId: historyId });
        if (priorMessageId) { out({ type: 'done', messageId: priorMessageId, deduplicated: true, metrics: { tokensPerSec: '0.00', tokenCount: 0 } }); return; }
        const turnStartSources = [...(injectedSources ?? []), ...turnContexts.sources]; // 도구 출처는 이 뒤 번호로 이어 붙는다
        const emitToolSources = createTurnSourceEmitter(out, messageId, turnStartSources); // 사전 주입 검색·통합 출처 발행(F19.4) + 도구 출처 누적
        const countToolSearch = createTurnSearchCounter(out, messageId, preSearched === true); // 검색 횟수(D12) — 사전 검색 1회 + 검색 도구 호출마다

        const delegation: TurnDelegation | undefined = delegated ? {
            ...delegated,
            webSearchOn: msg.webSearch === true && msg.enabledTools?.web_search !== false,
            prepare: async () => {
                const [lateUrls, late] = await Promise.all([readUrls(), searchBefore(turnStartSources.length)]);
                attachContext += lateUrls; // 다음 턴에 다시 싣는 첨부 캐시에도 들어간다
                emitToolSources(late.sources);
                if (late.searched) countToolSearch('web_search');
                return {
                    webSearchContext: late.webSearchContext, fileContext: turnFileContext(), sourceNumberBase: turnStartSources.length + late.sources.length || undefined,
                    ...(late.sources.length > 0 ? { injectedSearchResultUrls: late.sources.map((s) => s.url) } : {}), ...(late.evidence ? { preSearch: late.evidence } : {}),
                };
            },
        } : undefined;

        // 토큰 생성 메트릭 추적 (tokenCount, partialAssistantResponse 는 catch 접근을 위해 try 외부 선언)
        tokenCount = 0;
        firstTokenTime = 0;
        generationStartTime = Date.now();
        partialAssistantResponse = '';

        // 토큰 콜백에서 중단 여부 체크 (WS 고유)
        // Artifacts streaming parser (2026-05-26) — token chunk 마다 `<artifact>` XML 태그 incremental 검출.
        // - tokenCallback (아래) 보다 먼저 선언 — TS use-before-declaration 안전.
        // - parser callbacks 가 ws.send 직접 발행 (token / artifact_start/chunk/end).
        const { artifactStreamParser, streamedArtifactIds } = createArtifactStreamEmitter(out, messageId);

        const tokenCallback = (token: string) => {
            if (abortController.signal.aborted) {
                throw new Error('ABORTED');
            }

            if (tokenCount === 0) {
                firstTokenTime = Date.now();
                const ttfb = firstTokenTime - generationStartTime;
                log.debug(`[Chat] 첫 번째 토큰 생성됨 (TTFB: ${ttfb}ms)`);
            }
            tokenCount++;
            partialAssistantResponse += token;

            // Artifacts (2026-05-26): incremental XML 태그 분리.
            // parser callbacks 가 ws.send 발행 — token 은 'token', artifact 는 'artifact_*'.
            artifactStreamParser.feed(token);
        };

        // "스킬 활성화" 표시 — `/이름`·턴 시작에 실린 스킬·모델이 도중에 불러온 스킬을 합쳐 바뀔 때마다 보낸다
        const skillsActivated = createSkillsActivatedEmitter(out, explicitSkillNames);
        skillsActivated.explicit();

        // 조기 알림한 새 세션 id — 알림 전용. 오류 보존(partial·debug)은 계속 입력 세션(validSessionId)만 쓴다.
        let notifiedSessionId: string | undefined;

        const emitServedModel = createServedModelEmitter(out); // 바뀔 때만 발행(폴백 시 재발행)
        // ChatRequestHandler.processChat으로 통합 처리
        const result = await ChatRequestHandler.processChat({
            message, originalMessage: rawMessage, userInvokedIds, taskSuggestionDeliverable: true,
            model: isAutoModel(model) ? undefined : model, nodeId,
            history,
            images: pdfVision.images.length > 0 ? [...(images ?? []), ...pdfVision.images] : images,
            sessionId: validSessionId,
            webSearchContext,
            // 사전 주입 검색의 결과 주소 — 채팅 승인이 "이 턴 검색 결과 주소 그대로 읽기" 의 근거로 쓴다(서버가 검색한 것만)
            ...(injectedSources?.length ? { injectedSearchResultUrls: injectedSources.map((s) => s.url) } : {}),
            // 사전 검색 근거(결과를 실은 경우만) — 첫 턴 web_search 강제를 이미 충족했는지 외부 경로가 판정한다(같은 검색 중복 방지)
            ...(preSearch ? { preSearch } : {}),
            fileContext: turnFileContext(),
            sourceNumberBase: turnStartSources.length || undefined,
            turnSystemPromptPart: turnContexts.systemPromptPart || undefined,
            ...(mediaFiles.length > 0 ? { mediaFiles } : {}), attachments,
            modes: activeModes,
            imageMode: msg.imageMode === true,
            artifactMode: msg.artifactMode === true,
            thinkingMode: msg.thinkingMode === true,
            thinkingLevel: (msg.thinkingLevel || 'medium') as 'low' | 'medium' | 'high',
            style: msg.style,
            userAgentId: msg.userAgentId,
            // 이 턴에 발급한 스트리밍 messageId — assistant 행에 남겨 피드백 신호를
            // 해당 응답(및 담당 에이전트)에 되짚을 수 있게 한다(자가개선 F2 귀속).
            clientMessageId: messageId,
            clientRequestId: historyId,
            // 좁은 화면 클라이언트(iOS 앱) — 답변 형식에 폭 제약만 덧붙인다
            client: msg.client === 'ios' ? 'ios' : undefined,
            // 채팅 도구 승인 카드를 그리는 클라이언트(W3 S3) — 명시 true 만. 아니면 승인이 필요한 호출은 기다리지 않고 거절된다
            approvalCards: msg.approvalCards === true,
            taskCards, ...(taskCards ? { taskApprovalPolicy: parseTaskApprovalPolicy(msg.taskApprovalPolicy) } : {}), ...(delegation ? { delegation } : {}), // 맡긴 작업의 카드를 그리는 클라이언트와 위임이 확정된 턴(confirmed-delegation)
            // Phase 3.4 (2026-05-26): 메시지 편집 분기 — 새 session 생성 시 부모 추적
            branchFromSessionId: typeof msg.branchFromSessionId === 'string' ? msg.branchFromSessionId : undefined,
            branchFromMessageId: typeof msg.branchFromMessageId === 'string' ? msg.branchFromMessageId : undefined,
            // 사용자가 명시적으로 false 보낼 때만 본문 저장 차단. 미지정/true → 저장 (기본 보존)
            saveHistory: msg.saveHistory !== false,
            // 저장된 장기 메모리 주입 여부 — saveHistory 와 독립. 명시 false 만 차단, 기본 활성.
            memoryLearning: msg.memoryLearning !== false,
            enabledTools: msg.enabledTools,
            contextRefs,
            userLanguagePreference: userLangPreference,
            userLocation: parseUserLocation(msg), // 기기 GPS 위치(옵트인)
            userContext,
            clusterManager: cluster,
            abortSignal: abortController.signal,
            // WS 고유: 새 세션 생성 알림 — 사용자 메시지 저장 직후(모델 응답 전)에 보낸다.
            // 응답 완료 뒤에만 보내면 그 전에 중단한 첫 턴의 다음 전송이 새 세션으로 갈라진다.
            onSessionReady: (readySessionId) => {
                if (validSessionId || notifiedSessionId) return;
                notifiedSessionId = readySessionId;
                out({ type: 'session_created', sessionId: readySessionId });
            },
            onToken: tokenCallback,
            onThinking: (thinking) => {
                if (abortController.signal.aborted) throw new Error('ABORTED');
                out({ type: 'thinking', token: thinking, messageId });
            },
            // 생각 요약 헤드라인 (중간·최종) — request-handler 의 요약 세션이 발행
            onThinkingSummary: (summary) => {
                out({ type: 'thinking_summary', summary, messageId });
            },
            format: msg.format as import('../llm').FormatOption,
            onAgentSelected: (agent) => out({ type: 'agent_selected', agent }),
            ...(chatStart ? { startUserServers: () => chatStart(true) } : {}),
            onServedModel: (served) => { selectedModel = served; emitServedModel(served); }, // 실제 응답 모델 — 오류 경로 라벨도 갱신
            onModeProgress: (modeId, progress) => {
                if (!getChatModes().some((m) => m.id === modeId)) return;
                out({ type: 'chat_mode_progress', modeId, progress: progress as Record<string, unknown>, messageId });
            },
            onSkillsActivated: (skillNames) => skillsActivated.injected(skillNames),
            // MCP tool 호출 결과의 resource content 를 frontend 로 emit
            // (예: create_skill → openmake://skill-draft/{id} → chat.js 가 인라인 카드 렌더)
            onMcpToolResult: (event) => {
                emitToolSources(event.sources); // web_search 도구 출처(F19.4) — 같은 턴의 앞 검색 것에 이어 붙여 보낸다
                if (event.activatedSkills) skillsActivated.loaded(event.activatedSkills); // 모델이 불러온 스킬 — "스킬 활성화" 표시에 더한다
                if (!event.resources.length && !event.summary) return;
                out({
                    type: 'mcp_tool_result',
                    toolName: event.toolName,
                    ...(event.resources.length ? { resources: event.resources } : {}), ...(event.summary ? { summary: event.summary } : {}), // summary: 도구 카드
                    messageId,
                });
            },
            // MCP tool 호출 시작 알림 — frontend "🔍 {도구} 실행 중" 진행 표시
            // (도구 실행 중 "생각 중..." 이 멈춘 듯 보이는 혼선 해소)
            onMcpToolStart: (event) => {
                countToolSearch(event.toolName);
                out({
                    type: 'mcp_tool_start',
                    toolName: event.toolName,
                    messageId,
                });
            },
            // 채팅 도구 승인(W3 S3) — 대기 카드 표시·결정 반영. 결정 자체는 REST /api/chat/approvals/:approvalId/approve|reject
            onChatApprovalPending: (p) => out({ type: 'chat_approval_pending', ...p, messageId }),
            onChatApprovalDecided: (p) => out({ type: 'chat_approval_decided', ...p, messageId }),
            // 시스템 이벤트 (자동 토론 활성화 등 메타 알림) — UI 토스트 분리 표시
            onSystemEvent: (event) => {
                out({
                    type: 'system_event',
                    payload: {
                        type: event.type,
                        message: event.message,
                        metadata: event.metadata,
                    },
                });
            },
        });

        // 이번 턴의 새 첨부 컨텍스트를 세션 캐시에 누적 — 첫 턴은 result.sessionId 로
        // 새 세션 ID 확보 후 저장. saveHistory=false 면 서버 보관 자체를 생략 (프라이버시).
        if (attachContext && msg.saveHistory !== false) {
            const cacheSessionId = validSessionId || result.sessionId;
            if (cacheSessionId) appendCachedAttachContext(cacheSessionId, attachContext);
        }

        const generationDuration = Date.now() - (firstTokenTime || generationStartTime);
        const tokensPerSec = tokenCount > 0 && generationDuration > 0
            ? (tokenCount / (generationDuration / 1000)).toFixed(2)
            : '0.00';
        const ttfb = firstTokenTime > 0 ? firstTokenTime - generationStartTime : -1;

        // model 은 **실제로 답한 모델**(result.model = servedModel)을 쓴다 — 요청 모델을 쓰면
        // 외부 provider 폴백(429·401 등) 시 로그가 chatgpt 로 남아 실제 응답(로컬)과 어긋난다.
        historyEvent('chat_done', { requestId: historyId });
        logChatSuccessMetrics(log, {
            model: result.model || selectedModel,
            ttfbMs: ttfb,
            generationMs: generationDuration,
            totalMs: result.responseTime,
            tokens: tokenCount,
            tokensPerSec,
            routingMeta: result.routingMeta,
        });
        // Artifact parser flush — 닫는 태그 없이 끝난 partial 도 emit (defensive).
        artifactStreamParser.flush();

        // Fallback artifacts (2026-05-26): incremental parser 가 못 잡은 raw code fence 가
        // 후처리에서 추출됐을 수 있음 — request-handler 의 result.artifacts 를 WS 로 발행.
        // 명시적 <artifact> 는 위 스트리밍 parser 가 이미 보냈으므로 중복 replay 하지 않음 — 저장 전에 본문이 바뀐 것(rewritten)만 저장본으로 다시.
        // 클라이언트는 동일한 artifact_start/chunk/end 시퀀스로 패널 자동 오픈.
        if (result.artifacts && result.artifacts.length > 0) {
            replayFallbackArtifacts(out, messageId, result.artifacts, streamedArtifactIds);
        }

        const cleanedContent = resolveCleanedContent({
            artifactCount: result.artifacts?.length ?? 0,
            finalResponse: result.response,
            streamedResponse: partialAssistantResponse,
        });
        out({
            type: 'done',
            messageId,
            metrics: { tokensPerSec, tokenCount },
            ...(cleanedContent !== undefined ? { cleanedContent } : {}),
            ...(result.taskSuggestion ? { taskSuggestion: result.taskSuggestion } : {}),
        });

    } catch (error: unknown) {
        // 공급자는 중단을 자기 오류로 바꿔 던지기도 하므로 신호를 함께 본다 — 중단된 턴에 오류 안내·부분 응답을 또 남기지 않게
        const cancelled = abortController.signal.aborted || (error instanceof Error && error.message === 'ABORTED');
        historyEvent(cancelled ? 'chat_cancelled' : 'chat_error', { requestId: historyId });
        // 중단 컨트롤러 정리 — 자기 것일 때만(중단 뒤 시작한 다음 요청의 컨트롤러를 지우지 않는다)
        if (extWs._abortController === abortController) extWs._abortController = null;

        // 중단된 경우 — 받은 데까지의 답은 request-handler 가 "중단됨" 상태로 저장했다(chat/interrupted-answer)
        if (cancelled) {
            log.info('[Chat] 사용자에 의해 중단됨');
            // aborted 메시지는 handleAbort에서 이미 전송됨
            return;
        }

        // 부분 응답 보존 (2026-08-03): 스트림 도중 실패 시 이미 화면에 나간 partial 을
        // 히스토리에 저장 — 사용자가 본 내용이 새로고침으로 소실되는 단절을 막는다.
        // saveHistory=false(프라이버시)는 기존 정책대로 미저장. 신규 세션 첫 턴은
        // 기존 보존 정책상 제외(조기 session_created 의 id 로 넓히지 않는다 — validSessionId 는 입력 세션만).
        // 모델이 조용해 끊긴 턴은 request-handler 가 "중단됨" 으로 저장했다(chat/interrupted-answer) — 또 남기지 않는다.
        // 저장 본문은 화면에 나간 글만 — 아티팩트 태그 원문을 걷어 낸다(partialAnswerToSave). 남는 글이 없으면 저장하지 않는다.
        const partialToSave = partialAssistantResponse.length > 0 && !endedByStall(error)
            ? partialAnswerToSave(partialAssistantResponse, getLocalizedTemplate(WS_ERROR_MESSAGES, userLang).partialInterrupted)
            : null;
        if (partialToSave && validSessionId && msg.saveHistory !== false) {
            const partialAuditUserId = extWs._authenticatedUserId || anonSessionId || 'anonymous';
            void saveAssistantMessage(
                validSessionId,
                partialAuditUserId,
                partialToSave,
                selectedModel,
                Date.now() - generationStartTime,
                true,
            ).catch((e) => log.warn('[Chat] 부분 응답 저장 실패:', e));
        }

        // 구조화 LLM 호출 이벤트 (성공 경로와 통일 스키마 event=chat_llm_call — 에러 가시성/집계용).
        // firstTokenTime>0 이면 토큰 수신 중 실패, 0 이면 첫 토큰 전(요청/연결 단계) 실패.
        log.warn('[ChatMetrics] LLM 호출 실패', {
            event: 'chat_llm_call',
            status: 'error',
            model: selectedModel,
            ttft_ms: firstTokenTime > 0 ? firstTokenTime - generationStartTime : -1,
            tokens: tokenCount,
            error_type: error instanceof Error ? error.constructor.name : 'Unknown',
        });

        sendChatError(error, {
            // 화면에 그리는 안내는 화면 언어로(없으면 답변 언어) — 위 부분 응답 안내는 답변과 함께 저장되니 답변 언어 그대로
            out, log, userLang: noticeLang, validSessionId, message,
            authenticatedUserId: extWs._authenticatedUserId,
            selectedModel, tokenCount, partialAssistantResponse,
        });
    } finally {
        // 중단 컨트롤러 정리(자기 것일 때만) + 레지스트리 정리(detach 로 끝났으면 결과 스냅샷 보존)
        if (extWs._abortController === abortController) extWs._abortController = null;
        if (streamEntry) streamRegistry.close(streamEntry);

        // Phase 7 lifecycle hook — per_chat MCP 서버 graceful kill.
        // try/finally 안 보장 — 에러 발생해도 누락 없이 정리 (P7-D4).
        if (chatHookUserId) {
            void import('../runtime-ports/tool-runtime').then(m => m.getToolRuntime().onChatEnd(chatHookUserId, chatHookId)).catch(() => { /* noop */ });
        }
    }
}
