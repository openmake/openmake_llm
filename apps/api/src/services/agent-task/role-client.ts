import { historyEvent } from '../../utils/harness-history';
import { canFallback, modelFailure } from '../../llm/execution-policy';
/**
 * Agent Task 의 'agent'/'judge' role 클라이언트 해석 + 외부 모델 폴백 —
 * AgentTaskService 에서 분리 (파일 크기 가드).
 * @module services/agent-task/role-client
 */
import { createClient, type LLMClient } from '../../llm';
import { cutAttemptOf, receivedTextOf, rejectCutAnswer, type CutAttempt } from '../../llm/stream-abort';
import type { ChatMessage, ToolDefinition } from '../../llm/types';
import { getModelForRole } from '../../config/model-roles';
import { resolveRoleClientForUser } from '../model-role-resolver';
import { knownExternalVision } from '../chat-service/model-capabilities';
import { AGENT_TASK_LIMITS } from '../../config/runtime-limits';
import { runWithCostSession } from '../../utils/cost-attribution-context';
import { createLogger } from '../../utils/logger';
import { recoveryWaitMs } from './turn-recovery';
import { AGENT_TASK_TURN_LOOP } from '../../config/agent-task-turn-loop';
import { getRecoveryWaitNote, getTurnCallIdleNote, getThinkingDowngradeNote } from '../../prompts/agent-task-turn-loop';
import { thinkOptionFor, noteThinkingFailure, type ThinkingRunState } from './thinking-downgrade';
import { AgentTaskAbort, type AgentTaskThinkingLevel } from './types';
import type { ToolScopeBase } from '../external-tool-evidence';
import type { ToolRequirement } from '../../llm/external-tool-policy';
import { createAgentToolRoute, type AgentRequirementBasis, type AgentRouteAction } from './external-tool-routing';
import { MODEL_SWITCH_NO_RESPONSE, type ModelSwitchReason, type RoleModelFallbackMode } from '../../config/role-model-fallback';
import { ProviderError } from '../../providers/provider-errors';
import { mapOpenAIError } from '../../providers/openai-compat-errors';
import { getModelSwitchedNote, getRateLimitWaitNote } from '../../prompts/agent-task-model-switch';
import { rateLimitWaitMs } from './rate-limit-wait';
import { retryAfterMs } from '../../llm/external-throttle';

const logger = createLogger('AgentTaskService');

/** 턴 루프가 들고 다니는 role 클라이언트 상태 — 폴백 시 client 가 교체된다. */
export interface AgentRoleState {
    client: LLMClient;
    /** 외부 provider 해석 여부 — tools 4xx 로컬 폴백 판단용 */
    external: boolean;
    /** 폴백은 작업당 1회 — true 면 더 이상 강등하지 않음 */
    fallbackDone: boolean;
    /** 내부 전용 정책으로 쓰지 않은 외부 모델 id — 감사 기록용(없으면 차단한 것이 없다) */
    blockedExternal?: string;
    /** 이미지 입력을 받지 못한다고 적힌 외부 모델이라 쓰지 않은 id — 감사 기록용(없으면 건너뛴 것이 없다) */
    skippedExternal?: string;
    /** 추론 수준(184) — 미지정은 'off'. 강등 상태는 이 실행 안에만 있다(thinking-downgrade). */
    thinkingLevel?: AgentTaskThinkingLevel;
    thinkingFailures?: number;
    thinkingDowngraded?: boolean;
    /** 외부 모델의 판정 범위(비밀 없음)·ID — 외부 도구 판정(하네스 P1)용. 내부로 전환하면 지운다 */
    toolScope?: ToolScopeBase;
    externalFullId?: string;
    /** enforce 정책이 도구 경로를 바꾼 실행만 완료 전에 실행 근거를 검사한다. */
    requireExecutionProof?: boolean;
    executedTool?: boolean;
    /** 산출 턴 안내를 대화에 넣었다 — 대화와 함께 체크포인트에 남는다(execution-proof) */
    deliverFirstTold?: boolean;
    /** observe 가 "enforce 였다면 내부 전환" 을 이미 기록했다 — 기록 중복만 막고 동작에는 쓰지 않는다(external-tool-routing) */
    observedSwitch?: boolean;
    /** 외부 모델을 못 쓰게 됐을 때의 전환 방식(config/role-model-fallback) — 미지정은 auto(종전: 묻지 않고 전환). 작업 시작 때 model-switch 가 정한다 */
    switchMode?: RoleModelFallbackMode;
    /** 예약·트리거로 만든 작업이라 auto 다 — 단계 기록 문구에만 쓴다 */
    switchUnattended?: boolean;
}

/**
 * 배정 외부 모델을 못 쓰게 됐고 전환 방식이 ask·never 다 — 턴 호출 밖(agent-task/model-switch)이 묻거나 멈춘다.
 * 던질 때 상태는 바꾸지 않는다(아직 외부 모델). 일시적 오류 재시도·외부 도구 판정 전환과는 무관하다.
 */
export class ModelSwitchRequired extends Error {
    constructor(
        public readonly info: { reason: ModelSwitchReason; status?: number; fromModel: string; mode: 'ask' | 'never' },
        public readonly cause?: unknown,
    ) {
        super(`role model unavailable: ${info.reason}`);
        this.name = 'ModelSwitchRequired';
    }
}

/**
 * PURE: 외부 모델 실패의 전환 사유 — 무응답이면 NO_RESPONSE, provider 오류 코드가 있으면 그 코드, 없으면 OpenAI 호환 분류(providers/openai-compat-errors).
 * 무응답을 잔액 소진으로 적지 않는다.
 */
export function modelSwitchReasonOf(err: unknown): ModelSwitchReason {
    if (err instanceof TurnCallIdle) return MODEL_SWITCH_NO_RESPONSE;
    if (err instanceof ProviderError) return err.code;
    return mapOpenAIError(err).code;
}

const thinkingInit = (level: AgentTaskThinkingLevel | undefined) => ({ thinkingLevel: level ?? 'off', thinkingFailures: 0, thinkingDowngraded: false }) as const;

/** 선택 필드를 채워 강등 모듈이 다루는 상태로 — 같은 객체를 변경하므로 호출자는 state 로 결과를 본다. */
export function runStateOf(state: AgentRoleState): ThinkingRunState {
    state.thinkingLevel ??= 'off';
    state.thinkingFailures ??= 0;
    state.thinkingDowngraded ??= false;
    return state as ThinkingRunState;
}

/**
 * PURE: 작업이 실제로 쓰는 agent 모델 — 해석한 모델(resolved) 또는 내부 기본 모델(내부 전용·이미지 미지원 외부 모델).
 * 작업 시작(initAgentRoleState)과 모델 대기 스윕의 작업 모델별 확인(하네스 A4)이 같은 규칙을 쓴다.
 * vision 은 명시적으로 false 일 때만 — 모르는 모델(undefined)은 종전대로 외부를 쓰고 4xx 폴백에 맡긴다.
 */
export function chooseAgentModel(p: { external: boolean; internalOnly?: boolean; hasImages?: boolean; vision?: boolean }): 'resolved' | 'internal_only' | 'no_vision' {
    if (!p.external) return 'resolved';
    if (p.internalOnly) return 'internal_only';
    if (p.hasImages && p.vision === false) return 'no_vision';
    return 'resolved';
}

/**
 * 'agent' role 해석 (사용자 매핑 → 전역 env → 로컬 default, fail-open).
 * explicitClient 가 주어지면(생성자 model 명시) 해석을 건너뛰고 그대로 사용.
 */
export async function initAgentRoleState(
    taskId: string,
    userId: string,
    explicitClient?: LLMClient,
    /** internalOnly: 내부 전용 실행(config/internal-only-policy) — 외부 제공자로 해석돼도 내부 모델을 쓴다 */
    /** hasImages: 입력에 이미지가 있다 — vision:false 로 적힌 외부 모델은 헛호출(400) 없이 내부 모델로 시작한다 */
    opts: { internalOnly?: boolean; thinkingLevel?: AgentTaskThinkingLevel; hasImages?: boolean } = {},
): Promise<AgentRoleState> {
    if (explicitClient) {
        return { client: explicitClient, external: false, fallbackDone: true, ...thinkingInit(opts.thinkingLevel) };
    }
    const resolved = await resolveRoleClientForUser('agent', userId);
    const external = resolved.providerId !== 'local-llm';
    const choice = chooseAgentModel({ external, internalOnly: opts.internalOnly, hasImages: opts.hasImages, vision: external ? knownExternalVision(resolved.providerId, resolved.modelId) : undefined });
    if (choice === 'internal_only') {
        // 내부 모델이 응답하지 못하면 작업은 실패한다 — 외부로 넘기는 경로는 없다(fallbackDone 으로 강등 로직도 닫는다).
        logger.info(`[AgentTask] ${taskId} 내부 전용 — 외부 모델 ${resolved.fullId} 대신 내부 모델 사용`);
        return { client: createClient({ model: getModelForRole('agent'), userId }), external: false, fallbackDone: true, blockedExternal: resolved.fullId, ...thinkingInit(opts.thinkingLevel) };
    }
    if (choice === 'no_vision') {
        logger.info(`[AgentTask] ${taskId} 외부 모델 ${resolved.fullId} 는 이미지 입력 미지원 — 내부 모델 사용`);
        return { client: createClient({ model: getModelForRole('agent'), userId }), external: false, fallbackDone: true, skippedExternal: resolved.fullId, ...thinkingInit(opts.thinkingLevel) };
    }
    if (resolved.degraded) {
        logger.warn(`[AgentTask] ${taskId} agent role 폴백: ${resolved.degraded}`);
    } else if (external) {
        logger.info(`[AgentTask] ${taskId} agent role 외부 모델 사용: ${resolved.fullId}`);
    }
    return {
        client: resolved.client, external, fallbackDone: false,
        ...(external ? { externalFullId: resolved.fullId, ...(resolved.toolScope ? { toolScope: resolved.toolScope } : {}) } : {}),
        ...thinkingInit(opts.thinkingLevel),
    };
}

/**
 * 외부 role 모델 → 내부 기본 모델 전환(작업당 1회) — 기존 4xx 강등과 외부 도구 판정(하네스 P1)이 함께 쓰는 단일 경로.
 * 전환 전에 fallbackDone 을 세우고 외부 상태를 지운다. 같은 taskId·대화·권한·남은 시간으로 이어 가며 하위 작업을 만들지 않는다.
 */
export function switchToInternal(state: AgentRoleState, p: { taskId: string; userId: string; status: string; route?: { reason: string; requirement: string; basis?: string } }): void {
    const from = state.externalFullId;
    const via = state.toolScope?.via;
    const to = getModelForRole('agent');
    state.fallbackDone = true;
    state.external = false;
    state.toolScope = undefined;
    state.externalFullId = undefined;
    state.client = createClient({ model: to, userId: p.userId });
    historyEvent('model_fallback', { taskId: p.taskId, status: p.status });
    if (p.route) {
        historyEvent('tool_route', { taskId: p.taskId, route: {
            path: 'agent', via, requested: from ?? 'external', served: `local-llm:${to}`, reason: p.route.reason, requirement: p.route.requirement,
            ...(p.route.basis && { basis: p.route.basis }), switches: 1, outcome: 'switched',
        } });
    }
}

/** 전환하면 쓰는 내부 기본 agent 모델의 fullId — 단계 기록·질문 카드·배정 저장이 같은 값을 쓴다. */
export function internalAgentFullId(): string {
    return `local-llm:${getModelForRole('agent')}`;
}

/**
 * 전환 결정(role-model-switch 2단계) — 외부 4xx 와 외부 무응답 소진이 지나는 한 단계. 외부 도구 판정의 전환(전송 경로 결정)은 지나지 않는다.
 * auto(미지정 포함)면 지금처럼 바로 전환하고 단계 기록 훅에 남긴다(호출자는 같은 턴을 다시 부른다).
 * ask·never 면 ModelSwitchRequired 를 던진다 — 묻기·멈추기는 턴 호출 밖(agent-task/model-switch)이 한다.
 */
function decideSwitch(
    state: AgentRoleState,
    p: { taskId: string; userId: string; onModelFallback?: (note: string) => void },
    f: { reason: ModelSwitchReason; status?: number; historyStatus: string; cause: unknown },
): void {
    const mode = state.switchMode ?? 'auto';
    const fromModel = state.externalFullId ?? 'external';
    if (mode !== 'auto') throw new ModelSwitchRequired({ reason: f.reason, ...(f.status !== undefined ? { status: f.status } : {}), fromModel, mode }, f.cause);
    switchToInternal(state, { taskId: p.taskId, userId: p.userId, status: f.historyStatus });
    const note = getModelSwitchedNote({ fromModel, toModel: internalAgentFullId(), reason: f.reason, how: state.switchUnattended ? 'unattended' : 'auto' });
    logger.warn(`[AgentTask] ${p.taskId} ${note}`);
    try { p.onModelFallback?.(note); } catch { /* 관측 실패 무시 */ }
}

/**
 * 일시적 LLM 오류 판별 — 노드 retry 정책의 재시도 대상.
 * ① HTTP 5xx·408·429 ② status 없는 연결류(connection/timeout/reset 등) 만 참.
 * 4xx(429 제외)·abort·그 외 도메인 오류는 거짓 — 재시도해도 결과가 같은 부류.
 */
export function isTransientLLMError(err: unknown): boolean {
    return modelFailure(err).retryable;
}

/** 모델 호출이 호출당 상한을 다시 시도한 뒤에도 넘겼다 — 작업은 timeout 으로 끝난다(turn-call 이 변환). */
export class TurnCallCapExceeded extends Error {
    constructor(public readonly capMs: number) {
        super(`LLM call exceeded per-call cap (${capMs}ms)`);
        this.name = 'TurnCallCapExceeded';
    }
}

/** 모델 서버가 정해진 시간 동안 아무 청크도 보내지 않았다 — 일시적 오류처럼 다시 시도한다(isTransientLLMError 가 문구로 판별하지 않게 표식을 둔다). */
export class TurnCallIdle extends Error {
    constructor(public readonly idleMs: number) {
        super(`${getTurnCallIdleNote(idleMs)}`);
        this.name = 'TurnCallIdle';
    }
}

/** 무응답 감시 기한 — 첫 청크(firstChunkMs)와 청크 사이(gapMs). 둘 중 하나라도 0 이하면 감시하지 않는다. */
type IdleLimits = { firstChunkMs: number; gapMs: number };

/**
 * PURE: 지금 상태의 호출에 걸 무응답 기한 — 내부 모델은 idle, 외부 모델은 청크 신호를 주는 클라이언트(LLMClient.reportsStreamChunks)일 때만
 * externalIdle. 없으면 null(감시 없음 — 종전처럼 비스트림, 호출 상한만). 신호를 주지 않는 외부 어댑터에 감시를 걸면 정상 응답도 끊긴다.
 */
export function idleLimitsFor(state: Pick<AgentRoleState, 'client' | 'external'>, p: { idle?: IdleLimits; externalIdle?: IdleLimits }): IdleLimits | null {
    const limits = !state.external ? p.idle : state.client.reportsStreamChunks === true ? p.externalIdle : undefined;
    return limits && limits.gapMs > 0 && limits.firstChunkMs > 0 ? limits : null;
}

/**
 * 무응답 감시 — 첫 청크는 firstChunkMs, 그 뒤로는 청크 사이 gapMs 안에 다음 청크가 와야 한다. 넘기면 signal 을 끊는다.
 * 호출당 상한(callTimeoutMs)은 정상적인 긴 생성을 끊지 않도록 길게 둘 수밖에 없어, 응답이 유실된 호출이 그 상한을 다 채웠다
 * (2026-10-05 실측: 모델 서버는 정상 완료, 응답만 유실 → 5분 뒤에야 재시도).
 */
function idleWatch(idle: IdleLimits): { signal: AbortSignal; onChunk: () => void; pause: () => void; rearm: () => void; stop: () => void; firedMs: () => number | null; chunks: () => number; maxGapMs: () => number } {
    const ac = new AbortController();
    let fired: number | null = null;
    let last: number | null = null;
    let maxGap = 0;
    let chunks = 0;
    const arm = (ms: number): NodeJS.Timeout => setTimeout(() => { fired = ms; ac.abort(); }, ms);
    let timer = arm(idle.firstChunkMs);
    return {
        signal: ac.signal,
        onChunk: () => {
            const now = Date.now();
            chunks++;
            if (last !== null) maxGap = Math.max(maxGap, now - last);
            last = now;
            clearTimeout(timer); if (fired === null) timer = arm(idle.gapMs);
        },
        // local-llm 슬롯 대기(#1656) — 대기에 들어가면 첫 청크 기한을 멈추고, 슬롯을 받으면 처음부터 다시 잰다(대기를 무응답으로 보지 않게)
        pause: () => { if (last === null && fired === null) clearTimeout(timer); },
        rearm: () => { if (last === null && fired === null) { clearTimeout(timer); timer = arm(idle.firstChunkMs); } },
        stop: () => clearTimeout(timer),
        firedMs: () => fired,
        chunks: () => chunks,
        maxGapMs: () => maxGap,
    };
}

/** 호출 상한 — AbortSignal.timeout 과 같되, local-llm 슬롯 대기 동안 멈췄다가 슬롯을 받으면 처음부터 다시 잰다(대기를 상한에 넣지 않게, #1656). */
function callCap(ms: number): { signal: AbortSignal; pause: () => void; rearm: () => void; stop: () => void } {
    const ac = new AbortController();
    const arm = (): NodeJS.Timeout => {
        const t = setTimeout(() => ac.abort(new DOMException('The operation was aborted due to timeout', 'TimeoutError')), ms);
        t.unref?.();
        return t;
    };
    let timer = arm();
    return {
        signal: ac.signal,
        pause: () => clearTimeout(timer),
        rearm: () => { if (!ac.signal.aborted) { clearTimeout(timer); timer = arm(); } },
        stop: () => clearTimeout(timer),
    };
}

/** abort 가능 대기 — 재시도 백오프 중 사용자 취소/예산 소진이 오면 즉시 중단. */
function abortableDelay(ms: number, signal: AbortSignal): Promise<void> {
    return new Promise((resolve, reject) => {
        if (signal.aborted) { reject(new Error('aborted during retry backoff')); return; }
        const timer = setTimeout(() => { signal.removeEventListener('abort', onAbort); resolve(); }, ms);
        const onAbort = (): void => { clearTimeout(timer); reject(new Error('aborted during retry backoff')); };
        signal.addEventListener('abort', onAbort, { once: true });
    });
}

/** 추론 실패 1회를 세고, 임계에 닿아 이번에 강등됐으면 안내를 남기고 true — 호출자는 같은 턴을 think:false 로 다시 부른다. */
function downgradeIfNeeded(state: AgentRoleState, p: { taskId: string; onThinkingDowngrade?: (note: string) => void }): boolean {
    const rs = runStateOf(state);
    if (!noteThinkingFailure(rs)) return false;
    const note = getThinkingDowngradeNote(rs.thinkingLevel, rs.thinkingFailures);
    logger.warn(`[AgentTask] ${p.taskId} ${note}`);
    try { p.onThinkingDowngrade?.(note); } catch { /* 관측 실패 무시 */ }
    return true;
}

/**
 * 턴 1회 chat 호출. reasoning OFF — qwen3.6 가 디자인/장문 작업에서 수만 토큰의
 * thinking 을 생성해 토큰 한도를 소진하고 deliverable 을 못 쓰는 폭주 차단.
 * 도구 루프의 단계별 reasoning 은 대화 구조 자체가 대신한다.
 * 184 부터는 작업의 추론 수준(thinkOptionFor)을 따르고, off 가 종전 동작이다.
 *
 * 외부 role 모델의 4xx(tools 미지원 등 — 예: NVIDIA 소형 모델 tools 400) 는 전환 결정(decideSwitch)을 지난다 —
 * auto 면 로컬 default 로 1회 강등 후 같은 턴을 재시도하고(state.client 교체), ask·never 면 ModelSwitchRequired 를 던진다.
 * 무응답 감시(externalIdle)에 걸린 외부 호출은 TURN_EXTERNAL_IDLE_RETRY_MAX 회 다시 시도한 뒤 같은 결정을 지난다.
 * 호출 한도(429)는 기다리면 풀릴 수 있어 TURN_RATE_LIMIT_WAIT_* 만큼 기다린 뒤에도 안 풀릴 때만 결정한다(잔액·월 한도 소진은 바로 — rate-limit-wait).
 *
 * 일시적 오류(isTransientLLMError)는 지수 백오프로 TURN_RETRY_MAX 회 재시도 —
 * 후향 실측(failed 20건 중 6~7건이 timeout/connection 류)에 근거한 노드 retry 정책.
 * signal abort(사용자 취소·예산 소진)는 재시도하지 않는다. 그 외 에러는 기존 경로대로 throw.
 *
 * 짧은 재시도가 소진되면 더 긴 간격으로 몇 번 더 기다린다(turn-recovery) — 모델 서버 재기동처럼 수십 초 걸리는
 * 장애를 넘기기 위함. 호출자가 남은 예산(recoveryBudgetMs)을 준 경우에만, 그 예산 안에서만 기다린다.
 */
export async function chatTurnWithRoleFallback(
    state: AgentRoleState,
    p: {
        conversation: ChatMessage[];
        tools: ToolDefinition[];
        signal: AbortSignal;
        taskId: string;
        userId: string;
        /** 재시도 발생 시 관측 훅(스텝 기록용) — 동기 호출, 실패해도 재시도를 막지 않을 것 */
        onRetry?: (info: { attempt: number; maxAttempts: number; error: string }) => void;
        /** 스트리밍 토큰 훅 — 호출이 중간에 끊겨도(시간 예산 abort) 부분 본문을 건지기 위한 관측 경로. */
        onToken?: (token: string) => void;
        /** 답을 받다가 끝나지 못한 시도마다 한 번 — 쓴 토큰을 예산에 넣으라고 알린다. false 를 돌려주면(예산 소진) 다시 부르지 않고 토큰 상한으로 끝낸다 */
        onCutAttempt?: (cut: CutAttempt) => boolean;
        /** 호출 한 번의 상한(ms) — 넘으면 그 시도만 끊고 TURN_CALL_TIMEOUT_RETRY_MAX 회 다시 시도한다. 미지정·0 이면 p.signal 만 쓴다. */
        callTimeoutMs?: number;
        /** 무응답 감시(ms) — 주면 내부 모델 호출을 스트리밍으로 바꿔 청크가 끊긴 호출을 일찍 끊고 다시 시도한다. */
        idle?: IdleLimits;
        /** 외부 모델용 무응답 감시(ms) — 청크 신호를 주는 외부 클라이언트에만 건다(idleLimitsFor). 추론 모델의 늦은 첫 청크 때문에 내부와 따로 받는다. */
        externalIdle?: IdleLimits;
        /** 외부 모델을 못 써(4xx·무응답) 전환 결정이 auto 로 내부 기본 모델에 넘어갔을 때 단계 기록으로 남길 훅 — 작업당 한 번. */
        onModelFallback?: (note: string) => void;
        /** 이 호출을 시작할 때 남은 작업 시간 예산(ms) — 주면 짧은 재시도 소진 뒤 이 예산 안에서 더 기다린다. */
        recoveryBudgetMs?: number;
        /** 추론 강등(184) 때 단계 기록으로 남길 훅 — 한 실행에 한 번만 불린다. */
        onThinkingDowngrade?: (note: string) => void;
        /** 이 턴에서 모델이 도구를 반드시 불러야 하는가(외부 하네스 P1) — 미지정이면 도구가 있으면 optional */
        toolRequirement?: ToolRequirement;
        /** toolRequirement 의 구조화 근거(external-tool-routing#agentToolRequirementOf) — 이력에만 쓴다 */
        toolRequirementBasis?: AgentRequirementBasis;
    },
): Promise<Awaited<ReturnType<LLMClient['chat']>>> {
    // 외부 도구 판정(하네스 P1, 기본 off) — 전송 방식이 정해지는 시점(이 호출의 도구·스트리밍)에 만든다.
    // 무응답 감시가 걸리면 도구 턴도 스트리밍으로 보낸다 — 판정 근거 범위(stream)가 실제 전송과 같아야 비스트림 근거와 섞이지 않는다.
    const route = createAgentToolRoute(state, { tools: p.tools, requirement: p.toolRequirement, basis: p.toolRequirementBasis, stream: !!p.onToken || idleLimitsFor(state, p) !== null, taskId: p.taskId });
    /** 판정 결과 처리 — true 면 같은 턴을 다시 부른다. 중단은 던진다 */
    const apply = (action: AgentRouteAction, status: string): boolean => {
        if (!action) return false;
        if (action.kind === 'blocked') throw action.error;
        // 도구 없이 다시 묻는 경우도 포함한다. 인자 오류 안내가 저널에 있어도 실행 근거는 아니다.
        if (route.basis === 'first_action' || route.basis === 'pending_plan' || route.basis === 'tool_history') {
            state.requireExecutionProof = true;
        }
        if (action.kind === 'switch') {
            logger.warn(`[AgentTask] ${p.taskId} 외부 모델 ${state.externalFullId} 도구 경로(${action.reason}) — 내부 모델로 전환`);
            switchToInternal(state, { taskId: p.taskId, userId: p.userId, status, route: { reason: action.reason, requirement: route.requirement, basis: route.basis } });
        }
        return true;
    };
    // openai SDK 요청 타임아웃을 task 총 예산에 맞춰 늘린다(파생 클라이언트, baseUrl/model 유지).
    // 기본 LLM_TIMEOUT(120s)은 채팅용이라, 리포트·디자인 등 장문 생성 턴이 단일 요청에서 120s 를
    // 넘기면 "Request timed out" 으로 task 가 죽는다. 실제 한계는 p.signal(잔여 예산)이 governor.
    // SDK 요청 타임아웃 상한은 최대 예산(예약)에 맞춘다 — 실제 한계는 p.signal(잔여 예산)이 governor.
    // 원장 귀속(F25): 비용 행에 작업 id 를 실어 작업 단위로 모을 수 있게 한다. 로컬 토큰은 costContext 로,
    // 외부 role 모델(resolver 의 onUsage 가 `role:agent` 로 기록)은 비용 귀속 문맥으로 같은 id 가 붙는다.
    // 무응답 감시는 스트리밍이어야 청크를 볼 수 있다 — 호출자가 토큰 훅을 주지 않았으면 빈 훅으로 스트리밍만 켠다.
    // local-llm 슬롯 대기(LOCAL_LLM_MAX_CONCURRENT>0)는 모델 무응답이 아니다 — 대기 동안 첫 청크 감시·호출 상한을 멈추고 슬롯을 받으면 다시 건다(#1656).
    // SDK 재시도 0: 일시 오류 재시도는 아래 루프(TURN_RETRY_MAX + 복구 대기) 한 층만 — 서브에이전트·model-wait 와 같다.
    // AGENT_TASK_TURN_RETRY_MAX=0 이면 일시 오류 재시도는 복구 대기만 남는다.
    const call = (signal: AbortSignal, onChunk?: () => void, slot?: { onSlotWait: () => void; onSlotAcquired: () => void }) => runWithCostSession(p.taskId, () => state.client
        .derive({ timeout: AGENT_TASK_LIMITS.SCHEDULE_TOTAL_TIMEOUT_MS, maxRetries: 0, costContext: { feature: 'agent_task', sessionId: p.taskId } })
        .chat(p.conversation, undefined, p.onToken ?? (onChunk ? () => { /* 스트리밍 강제 */ } : undefined), {
            tools: route.tools(), signal, think: thinkOptionFor(runStateOf(state)), requestClass: 'agent_turn', ...(onChunk && { onChunk }),
            ...slot,
        }));
    const maxRetries = Math.max(0, AGENT_TASK_LIMITS.TURN_RETRY_MAX);
    const externalIdleRetryMax = Math.max(0, AGENT_TASK_LIMITS.TURN_EXTERNAL_IDLE_RETRY_MAX);
    let attempt = 0;
    let idleRetries = 0;
    let capRetries = 0;
    let recoveryCycles = 0;
    let rateLimitWaits = 0;
    const startedAt = Date.now();
    for (;;) {
        // 확인된 미지원은 보내기 전에(하네스 P1). 전환한 뒤의 호출도 같은 p.signal(남은 예산) 안에서만 돈다
        if (apply(route.beforeCall(), 'tool_unsupported')) continue;
        // 시도마다 상한을 새로 건다 — 멈춘 호출 하나가 남은 예산 전부를 태우지 못하게 한다.
        // 기한은 시도마다 지금 상태로 고른다(내부 전환 뒤에는 내부 기한). 외부 모델 클라이언트 중 청크 신호를 주지 않는 구현에는 걸지 않는다.
        const limits = idleLimitsFor(state, p);
        const watch = limits ? idleWatch(limits) : null;
        // 무응답 감시가 멈춘 호출을 잡으므로 그때는 호출 상한을 걸지 않는다 — 청크가 오는 긴 생성을 상한이 끊지 않게
        // (2026-10-05 실측: 5,145토큰 파일 쓰기 호출이 290초로 상한 300초에 닿았다). 길이는 출력 토큰 상한과 작업 시간 예산(p.signal)이 막는다.
        const capCtl = !watch && p.callTimeoutMs && p.callTimeoutMs > 0 ? callCap(p.callTimeoutMs) : null;
        const cap = capCtl?.signal ?? null;
        const signals = [p.signal, ...(cap ? [cap] : []), ...(watch ? [watch.signal] : [])];
        const slot = watch || capCtl
            ? { onSlotWait: () => { watch?.pause(); capCtl?.pause(); }, onSlotAcquired: () => { watch?.rearm(); capCtl?.rearm(); } }
            : undefined;
        let chatErr: unknown;
        let cutAnswer: Parameters<typeof cutAttemptOf>[0];
        try {
            // 감시·상한·예산이 도중에 끊은 답은 던져서 아래의 재시도·시간 초과 처리로 보낸다
            const out = rejectCutAnswer(await call(signals.length > 1 ? AbortSignal.any(signals) : p.signal, watch?.onChunk, slot), (cut) => { cutAnswer = cut; });
            // 끊기지는 않았지만 기한의 절반을 넘긴 간격 — 기한(AGENT_TASK_TURN_STREAM_IDLE_MS)을 조정할 근거로 남긴다.
            if (watch && limits && watch.maxGapMs() > limits.gapMs / 2) logger.warn(`[AgentTask] ${p.taskId} 청크 간격 ${watch.maxGapMs()}ms — 무응답 기한 ${limits.gapMs}ms 의 절반 초과${state.external ? ' (외부)' : ''}`);
            // 외부 필수 턴의 확정된 빈 stop 은 내부로 한 번 전환해 같은 턴을 다시(하네스 P1 — enforce + EXTERNAL_EMPTY_FALLBACK)
            if (apply(route.onResult(out), 'empty_tool_turn')) continue;
            // 성공 처리(연속 실패 수 되돌리기)는 서비스가 본문·도구 호출이 있는 턴에서만 한다 — 빈 본문 응답도 여기로 온다.
            return out;
        } catch (err) {
            chatErr = err;
        } finally {
            watch?.stop();
            capCtl?.stop();
        }
        {
            // 받다가 끊긴 답의 사용량은 오지 않는다 — 다시 묻는 동안 쓴 토큰이 예산 밖에 쌓이지 않게 여기서 알린다
            const cut = cutAttemptOf(cutAnswer ?? { content: receivedTextOf(chatErr) }, watch?.chunks() ?? 0);
            if (cut && p.onCutAttempt?.(cut) === false && !p.signal.aborted) throw new AgentTaskAbort('token_limit');
            const idleMs = watch?.firedMs() ?? null;
            if (idleMs !== null && !p.signal.aborted && !cap?.aborted) {
                chatErr = new TurnCallIdle(idleMs);
                // 감시가 켜진 턴에는 호출 상한이 없다 — 무응답 감시 발동도 추론 실패로 센다. 임계 전이면 아래 재시도 경로로 간다.
                // 전환 결정으로 갈 외부 모델의 무응답은 세지 않는다 — 강등이 재시도를 세지 않고 같은 턴을 또 불러 결정이 늦어진다(role-model-switch 2단계).
                if (!(state.external && !state.fallbackDone) && downgradeIfNeeded(state, p)) continue;
            }
            if (cap?.aborted && !p.signal.aborted) {
                // 추론을 켠 호출의 상한 초과 — 연속 실패로 세고, 임계에 닿으면 이번 실행만 추론을 끄고 같은 턴을 다시 부른다(강등은 cap 재시도 횟수를 쓰지 않는다).
                if (downgradeIfNeeded(state, p)) continue;
                if (capRetries >= Math.max(0, AGENT_TASK_LIMITS.TURN_CALL_TIMEOUT_RETRY_MAX)) throw new TurnCallCapExceeded(p.callTimeoutMs!);
                capRetries++;
                const note = `호출 상한(${Math.round(p.callTimeoutMs! / 1000)}초) 초과 — 다시 시도`;
                logger.warn(`[AgentTask] ${p.taskId} ${note} ${capRetries}/${AGENT_TASK_LIMITS.TURN_CALL_TIMEOUT_RETRY_MAX}`);
                try { p.onRetry?.({ attempt: capRetries, maxAttempts: AGENT_TASK_LIMITS.TURN_CALL_TIMEOUT_RETRY_MAX, error: note }); } catch { /* 관측 실패 무시 */ }
                continue;
            }
            const { status, kind } = modelFailure(chatErr);
            if (p.signal.aborted || kind === 'cancelled') throw chatErr;
            // 공급자가 밝힌 자동 도구 선택 거절 — 일반 재시도·기존 4xx 강등보다 먼저(하네스 P1). 일반 400 은 여기서 아무것도 하지 않는다
            if (state.toolScope?.via === 'gateway' && (status === 401 || (chatErr as { code?: string })?.code === 'gateway_auth_failed')) throw chatErr;
            if (apply(route.onError(chatErr), kind)) continue;
            const msg = chatErr instanceof Error ? chatErr.message : String(chatErr);
            // 외부 role 모델 401~499 → 전환 결정(작업당 1회 전환) — auto 면 로컬 강등 후 즉시 같은 턴 재호출, ask·never 면 밖에서 묻거나 멈춘다.
            // continue 라 강등 후의 일시적 오류도 아래 재시도 대상이 된다.
            if (state.external && !state.fallbackDone
                && canFallback(status) && status < 500) {
                // 호출 한도(429)는 기다리면 풀릴 수 있다 — 정해진 만큼 기다려 같은 모델로 다시 부르고, 그래도 안 풀릴 때만 결정(agent-task/rate-limit-wait)
                // 대기 합계는 이 턴 호출 시작부터 잰다 — 스로틀 프록시가 429 를 넘기기 전에 쓴 재시도 시간도 들어간다(겹쳐 쌓이지 않게)
                if (status === 429) {
                    const waitMs = rateLimitWaitMs(chatErr, { waits: rateLimitWaits, elapsedMs: Date.now() - startedAt,
                        ...(p.recoveryBudgetMs === undefined ? {} : { budgetLeftMs: p.recoveryBudgetMs - (Date.now() - startedAt) }) });
                    if (waitMs !== null) {
                        rateLimitWaits++;
                        const note = getRateLimitWaitNote({ fromModel: state.externalFullId ?? 'external', waitMs, retryAfter: retryAfterMs(chatErr) !== undefined });
                        logger.warn(`[AgentTask] ${p.taskId} ${note} ${rateLimitWaits}/${AGENT_TASK_LIMITS.TURN_RATE_LIMIT_WAIT_MAX}: ${msg}`);
                        try { p.onRetry?.({ attempt: rateLimitWaits, maxAttempts: AGENT_TASK_LIMITS.TURN_RATE_LIMIT_WAIT_MAX, error: note }); } catch { /* 관측 실패 무시 */ }
                        await abortableDelay(waitMs, p.signal);
                        continue;
                    }
                }
                logger.warn(`[AgentTask] ${p.taskId} 외부 role 모델 ${status} — 전환 결정: ${msg}`);
                decideSwitch(state, p, { reason: modelSwitchReasonOf(chatErr), status, historyStatus: kind, cause: chatErr });
                continue;
            }
            if (p.signal.aborted || !(chatErr instanceof TurnCallIdle || isTransientLLMError(chatErr))) throw chatErr;
            // 외부 모델 무응답 — 일반 재시도(TURN_RETRY_MAX)를 다 쓰면 결정까지 첫 청크 기한 × 3 이 걸렸다. 짧은 재시도 TURN_EXTERNAL_IDLE_RETRY_MAX 회 뒤
            // 전환 결정으로 간다(운영 2026-12-18: 외부 무응답 16분 뒤 실패 → #2643 → role-model-switch 2단계). 새 모델의 짧은 재시도는 처음부터 센다.
            const extIdle = chatErr instanceof TurnCallIdle && state.external && !state.fallbackDone;
            const retryMax = extIdle ? externalIdleRetryMax : maxRetries;
            if ((extIdle ? idleRetries : attempt) >= retryMax) {
                if (extIdle) {
                    decideSwitch(state, p, { reason: MODEL_SWITCH_NO_RESPONSE, historyStatus: 'no_response', cause: chatErr });
                    attempt = 0;
                    idleRetries = 0;
                    continue;
                }
                const waitMs = recoveryWaitMs(recoveryCycles + 1,
                    p.recoveryBudgetMs === undefined ? undefined : p.recoveryBudgetMs - (Date.now() - startedAt));
                if (waitMs === null) throw chatErr;
                recoveryCycles++;
                logger.warn(`[AgentTask] ${p.taskId} 재시도 소진 — ${waitMs}ms 기다린 뒤 다시 시도 ${recoveryCycles}/${AGENT_TASK_TURN_LOOP.RECOVERY_WAIT_MAX_CYCLES}: ${msg}`);
                try { p.onRetry?.({ attempt: recoveryCycles, maxAttempts: AGENT_TASK_TURN_LOOP.RECOVERY_WAIT_MAX_CYCLES, error: getRecoveryWaitNote(msg, waitMs) }); } catch { /* 관측 실패 무시 */ }
                await abortableDelay(waitMs, p.signal);
                continue;
            }
            historyEvent('model_retry', { taskId: p.taskId, status: kind });
            const tried = extIdle ? ++idleRetries : ++attempt;
            const delayMs = AGENT_TASK_LIMITS.TURN_RETRY_BACKOFF_MS * 2 ** (tried - 1);
            logger.warn(`[AgentTask] ${p.taskId} 일시적 LLM 오류 — ${delayMs}ms 후 재시도 ${tried}/${retryMax}: ${msg}`);
            try { p.onRetry?.({ attempt: tried, maxAttempts: retryMax, error: msg }); } catch { /* 관측 실패 무시 */ }
            await abortableDelay(delayMs, p.signal);
        }
    }
}

/** 모델 서버 쪽 사정으로 호출이 끝내 실패했는가 — 재시도 대상 오류(isTransientLLMError)이거나 청크가 끊긴 호출. 예산·취소 중단은 아니다. */
export function isModelOutageError(err: unknown): boolean {
    return err instanceof TurnCallIdle || isTransientLLMError(err);
}

/** 'judge' role 별도 해석 — agent 실행 모델과 판정 모델을 분리 배정 가능. */
export async function judgeClientFor(userId: string, opts: { internalOnly?: boolean } = {}): Promise<LLMClient> {
    return (await judgeClientsFor(userId, opts)).client;
}

/**
 * 판정 클라이언트와 내부 대체(하네스 V1) — 배정된 판정 모델이 외부면, 호출이 실패했을 때 한 번 다시 물을 내부 판정 모델도 준다
 * (12-03 판정 403 세 건이 판정 불가로 남았다). 내부 모델이거나 내부 전용 실행이면 대체가 없다.
 */
export async function judgeClientsFor(userId: string, opts: { internalOnly?: boolean } = {}): Promise<{ client: LLMClient; label: string; internalFallback?: () => LLMClient }> {
    const resolved = await resolveRoleClientForUser('judge', userId);
    const internal = (): LLMClient => createClient({ model: getModelForRole('judge'), userId });
    // 내부 전용 실행은 판정에도 외부 모델을 쓰지 않는다 — 판정 입력에 작업 결과(사용자 PC 의 자료)가 들어간다.
    if (opts.internalOnly && resolved.providerId !== 'local-llm') return { client: internal(), label: `local-llm:${getModelForRole('judge')}` };
    if (resolved.providerId === 'local-llm') return { client: resolved.client, label: resolved.fullId };
    return { client: resolved.client, label: resolved.fullId, internalFallback: internal };
}

/** 생성자 기본 클라이언트 — model 미지정 시 'agent' role 전역 티어. */
export function defaultAgentClient(model?: string): LLMClient {
    return createClient({ model: model || getModelForRole('agent') });
}
