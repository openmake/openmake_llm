/**
 * 채팅 경로의 외부 도구 판정·전환(하네스 P1 작업 3) — runExternalStream 이 요청마다 하나 만든다(600줄 가드로 분리).
 *
 * 판정은 llm/external-tool-policy, 기억은 services/external-tool-evidence 가 맡고, 이 모듈은 채팅 루프의 시점에 맞춰 부른다.
 * - off: 아무것도 하지 않는다(조회·기록·전환 0). observe: 판정·기록만, 요청은 그대로. enforce: 아래 경로 변경까지.
 * - 보내기 직전: 같은 범위·같은 선택 방식에서 미지원이 확인돼 있으면 선택적 도구는 tools 를 빼고(text-only),
 *   필수 도구는 내부 전환(로컬 폴백 허용 시) 또는 명시적 중단.
 * - 실호출 거절: 공급자가 자동 도구 선택 미지원을 밝힌 400 이면 선택적은 같은 모델로 도구 없이 한 번 다시, 필수는 내부 전환 표식.
 * - 빈 stop(EXTERNAL_EMPTY_FALLBACK 도 켜야 함): 필수는 도구를 쓰기 전 확정된 빈 stop 에서 기존 재질문 대신 전환,
 *   선택적은 기존 재질문 1회 뒤에도 확정된 빈 stop 일 때만 전환. 표시된 토큰·추론·조각 유실·산출물·종료 사유 미상은 제외.
 * - 첫 턴 강제 도구(forcedTurn): enforce 는 모델 프로필이 named tool_choice 지원을 확정한 경로에만 그 값을 실제로 싣고,
 *   결과를 확인할 때까지 그 턴의 본문을 붙잡는다. 강제 도구 대신 본문(또는 다른 도구)으로 끝나면 그 본문 없이 내부 전환 1회 또는
 *   명시적 중단. 본문도 도구 호출도 없는 빈 턴은 확정된 빈 stop 이면 기존 빈 응답 전환(EXTERNAL_EMPTY_FALLBACK)이 먼저 보고,
 *   전환하지 않으면 도구 없는 재질문 대신 명시적 실패(blocked — 일반 폴백도 없음) 또는 이미 있는 결정적 결과만. named 가 400 으로 거절되면
 *   그 요청은 named 없이 1회 다시. 검색어는 언제나 모델의 도구 호출 인자다(서버가 만들지 않는다). observe 는 기록만.
 * - observe 의 빈 턴: enforce 였다면 전환·중단했을 턴(EXTERNAL_EMPTY_FALLBACK 값까지 같은 판정·같은 우선순위)에 그 사유로 observed 1건과
 *   [ToolRoute] 로그 1줄 — 시도당 처음 하나만(enforce 는 거기서 끝난다). 재질문·응답·턴 수는 그대로다.
 *   observed 기록은 모두 decision(enforce 였다면의 라우터 판정: text-only·local·blocked)을 싣는다 — 같은 사유도 실패·전환이 갈린다.
 * - 서버 사전 검색 충족(preSearchMet): 같은 요청의 말로 서버가 검색해 결과를 첫 턴 입력에 실제로 실었고 강제가 검색 의도에서 왔으면
 *   강제 검색은 이미 실행된 것이다 — enforce 는 그 시도(폴백 시도 포함)에서 web_search 를 다시 강제하지 않고 필수 판정도 강제 몫을 뺀다.
 *   observe 는 요청을 그대로 두고 미호출(forced_tool_missing)로 기록하지 않는다. 결과 0건·실패·다른 요청·전달 안 된 근거는 종전대로다.
 * 전환 실행(로컬 1회·고지·도구 원장)은 external-fallback 의 기존 경로가 한다 — 여기서는 내부 분류 표식만 붙인다.
 *
 * @module services/chat-service/external-tool-routing
 */
import {
    classifyToolFailure, classifyToolSuccess, decideToolRoute, isConfirmedEmptyStop, tagToolRoute,
    ExternalToolRouteError, type ToolAttempt, type ToolEvidence, type ToolRequirement, type ToolRoute, type ToolRouteReason,
} from '../../llm/external-tool-policy';
import { lookup, observe, type ToolEvidenceScope } from '../external-tool-evidence';
import { modelFailure } from '../../llm/execution-policy';
import { findAskUserCall } from './ask-user';
import { preSearchCoverage, type PreSearchEvidence } from '../../tools/web-search/pre-search-evidence';
import { externalEmptyFallbackSwitch, externalToolPolicy } from '../../config/runtime-limits';
import { createLogger } from '../../utils/logger';
import { historyEvent } from '../../utils/harness-history';
import type { ResolvedProvider } from '../../providers/provider-router';
import type { ChatStreamOptions, ChatStreamResult } from '../../providers/i-provider';
import type { ChatMessage, ToolDefinition } from '../../llm';

const logger = createLogger('ChatExternalProvider');

type CallChoice = Pick<ChatStreamOptions, 'tool_choice' | 'sendToolChoice'>;

/** 첫 턴 강제 도구 확인 — createChatToolRouter#forcedTurn 이 턴마다 만든다 */
export interface ForcedToolGuard {
    /** 이 호출의 tool_choice·sendToolChoice — streamChat 에 그대로 넘긴다(지원 확정 경로에서만 실제로 실린다) */
    wire: CallChoice;
    /** 이 턴의 본문 토큰 출구 — enforce 는 settle 전까지 붙잡는다 */
    emit(token: string): void;
    /** 턴 결과 확인 — 던질 오류(전환·중단) 또는 null(붙잡은 본문을 내보내고 그대로 진행) */
    settle(result: ChatStreamResult): Error | null;
    /**
     * 빈 턴인데 빈 응답 전환(emptyStop)도 하지 않을 때 — enforce 는 도구 없는 재질문으로 "필수 도구 미실행 성공" 을 만들지 않는다.
     * 'keep' = 재질문 없이 이미 있는 결정적 결과만으로 끝낸다 / 오류 = 명시적 실패(일반 폴백도 막는 blocked) / null = 기존 재질문
     */
    afterEmpty(hasDeterministicAnswer: boolean): Error | 'keep' | null;
}

/**
 * 폴백 시도에서 앞 시도가 이미 실행한(결과가 이어 붙은) 강제 도구, 그리고 서버 사전 검색이 이 시도의 입력에 결과를 실어
 * 충족한 강제 검색은 다시 강제하지 않는다 — 같은 검색 중복 실행 방지. enforce 만 — off·observe 는 종전 그대로 강제한다.
 */
export function forcedToolForAttempt(name: string | undefined, carried: ReadonlyArray<{ role: string; tool_name?: string }>, preSearchCovered = false): string | undefined {
    if (!name || externalToolPolicy().mode !== 'enforce') return name;
    if (preSearchCovered) return undefined;
    return carried.some((m) => m.role === 'tool' && m.tool_name === name) ? undefined : name;
}

/**
 * 서버 사전 검색이 이 시도의 첫 턴 web_search 강제를 충족했는가(tools/web-search/pre-search-evidence) — sent 는 첫 턴에 실제로 보낼 메시지.
 * 근거가 있는데 충족하지 못했으면 이유를 남긴다(검색 결과가 모델에 갔는지 추적). 정책과 무관한 사실 판정이다 — 쓰임은 정책이 정한다.
 */
export function preSearchMet(p: { fullId: string; forcedWebSearch: boolean; evidence?: PreSearchEvidence; message: string; sent: readonly ChatMessage[] }): boolean {
    const coverage = preSearchCoverage(p);
    if (coverage === 'covered') logger.info(`[ToolRoute] ${p.fullId} 사전 검색 결과 ${p.evidence?.resultCount ?? 0}건이 첫 턴 입력에 실려 web_search 강제를 충족`);
    else if (p.evidence && coverage !== 'not-search') logger.warn(`[ToolRoute] ${p.fullId} 사전 검색 근거를 쓰지 않음(${coverage}) — 강제 검색은 종전대로`);
    return coverage === 'covered';
}

export interface ChatToolRouter {
    /** 첫 턴 강제 도구 확인(대상이 아니면 null) — beforeCall 보다 먼저 부르고 결과를 beforeCall 에 넘긴다 */
    forcedTurn(name: string | undefined, turnTools: ToolDefinition[], onToken: (token: string, thinking?: string) => void): ForcedToolGuard | null;
    /** 이번 턴에 실제로 보낼 도구 — text-only 면 빈 배열. 필수 + 미지원 확인이면 경로 오류를 던진다 */
    beforeCall(turnTools: ToolDefinition[], forced?: ForcedToolGuard | null): ToolDefinition[];
    /**
     * 호출 실패 — 'retry-text-only' 면 같은 모델로 도구 없이, 'retry-without-named' 면 named 강제 없이(강제 판정은 그대로)
     * 호출자가 같은 턴을 다시 부른다. 그 밖엔 오류를 그대로(표식만 붙여) 던진다
     */
    afterError(err: unknown, sentTools: ToolDefinition[]): 'retry-text-only' | 'retry-without-named' | 'rethrow';
    afterResult(result: ChatStreamResult, sentTools: ToolDefinition[]): void;
    /** 빈 응답 전환 — 던질 오류 또는 null(기존 처리). phase: first=기존 재질문 전, final=재질문 뒤 안내문 전 */
    emptyStop(result: ChatStreamResult, phase: 'first' | 'final', hasDeterministicAnswer: boolean): Error | null;
    noteEmptyRetry(): void;
    noteToolTurn(): void;
    /** onToken 감싸기 — 이 시도에서 사용자에게 글자가 나갔는지 안다(나갔으면 전환하지 않는다) */
    trackTokens<F extends (token: string, thinking?: string) => void>(onToken: F): F;
    /** 관측용 요약(본문·인자·비밀 없음) */
    summary(): { via?: 'gateway' | 'direct'; requirement: ToolRequirement; evidence: ToolEvidence; route: string; textOnly: boolean };
}

const NOOP: ChatToolRouter = {
    forcedTurn: () => null,
    beforeCall: (t) => t,
    afterError: () => 'rethrow',
    afterResult: () => undefined,
    emptyStop: () => null,
    noteEmptyRetry: () => undefined,
    noteToolTurn: () => undefined,
    trackTokens: (f) => f,
    summary: () => ({ requirement: 'none', evidence: 'unknown', route: 'off', textOnly: false }),
};

export function createChatToolRouter(p: {
    resolved: ResolvedProvider;
    userId?: string | number;
    requirement: ToolRequirement;
    /** 내부 전환 허용 — 채팅 폴백 스위치(EXTERNAL_CHAT_FALLBACK)와 providerRouter 주입이 모두 있을 때만 */
    allowLocal: boolean;
    /** 이력 연결용 요청 키(원문은 기록하지 않는다 — harness-history 가 해시) */
    requestId?: string | null;
    /** 서버 사전 검색이 첫 턴 검색 강제를 충족했다(preSearchMet) — 강제 턴의 미호출·빈 턴을 강제 도구 미실행으로 보지 않는다 */
    preSearchCovered?: boolean;
}): ChatToolRouter {
    const policy = externalToolPolicy();
    const describe = p.resolved.provider.describeToolWire?.bind(p.resolved.provider);
    // 내부 모델·판정 경로가 없는 어댑터(OAuth 등)·사용자 없음은 대상이 아니다
    if (policy.mode === 'off' || p.resolved.providerId === 'local-llm' || !describe || p.userId === undefined) return NOOP;
    const enforce = policy.mode === 'enforce';
    const startedAt = Date.now();
    /** 이번 호출의 선택 방식 — 강제 턴이면 forcedTurn 의 값, 그 밖엔 생략(beforeCall 이 호출마다 다시 정한다) */
    let callChoice: CallChoice = {};
    let via: ToolEvidenceScope['via'];
    const scopeOf = (tools: ToolDefinition[]): { attempt: ToolAttempt; scope: ToolEvidenceScope } => {
        const wire = describe({ tools, modelId: p.resolved.modelId, ...callChoice });
        via = wire.via;
        return {
            attempt: { external: true, toolCount: wire.toolCount, choice: wire.choice, requirement: p.requirement },
            scope: { owner: `user:${String(p.userId)}`, keyRef: wire.keyRef, fullId: p.resolved.fullId, endpoint: wire.endpoint, pathVersion: wire.pathVersion, via: wire.via, stream: true, choice: wire.choice },
        };
    };
    /** 요청 시점의 판정 — 다른 워커·캐시 만료와 무관하게 이 요청 동안 유지한다 */
    let evidence: ToolEvidence = 'unknown';
    let textOnly = false;
    let route = 'normal';
    let emptyRetried = false;
    let toolTurns = 0;
    let visible = false;
    /** 이 요청에서 named 강제가 거절됐는가 — 다시 싣지 않는다(재시도는 1회뿐) */
    let namedRejected = false;
    /** 이번 호출에서 추론이 왔는가 — 어댑터 결과에는 추론 본문이 없어(콜백으로만 흐른다) 여기서 센다. 호출마다 새로 */
    let sawThinking = false;
    /** 같은 모델로 끝난 결과(도구 없이 다시·관찰만)의 이력 — 전환·중단은 external-fallback 이 남긴다 */
    // observed 는 decision(enforce 였다면의 라우터 판정)을 함께 남긴다 — 같은 사유라도 실패·전환이 갈린다
    const record = (outcome: 'text-only' | 'observed', reason: ToolRouteReason = 'tool_unsupported', decision?: ToolRoute) => historyEvent('tool_route', { requestId: p.requestId, route: {
        path: 'chat', via, requested: p.resolved.fullId, reason, requirement: p.requirement, ...(decision && { decision }), switches: 0, outcome, latencyMs: Date.now() - startedAt,
    } });
    const ROUTE_MESSAGES: Record<ToolRouteReason, (tool?: string) => string> = {
        tool_unsupported: () => `'${p.resolved.fullId}' 모델이 이 경로의 자동 도구 선택을 받지 않습니다`,
        empty_tool_turn: () => `'${p.resolved.fullId}' 모델이 도구가 필요한 요청에 빈 응답을 냈습니다`,
        forced_tool_missing: (tool) => `'${p.resolved.fullId}' 모델이 이 요청에 필요한 도구(${tool ?? '-'})를 호출하지 않았습니다`,
    };
    const routeError = (reason: ToolRouteReason, r: 'local' | 'blocked', preSend = false, tool?: string): Error =>
        new ExternalToolRouteError(reason, ROUTE_MESSAGES[reason](tool), r, preSend);
    /** 빈 응답 전환 스위치 — enforce 는 정책 값 그대로, observe 는 "enforce 였다면" 의 값(판정·기록에만 쓰고 동작은 바꾸지 않는다) */
    const emptyFallback = enforce ? policy.emptyFallback : externalEmptyFallbackSwitch();
    /** observe: enforce 였다면 이 시도를 끝냈을(전환·중단) 판정을 이미 남겼다 — enforce 에선 그 뒤 판정이 오지 않으므로 더 남기지 않는다 */
    let observedStop = false;
    const observeStop = (reason: ToolRouteReason, decision: ToolRoute, what: string): void => {
        if (observedStop) return;
        observedStop = true;
        logger.info(`[ToolRoute] ${p.resolved.fullId} ${what} 관찰(observe)`);
        record('observed', reason, decision);
    };

    return {
        forcedTurn(name, turnTools, onToken) {
            if (!name || !turnTools.some((t) => t.function.name === name)) return null;
            const wire: CallChoice = { tool_choice: { type: 'function', function: { name } }, sendToolChoice: enforce && !namedRejected };
            const named = describe({ tools: turnTools, modelId: p.resolved.modelId, ...wire }).choice === 'named';
            /** enforce: 강제 도구 확인 전까지 본문을 내보내지 않는다 — 부르지 않았으면 그 본문 없이 전환·중단한다 */
            const held: string[] = [];
            const flush = () => { for (const t of held.splice(0)) onToken(t, undefined); };
            return {
                wire,
                emit: (token) => { if (enforce) held.push(token); else onToken(token, undefined); },
                settle(result) {
                    // 서버 사전 검색이 같은 요청의 결과를 이 턴 입력에 실었으면 강제 검색은 이미 실행됐다 — 모델이 다시 부르지 않아도 미호출이 아니다
                    const called = p.preSearchCovered === true || (result.toolCalls ?? []).some((c) => c.name === name);
                    // 사용자 확인 질문(ask_user)은 답이 아니라 되묻기 — 미호출로 보지 않고 루프의 기존 처리(질문으로 턴 종료)에 맡긴다
                    const asked = !called && !!findAskUserCall(result.toolCalls ?? []);
                    // 본문도 도구 호출도 없는 턴(빈 stop·추론만·깨진 도구 조각)은 빈 응답 규칙(emptyStop → afterEmpty)이 맡는다
                    const emptyTurn = !called && !(result.content ?? '').trim() && !result.toolCalls?.length;
                    if (called || asked || emptyTurn || result.finishReason === 'aborted' || !enforce) {
                        if (!called && !asked && !emptyTurn && result.finishReason !== 'aborted') {
                            observeStop('forced_tool_missing', p.allowLocal ? 'local' : 'blocked', `첫 턴 강제 도구(${name}) 미호출`);
                        }
                        flush();
                        return null;
                    }
                    held.length = 0;
                    const decided = p.allowLocal ? 'local' : 'blocked';
                    route = decided;
                    logger.warn(`[ToolRoute] ${p.resolved.fullId} 첫 턴 강제 도구(${name}) 미호출(${named ? 'named' : 'implicit-auto'}, 본문 ${result.content?.length ?? 0}자) — ${decided}`);
                    return routeError('forced_tool_missing', decided, false, name);
                },
                afterEmpty(hasDeterministicAnswer) {
                    // 사전 검색 결과가 이미 입력에 있다 — 도구 없는 재질문도 실행된 검색의 결과로 답한다(기존 재질문, 기록 없음)
                    if (p.preSearchCovered) return null;
                    // 결정적 결과로 끝내기(keep)는 전환·실패가 아니다 — observe 는 기록하지 않고 기존 재질문
                    if (hasDeterministicAnswer) return enforce ? 'keep' : null;
                    // 빈 응답 전환을 허용한 배포만 내부로(확정되지 않은 빈 턴 포함), 아니면 명시적 실패 — 재질문·일반 폴백 없음
                    const decided = emptyFallback && p.allowLocal && !visible ? 'local' : 'blocked';
                    if (!enforce) { observeStop('forced_tool_missing', decided, `첫 턴 강제 도구(${name}) 빈 턴 — enforce 였다면 ${decided}`); return null; }
                    route = decided;
                    logger.warn(`[ToolRoute] ${p.resolved.fullId} 첫 턴 강제 도구(${name}) 빈 턴 — 재질문 없이 ${decided}`);
                    return routeError('forced_tool_missing', decided, false, name);
                },
            };
        },
        beforeCall(turnTools, forced) {
            sawThinking = false;
            // 조회·결정은 이후 턴과 같은 자동 선택 범위로 — named 강제 턴이라도 implicit-auto 미지원 근거를 놓치지 않는다
            callChoice = {};
            if (turnTools.length === 0) return turnTools;
            const { attempt, scope } = scopeOf(turnTools);
            callChoice = forced?.wire ?? {}; // 실제로 보내는 선택 방식 — afterResult·afterError 의 판정 범위
            if (evidence === 'unknown') evidence = lookup(scope, Date.now());
            if (!enforce || textOnly) return textOnly ? [] : turnTools;
            const decided = decideToolRoute(p.requirement, evidence, p.allowLocal);
            if (decided === 'normal') return turnTools;
            route = decided;
            logger.warn(`[ToolRoute] ${p.resolved.fullId} 미지원 확인(${attempt.choice}) — ${decided} (보내기 전)`);
            if (decided === 'text-only') { textOnly = true; record('text-only'); return []; }
            throw routeError('tool_unsupported', decided, true);
        },
        afterError(err, sentTools) {
            const { attempt, scope } = scopeOf(sentTools);
            if (attempt.choice === 'named') {
                // 근거로 보낸 named 강제가 400(추론 병용 거절·잘못 적은 프로필 등)이면 이 요청은 named 없이 같은 턴을 1회 다시(강제 판정 유지).
                // 그 밖의 상태는 어댑터 오류 매핑대로(예: 상태가 남지 않는 422 는 일반 폴백) — 여기서 넓히지 않는다
                const status = modelFailure(err).status;
                if (!enforce || namedRejected || status !== 400) return 'rethrow';
                namedRejected = true;
                logger.warn(`[ToolRoute] ${p.resolved.fullId} named tool_choice 거절(${status}) — 이 요청은 named 없이 1회 다시`);
                return 'retry-without-named';
            }
            const verdict = classifyToolFailure(err, attempt);
            if (verdict !== 'unsupported') return 'rethrow';
            evidence = 'unsupported';
            observe(scope, 'unsupported', Date.now(), startedAt);
            const decided = decideToolRoute(p.requirement, 'unsupported', p.allowLocal);
            if (!enforce) { logger.info(`[ToolRoute] ${p.resolved.fullId} 자동 도구 선택 미지원 관찰(observe)`); record('observed', 'tool_unsupported', decided); return 'rethrow'; }
            route = decided;
            logger.warn(`[ToolRoute] ${p.resolved.fullId} 자동 도구 선택 거절 — ${decided}`);
            if (decided === 'text-only' && !textOnly) { textOnly = true; record('text-only'); return 'retry-text-only'; }
            if (decided === 'local' || decided === 'blocked') tagToolRoute(err, decided, 'tool_unsupported');
            return 'rethrow';
        },
        afterResult(result, sentTools) {
            if (sentTools.length === 0) return;
            const { attempt, scope } = scopeOf(sentTools);
            if (attempt.choice === 'named') return; // named 강제 성공은 자동 선택 지원의 근거가 아니다(이후 턴은 implicit-auto)
            if (classifyToolSuccess(result.toolCalls, attempt, sentTools) !== 'supported') return;
            evidence = 'supported';
            observe(scope, 'supported', Date.now(), startedAt);
        },
        emptyStop(result, phase, hasDeterministicAnswer) {
            if (observedStop || !emptyFallback || !p.allowLocal || visible || hasDeterministicAnswer) return null;
            if (phase === 'first' && (p.requirement !== 'required' || toolTurns > 0)) return null;
            if (phase === 'final' && (p.requirement !== 'optional' || !emptyRetried)) return null;
            const confirmed = isConfirmedEmptyStop({
                finishReason: result.upstreamFinishReason ?? null, content: result.content, toolCallCount: result.toolCalls?.length ?? 0,
                thinking: sawThinking || result.reasoningDetails?.length ? 'reasoning' : result.thinking,
                droppedToolFragment: result.droppedToolFragment, aborted: result.finishReason === 'aborted',
            });
            if (!confirmed) return null;
            if (!enforce) { observeStop('empty_tool_turn', 'local', `확정된 빈 stop(${p.requirement}, ${phase}) — enforce 였다면 local`); return null; }
            route = 'local';
            logger.warn(`[ToolRoute] ${p.resolved.fullId} 확정된 빈 stop(${p.requirement}, ${phase}) — 내부 전환`);
            return routeError('empty_tool_turn', 'local');
        },
        noteEmptyRetry() { emptyRetried = true; },
        noteToolTurn() { toolTurns++; },
        trackTokens(onToken) {
            return ((token: string, thinking?: string) => {
                if (token) visible = true;
                if (thinking) sawThinking = true;
                onToken(token, thinking);
            }) as typeof onToken;
        },
        summary: () => ({ via, requirement: p.requirement, evidence, route, textOnly }),
    };
}

/** 붙일 결정적 답(미디어·통합 블록·산출물·도구 답변)이 있는가 — 빈 응답 안내문(D)과 전환 판정이 같은 기준을 쓴다 */
export function hasDeterministicAnswerOf(state: { generatedMediaMarkdowns: unknown[]; integrationBlocks: Record<string, unknown>; odArtifact: unknown; answers: unknown[] }): boolean {
    return state.generatedMediaMarkdowns.length > 0 || Object.keys(state.integrationBlocks).length > 0 || state.odArtifact !== null || state.answers.length > 0;
}
