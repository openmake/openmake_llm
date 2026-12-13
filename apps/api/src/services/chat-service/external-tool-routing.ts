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
 * 전환 실행(로컬 1회·고지·도구 원장)은 external-fallback 의 기존 경로가 한다 — 여기서는 내부 분류 표식만 붙인다.
 *
 * @module services/chat-service/external-tool-routing
 */
import {
    classifyToolFailure, classifyToolSuccess, decideToolRoute, isConfirmedEmptyStop, tagToolRoute,
    ExternalToolRouteError, type ToolAttempt, type ToolEvidence, type ToolRequirement,
} from '../../llm/external-tool-policy';
import { lookup, observe, type ToolEvidenceScope } from '../external-tool-evidence';
import { externalToolPolicy } from '../../config/runtime-limits';
import { createLogger } from '../../utils/logger';
import { historyEvent } from '../../utils/harness-history';
import type { ResolvedProvider } from '../../providers/provider-router';
import type { ChatStreamResult } from '../../providers/i-provider';
import type { ToolDefinition } from '../../llm';

const logger = createLogger('ChatExternalProvider');

export interface ChatToolRouter {
    /** 이번 턴에 실제로 보낼 도구 — text-only 면 빈 배열. 필수 + 미지원 확인이면 경로 오류를 던진다 */
    beforeCall(turnTools: ToolDefinition[]): ToolDefinition[];
    /** 호출 실패 — 'retry-text-only' 면 호출자가 같은 모델로 도구 없이 다시 부른다. 그 밖엔 오류를 그대로(표식만 붙여) 던진다 */
    afterError(err: unknown, sentTools: ToolDefinition[]): 'retry-text-only' | 'rethrow';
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
}): ChatToolRouter {
    const policy = externalToolPolicy();
    const describe = p.resolved.provider.describeToolWire?.bind(p.resolved.provider);
    // 내부 모델·판정 경로가 없는 어댑터(OAuth 등)·사용자 없음은 대상이 아니다
    if (policy.mode === 'off' || p.resolved.providerId === 'local-llm' || !describe || p.userId === undefined) return NOOP;
    const enforce = policy.mode === 'enforce';
    const startedAt = Date.now();
    let via: ToolEvidenceScope['via'];
    const scopeOf = (tools: ToolDefinition[]): { attempt: ToolAttempt; scope: ToolEvidenceScope } => {
        const wire = describe({ tools });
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
    /** 이번 호출에서 추론이 왔는가 — 어댑터 결과에는 추론 본문이 없어(콜백으로만 흐른다) 여기서 센다. 호출마다 새로 */
    let sawThinking = false;
    /** 같은 모델로 끝난 결과(도구 없이 다시·관찰만)의 이력 — 전환·중단은 external-fallback 이 남긴다 */
    const record = (outcome: 'text-only' | 'observed') => historyEvent('tool_route', { requestId: p.requestId, route: {
        path: 'chat', via, requested: p.resolved.fullId, reason: 'tool_unsupported', requirement: p.requirement, switches: 0, outcome, latencyMs: Date.now() - startedAt,
    } });
    const routeError = (reason: 'tool_unsupported' | 'empty_tool_turn', r: 'local' | 'blocked', preSend = false): Error => new ExternalToolRouteError(reason,
        reason === 'tool_unsupported' ? `'${p.resolved.fullId}' 모델이 이 경로의 자동 도구 선택을 받지 않습니다` : `'${p.resolved.fullId}' 모델이 도구가 필요한 요청에 빈 응답을 냈습니다`, r, preSend);

    return {
        beforeCall(turnTools) {
            sawThinking = false;
            if (turnTools.length === 0) return turnTools;
            const { attempt, scope } = scopeOf(turnTools);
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
            const verdict = classifyToolFailure(err, attempt);
            if (verdict !== 'unsupported') return 'rethrow';
            evidence = 'unsupported';
            observe(scope, 'unsupported', Date.now(), startedAt);
            if (!enforce) { logger.info(`[ToolRoute] ${p.resolved.fullId} 자동 도구 선택 미지원 관찰(observe)`); record('observed'); return 'rethrow'; }
            const decided = decideToolRoute(p.requirement, 'unsupported', p.allowLocal);
            route = decided;
            logger.warn(`[ToolRoute] ${p.resolved.fullId} 자동 도구 선택 거절 — ${decided}`);
            if (decided === 'text-only' && !textOnly) { textOnly = true; record('text-only'); return 'retry-text-only'; }
            if (decided === 'local' || decided === 'blocked') tagToolRoute(err, decided, 'tool_unsupported');
            return 'rethrow';
        },
        afterResult(result, sentTools) {
            if (sentTools.length === 0) return;
            const { attempt, scope } = scopeOf(sentTools);
            if (classifyToolSuccess(result.toolCalls, attempt, sentTools) !== 'supported') return;
            evidence = 'supported';
            observe(scope, 'supported', Date.now(), startedAt);
        },
        emptyStop(result, phase, hasDeterministicAnswer) {
            if (!policy.emptyFallback || !p.allowLocal || visible || hasDeterministicAnswer) return null;
            if (phase === 'first' && (p.requirement !== 'required' || toolTurns > 0)) return null;
            if (phase === 'final' && (p.requirement !== 'optional' || !emptyRetried)) return null;
            const confirmed = isConfirmedEmptyStop({
                finishReason: result.upstreamFinishReason ?? null, content: result.content, toolCallCount: result.toolCalls?.length ?? 0,
                thinking: sawThinking || result.reasoningDetails?.length ? 'reasoning' : result.thinking,
                droppedToolFragment: result.droppedToolFragment, aborted: result.finishReason === 'aborted',
            });
            if (!confirmed) return null;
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
