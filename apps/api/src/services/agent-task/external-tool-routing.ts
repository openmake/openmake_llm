/**
 * Agent Task 경로의 외부 도구 판정(하네스 P1 작업 4) — role-client 의 chatTurnWithRoleFallback 이 호출(턴)마다 하나 만든다.
 * 판정은 llm/external-tool-policy, 기억은 services/external-tool-evidence. 전환 실행(내부 클라이언트로 교체)은
 * role-client#switchToInternal 한 곳에서만 한다 — 여기서는 "무엇을 할지" 만 돌려준다.
 *
 * - off: 아무것도 하지 않는다. observe: 판정·기록만(호출 순서 그대로). enforce: 아래 경로 변경까지.
 *   observe 의 빈 응답: enforce 였다면 내부로 바꿨을 턴(EXTERNAL_EMPTY_FALLBACK 값까지 같은 판정)에 empty_tool_turn observed 1건 — 실행당 처음 하나만.
 * - 내부 모델 상태(내부 전용·이미 전환함·명시 클라이언트)는 대상이 아니다 — 내부 실패를 외부로 보내는 경로는 없다.
 * - 전송 방식: LLMClient.chat 은 tool_choice 를 받지 않을 때 싣지 않는다(role-client 는 주지 않는다) → 도구가 있으면 implicit-auto.
 *
 * @module services/agent-task/external-tool-routing
 */
import {
    classifyToolFailure, classifyToolSuccess, decideToolRoute, wireToolChoice, ExternalToolRouteError,
    type ToolAttempt, type ToolRequirement, type ToolRoute, type ToolRouteReason,
} from '../../llm/external-tool-policy';
import { lookup, observe, type ToolEvidenceScope, type ToolScopeBase } from '../external-tool-evidence';
import { externalEmptyFallbackSwitch, externalToolPolicy } from '../../config/runtime-limits';
import { createLogger } from '../../utils/logger';
import { historyEvent } from '../../utils/harness-history';
import { isConfirmedEmptyToolTurn } from './turn-guards';
import type { ChatMessage, ToolDefinition } from '../../llm/types';

const logger = createLogger('AgentToolRoute');

/** 미완 계획 단계(시작 전·진행 중) */
const PENDING: ReadonlySet<string> = new Set(['not_started', 'in_progress']);

/**
 * 판정 근거(구조화) — 이력에 requirement 와 함께 남겨 "왜 필수였나" 를 키워드 없이 설명한다.
 * - final_turn·no_tools: none
 * - pending_plan: 계획에 끝나지 않은 단계(도구 없이 답하면 허위 완료)
 * - first_action: 이 작업에서 아직 도구 결과가 하나도 없는 첫 행동 턴 — 여기서 도구 없이 답하면 작업 공간을 한 번도 보지 않은 채
 *   끝난다(운영 observe 실측: 미완 계획 없는 첫 턴의 파일 목록 요청이 optional 로 분류됐다). 도구 결과가 한 번이라도 생기면 해제된다.
 * - tool_history: 도구 결과가 이미 있고 미완 단계가 없다 — 모델이 도구 없이 마무리해도 된다(optional)
 */
export type AgentRequirementBasis = 'final_turn' | 'no_tools' | 'pending_plan' | 'first_action' | 'tool_history';

/**
 * PURE: 이 턴에서 모델이 도구를 반드시 불러야 하는가와 그 근거 — 도구 목록 길이·요청 문구로 정하지 않는다.
 * toolResults 는 이 작업 대화(저널)에 쌓인 도구 결과 수 — 모르면(undefined) first_action 을 적용하지 않는다.
 */
export function agentToolRequirementOf(p: { finalTurn: boolean; toolCount: number; plan?: ReadonlyArray<{ status: string }>; toolResults?: number }): { requirement: ToolRequirement; basis: AgentRequirementBasis } {
    if (p.finalTurn) return { requirement: 'none', basis: 'final_turn' };
    if (p.toolCount === 0) return { requirement: 'none', basis: 'no_tools' };
    if ((p.plan ?? []).some((s) => PENDING.has(s.status))) return { requirement: 'required', basis: 'pending_plan' };
    if (p.toolResults === 0) return { requirement: 'required', basis: 'first_action' };
    return { requirement: 'optional', basis: 'tool_history' };
}

/** PURE: agentToolRequirementOf 의 requirement 만 */
export function agentToolRequirement(p: Parameters<typeof agentToolRequirementOf>[0]): ToolRequirement {
    return agentToolRequirementOf(p).requirement;
}

/** PURE: 대화(저널)에 쌓인 도구 결과 수 — turn-executor 가 실행한 도구마다 role 'tool' 메시지를 남긴다 */
export function countToolResults(conversation: ReadonlyArray<{ role: string }>): number {
    return conversation.reduce((n, m) => (m.role === 'tool' ? n + 1 : n), 0);
}

/** 판정에 필요한 역할 상태 조각 — role-client 의 AgentRoleState 가 그대로 맞는다 */
export interface AgentToolRouteState {
    external: boolean;
    fallbackDone: boolean;
    toolScope?: ToolScopeBase;
    externalFullId?: string;
    /** observe: enforce 였다면 이 실행을 내부로 바꿨을 빈 응답 판정을 이미 기록했다 — 그 뒤 턴은 enforce 에선 내부 모델이 맡아 다시 남기지 않는다 */
    observedSwitch?: boolean;
}

export type AgentRouteAction = { kind: 'switch'; reason: ToolRouteReason } | { kind: 'text-only' } | { kind: 'blocked'; error: Error } | null;

export interface AgentToolRoute {
    /** 이번 시도에 실제로 보낼 도구 — text-only 로 바뀌었으면 빈 배열 */
    tools(): ToolDefinition[];
    /** 보내기 직전 — 확인된 미지원이면 전환·text-only·중단 */
    beforeCall(): AgentRouteAction;
    /** 호출 실패(취소 확인 뒤, 일반 재시도 전) */
    onError(err: unknown): AgentRouteAction;
    /** 정상 반환 직전 — 지원 관찰, 외부 필수 턴의 확정된 빈 stop 이면 전환 */
    onResult(out: ChatMessage & { metrics?: { finish_reason?: string } }): AgentRouteAction;
    requirement: ToolRequirement;
    /** requirement 의 구조화 근거(호출부가 준 경우) — 전환 이력에도 그대로 남긴다 */
    basis?: AgentRequirementBasis;
}

const NONE: AgentRouteAction = null;

export function createAgentToolRoute(state: AgentToolRouteState, p: { tools: ToolDefinition[]; requirement?: ToolRequirement; basis?: AgentRequirementBasis; stream: boolean; taskId?: string }): AgentToolRoute {
    const requirement: ToolRequirement = p.requirement ?? (p.tools.length > 0 ? 'optional' : 'none');
    const basis = p.requirement ? p.basis : undefined; // requirement 없이 basis 만 오면 근거가 맞지 않는다
    const policy = externalToolPolicy();
    let textOnly = false;
    const startedAt = Date.now();
    /** 전환하지 않고 끝난 결과의 이력 — 전환은 role-client#switchToInternal 이 남긴다. observed 는 decision(enforce 였다면의 라우터 판정)도 */
    const record = (outcome: 'text-only' | 'observed' | 'blocked', reason: ToolRouteReason, decision?: ToolRoute) => historyEvent('tool_route', { taskId: p.taskId, route: {
        path: 'agent', via: state.toolScope?.via, requested: state.externalFullId ?? 'external', reason, requirement, ...(basis && { basis }),
        ...(decision && { decision }), switches: 0, outcome, latencyMs: Date.now() - startedAt,
    } });
    const sentTools = () => (textOnly ? [] : p.tools);
    /** 지금 상태가 판정 대상인가 — 호출 중에 내부로 바뀌면(전환·기존 4xx 강등) 그 뒤로는 대상이 아니다 */
    const active = (): { attempt: ToolAttempt; scope: ToolEvidenceScope } | null => {
        if (policy.mode === 'off' || !state.external || !state.toolScope || !state.externalFullId) return null;
        const toolCount = sentTools().length;
        const choice = wireToolChoice(toolCount, undefined);
        return {
            attempt: { external: true, toolCount, choice, requirement },
            scope: { ...state.toolScope, stream: p.stream, choice },
        };
    };
    const blocked = (reason: ToolRouteReason): AgentRouteAction => ({
        kind: 'blocked',
        error: new ExternalToolRouteError(reason, reason === 'tool_unsupported'
            ? `'${state.externalFullId}' 모델이 이 경로의 자동 도구 선택을 받지 않고, 이 작업은 이미 내부 모델로 한 번 전환했습니다`
            : `'${state.externalFullId}' 모델이 도구가 필요한 턴에 빈 응답을 냈습니다`, 'blocked'),
    });
    const route = (reason: ToolRouteReason, decided: ReturnType<typeof decideToolRoute>): AgentRouteAction => {
        if (decided === 'text-only') { textOnly = true; record('text-only', reason); return { kind: 'text-only' }; }
        if (decided === 'local') return { kind: 'switch', reason };
        if (decided === 'blocked') { record('blocked', reason); return blocked(reason); }
        return NONE;
    };

    return {
        requirement,
        basis,
        tools: sentTools,
        beforeCall() {
            const a = active();
            if (!a || a.attempt.toolCount === 0 || policy.mode !== 'enforce') return NONE;
            return route('tool_unsupported', decideToolRoute(requirement, lookup(a.scope, Date.now()), !state.fallbackDone));
        },
        onError(err) {
            const a = active();
            if (!a || classifyToolFailure(err, a.attempt) !== 'unsupported') return NONE;
            observe(a.scope, 'unsupported', Date.now(), startedAt);
            const decided = decideToolRoute(requirement, 'unsupported', !state.fallbackDone);
            if (policy.mode !== 'enforce') { record('observed', 'tool_unsupported', decided); return NONE; }
            if (decided === 'text-only' && textOnly) return NONE; // 도구 없이 다시 보낸 뒤라면 같은 판정은 다시 오지 않는다(방어)
            return route('tool_unsupported', decided);
        },
        onResult(out) {
            const a = active();
            if (!a) return NONE;
            if (a.attempt.toolCount > 0) {
                const calls = (out.tool_calls ?? []).map((c) => ({ name: c.function.name, args: c.argumentsInvalid ? undefined : c.function.arguments }));
                if (classifyToolSuccess(calls, a.attempt, sentTools()) === 'supported') observe(a.scope, 'supported', Date.now(), startedAt);
            }
            // 빈 응답 전환 스위치 — enforce 는 정책 값, observe 는 "enforce 였다면" 의 값(기록에만). 이미 전환한 뒤면 기존 빈 응답 유도에 맡긴다
            const emptyFallback = policy.mode === 'enforce' ? policy.emptyFallback : externalEmptyFallbackSwitch();
            if (!emptyFallback || requirement !== 'required' || state.fallbackDone || !isConfirmedEmptyToolTurn(out)) return NONE;
            if (policy.mode !== 'enforce') {
                if (!state.observedSwitch) {
                    state.observedSwitch = true;
                    logger.info(`[ToolRoute] ${p.taskId ?? '-'} ${state.externalFullId} 필수 턴(${basis ?? requirement})의 확정된 빈 stop — enforce 였다면 내부 전환 관찰(observe)`);
                    record('observed', 'empty_tool_turn', 'local');
                }
                return NONE;
            }
            return { kind: 'switch', reason: 'empty_tool_turn' };
        },
    };
}
