/**
 * 역할 모델 전환 결정 — 턴 호출 밖 (설계 role-model-switch-approval 2단계, 2026-12-18).
 *
 * 배정한 외부 agent 모델이 4xx 를 돌려주거나 무응답이 재시도까지 이어지면 role-client 의 전환 결정(decideSwitch)이
 * auto 는 그 자리에서 전환하고, ask·never 는 ModelSwitchRequired 를 던진다. 여기서는 그것을 받아
 *   - never: 사유를 단계 기록에 남기고 role_model_switch_refused 로 실패한다.
 *   - ask:   질문형 승인 `model_switch`(선택지 넷)를 내고 기다린다 — 기존 질문 대기(승인 레지스트리)를 그대로 쓴다.
 *            답이 오면 전환·다시 시도·중단을 적용해 **같은 턴을 다시 부른다**. 기다리다 주차가 되면(parked) 이 턴 앞의
 *            체크포인트를 남기고 주차한다(모델 대기 주차와 같은 재개 지점 — 모델 호출 전에 멈춘 턴은 처음부터 다시 부른다).
 *            재개된 실행은 모델을 다시 부르기 전에 주차 중 받은 답을 먼저 적용한다(applyCarriedModelSwitch) — 무응답 모델을
 *            다시 기다리지 않는다.
 * 대기 시간은 작업 시간 예산에서 뺀다(승인 대기와 같은 pause-aware). 전환은 같은 작업·대화·권한으로 이어 가며 하위 작업을 만들지 않는다.
 *
 * @module services/agent-task/model-switch
 */
import { getPool } from '../../data/models/unified-database';
import { AgentTaskApprovalRepository } from '../../data/repositories/agent-task-approval-repository';
import { AgentTaskRepository } from '../../data/repositories/agent-task-repository';
import { UserRepository } from '../../data/repositories/user-repository';
import { getConfig } from '../../config/env';
import { AGENT_TASK_LIMITS } from '../../config/runtime-limits';
import { ROLE_SLOT } from '../../config/model-slots';
import {
    MODEL_SWITCH_CHOICES, MODEL_SWITCH_QUESTION_TOOL, MODEL_SWITCH_UNKNOWN_REASON, ROLE_MODEL_FALLBACK_PREFERENCE_KEY, ROLE_MODEL_SWITCH_REFUSED_ERROR,
    ROLE_MODEL_SWITCH_STOPPED_ERROR, modelSwitchChoicesFor, resolveRoleModelFallbackMode, unattendedOriginOf,
    type AgentTaskUnattendedOrigin, type ModelSwitchChoice, type ModelSwitchReason, type RoleModelFallbackMode,
} from '../../config/role-model-fallback';
import {
    MODEL_SWITCH_CHOICE_LABELS, getModelSwitchAskedNote, getModelSwitchQuestion, getModelSwitchResumedNote, getModelSwitchRetryNote,
    getModelSwitchStoppedNote, getModelSwitchedNote,
} from '../../prompts/agent-task-model-switch';
import { getApprovalRegistry } from '../task-sandbox/approval-gate';
import { resolveFixedChoiceAnswer } from '../task-sandbox/fixed-choice-answer';
import { resolveEffectivePolicy } from '../org/effective-policy';
import { createLogger } from '../../utils/logger';
import { ModelSwitchRequired, internalAgentFullId, switchToInternal, type AgentRoleState } from './role-client';
import { writeTurnCheckpoint } from './turn-reentry';
import { AgentTaskAbort, AgentTaskParked } from './types';
import type { ExecutionProof } from './execution-proof';
import type { TaskRuntime } from '../task-sandbox/runtime';

const logger = createLogger('AgentTaskModelSwitch');

/** 단계 기록 종류 — 전환 자체는 종전과 같은 model_fallback, 질문·다시 시도·멈춤은 model_switch. */
const STEP_SWITCHED = 'model_fallback';
const STEP_SWITCH = 'model_switch';

/** 이 질문이 다루는 역할 — 1차는 agent(작업의 주 모델)만. 서브에이전트는 같은 클라이언트를 따른다(AgentTaskService). */
const SWITCH_ROLE = 'agent';

type Note = (stepType: string, note: string) => void;

/**
 * 작업 시작 때 전환 방식을 정해 역할 상태에 싣는다 — 외부 모델로 시작하는 작업만. 예약·트리거(무인)면 설정과 무관하게 auto.
 * 사용자 설정·조직 하한을 읽지 못하면 관리자 기본값(fail-open — 설정 조회 장애가 작업을 막지 않는다).
 */
export async function prepareModelSwitch(state: AgentRoleState, p: { taskId: string; userId: string; unattendedOrigin?: AgentTaskUnattendedOrigin }): Promise<void> {
    if (!state.external || state.fallbackDone) return; // 내부 모델 작업은 아무것도 읽지 않는다(동작 불변)
    // 예약은 무인 표시(승인 레지스트리)도 단다 — 둘 중 하나면 무인
    const unattended = !!p.unattendedOrigin || getApprovalRegistry().isUnattended(p.taskId);
    state.switchUnattended = unattended;
    let user: unknown;
    let orgMin: unknown;
    if (!unattended) {
        try { user = (await new UserRepository(getPool()).getPreferences(p.userId))[ROLE_MODEL_FALLBACK_PREFERENCE_KEY]; } catch (e) {
            logger.warn(`[${p.taskId}] 전환 방식 사용자 설정 조회 실패 — 기본값 사용: ${e instanceof Error ? e.message : e}`);
        }
        try { orgMin = (await resolveEffectivePolicy(p.userId)).roleModelFallbackMin; } catch { /* resolveEffectivePolicy 는 fail-open 이지만 방어 */ }
    }
    state.switchMode = resolveRoleModelFallbackMode({ unattended, user, systemDefault: getConfig().roleModelFallbackDefault, orgMin });
}

/**
 * 설정 화면용 — 사용자가 고르지 않았을 때 쓰일 방식(관리자 기본값과 조직 하한 중 엄격한 쪽)과 조직 하한(없으면 null).
 * 조직 하한을 읽지 못하면 하한 없음으로 보인다(resolveEffectivePolicy 의 fail-open 과 같다).
 */
export async function describeRoleModelFallback(userId: string): Promise<{ default: RoleModelFallbackMode; orgMin: RoleModelFallbackMode | null }> {
    let orgMin: RoleModelFallbackMode | undefined;
    try { orgMin = (await resolveEffectivePolicy(userId)).roleModelFallbackMin; } catch { /* fail-open */ }
    return {
        default: resolveRoleModelFallbackMode({ unattended: false, systemDefault: getConfig().roleModelFallbackDefault, orgMin }),
        orgMin: orgMin ?? null,
    };
}

/** 턴 호출 밖에서 쓰는 것 — AgentTaskService 가 채운다. */
export interface ModelSwitchContext {
    state: AgentRoleState;
    taskId: string;
    userId: string;
    /** 작업 취소 신호 — 호출 예산 신호가 아니다(질문 대기는 예산에 넣지 않는다). */
    signal: AbortSignal;
    /** 질문 대기 상한(ask_human 과 같은 승인 대기 시간). */
    approvalTimeoutMs: number;
    onNote: Note;
    /** 질문이 대기에 들어감 — paused + 알림(승인 대기와 같은 발행, agent-task/approval-pending 의 buildSubagentApprovalHooks). */
    onApprovalPending: (toolName: string) => void;
    /** 기다리던 답이 왔다 — running 으로 되돌린다. */
    onApprovalDecided: () => void;
    /** 대기한 시간 — 작업 시간 예산에서 뺀다. */
    onWaited: (ms: number) => void;
    /** 답을 기다리다 주차로 넘어간다 — 마친 턴까지의 체크포인트·표식을 남기고 AgentTaskParked 를 던진다(parkForModelSwitch). */
    park: (completedTurn: number) => Promise<never>;
}

/**
 * 실행 시작(첫 모델 호출 전) — 전환 방식을 정하고, 재개면 주차 중 받은·앞서 쓴 답을 먼저 적용한다. 턴마다 callTurnWithModelSwitch 에 줄 맥락을 돌려준다.
 * 무인 출처는 실행 입력(예약 실행기·트리거) → 작업 행(agent_tasks.unattended_origin, 233 — 주차·부팅 복구·이어가기 재개) 순.
 */
export async function startModelSwitch(c: ModelSwitchContext & {
    unattendedOrigin?: AgentTaskUnattendedOrigin | undefined;
    /** 작업 행의 무인 출처 — NULL·알 수 없는 값은 사람이 만든 작업 */
    storedOrigin?: string | null | undefined;
    resume: boolean;
}): Promise<ModelSwitchContext> {
    const { unattendedOrigin: given, storedOrigin, resume, ...ctx } = c;
    const unattendedOrigin = given ?? unattendedOriginOf(storedOrigin);
    await prepareModelSwitch(ctx.state, { taskId: ctx.taskId, userId: ctx.userId, ...(unattendedOrigin ? { unattendedOrigin } : {}) });
    if (resume) await applyCarriedModelSwitch(ctx.state, { taskId: ctx.taskId, userId: ctx.userId, onNote: ctx.onNote });
    return ctx;
}

/**
 * 턴 호출을 전환 결정과 함께 부른다 — ModelSwitchRequired 가 오면 묻거나(ask) 멈추고(never), 답에 따라 상태를 바꾼 뒤
 * 같은 호출을 다시 부른다. call 은 부를 때마다 남은 시간 예산을 새로 계산해야 한다(대기 시간이 빠진다).
 * completedTurn 은 주차할 때 남길 체크포인트의 마친 턴(이 턴의 바로 앞) — 재개는 이 턴부터 다시 부른다.
 */
export async function callTurnWithModelSwitch<T>(call: () => Promise<T>, c: ModelSwitchContext, completedTurn: number): Promise<T> {
    for (;;) {
        try {
            return await call();
        } catch (e) {
            if (!(e instanceof ModelSwitchRequired)) throw e;
            const { reason, fromModel } = e.info;
            if (e.info.mode === 'never') stop(c.onNote, { fromModel, reason, cause: 'never' });
            const choice = await askModelSwitch(e, c, completedTurn);
            await applyModelSwitchChoice(c.state, choice, { taskId: c.taskId, userId: c.userId, fromModel, reason, onNote: c.onNote });
        }
    }
}

/** 사유를 단계 기록에 남기고 멈춘다 — never 는 refused, 나머지는 stopped. */
function stop(onNote: Note, p: { fromModel: string; reason: ModelSwitchReason; cause: 'never' | 'abort' | 'rejected' | 'timeout' }): never {
    onNote(STEP_SWITCH, getModelSwitchStoppedNote(p));
    throw new Error(p.cause === 'never' ? ROLE_MODEL_SWITCH_REFUSED_ERROR : ROLE_MODEL_SWITCH_STOPPED_ERROR);
}

/** PURE: 질문 인자 — 승인함·채팅 카드·작업 상세가 구조(역할·모델·사유·선택지 id)를 그리고, 구조를 모르는 클라이언트는 question 줄글을 쓴다. */
export function buildModelSwitchArgs(p: { fromModel: string; toModel: string; reason: ModelSwitchReason; status?: number; choices: readonly ModelSwitchChoice[] }): Record<string, unknown> {
    return {
        question: getModelSwitchQuestion({ role: SWITCH_ROLE, ...p }),
        role: SWITCH_ROLE,
        fromModel: p.fromModel,
        toModel: p.toModel,
        reason: p.reason,
        ...(p.status !== undefined ? { status: p.status } : {}),
        answerChoices: [...p.choices],
        answerChoiceLabels: Object.fromEntries(p.choices.map((c) => [c, MODEL_SWITCH_CHOICE_LABELS[c]])),
    };
}

/** 묻고 답을 받는다 — 주차면 park(던짐), 취소면 AgentTaskAbort, 거절·만료면 멈춤. 알아보지 못한 답은 중단으로 본다(동의 없이 바꾸지 않는다). */
async function askModelSwitch(e: ModelSwitchRequired, c: ModelSwitchContext, completedTurn: number): Promise<ModelSwitchChoice> {
    const { reason, fromModel, status } = e.info;
    const asked = await new AgentTaskApprovalRepository(getPool()).countConcludedForTaskTool(c.taskId, MODEL_SWITCH_QUESTION_TOOL).catch(() => 0);
    const args = buildModelSwitchArgs({ fromModel, toModel: internalAgentFullId(), reason, status, choices: modelSwitchChoicesFor(asked, AGENT_TASK_LIMITS.MODEL_SWITCH_ASK_MAX) });
    c.onNote(STEP_SWITCH, getModelSwitchAskedNote(fromModel, reason));
    logger.info(`[${c.taskId}] 역할 모델 전환 질문(${reason}, ${asked + 1}번째): ${fromModel}`);
    const r = await getApprovalRegistry().request(
        { taskId: c.taskId, userId: c.userId, toolName: MODEL_SWITCH_QUESTION_TOOL, args },
        { timeoutMs: c.approvalTimeoutMs, signal: c.signal, onPending: () => c.onApprovalPending(MODEL_SWITCH_QUESTION_TOOL), parkable: true },
    );
    c.onWaited(r.waitedMs);
    if (r.reason === 'parked') return c.park(completedTurn);
    if (r.reason === 'abort') throw new AgentTaskAbort('aborted');
    c.onApprovalDecided();
    if (r.decision !== 'approved') stop(c.onNote, { fromModel, reason, cause: r.reason === 'timeout' ? 'timeout' : 'rejected' });
    await r.consume?.().catch(() => { /* 소비 표시 실패 — 이어받기 경계가 막는다 */ });
    return toChoice(r.text, args);
}

/**
 * 승인된 답 → 선택지. 글 없이 승인(구조를 모르는 클라이언트의 '승인' 버튼)은 질문("로컬 모델로 바꿔 계속할까요?")에 대한 '예' — 이번만 로컬로.
 * 알아보지 못한 글은 중단(동의 없이 바꾸지 않는다). 답변 라우트가 이미 선택지로만 받으므로 저장된 답은 보통 id 다.
 */
const toChoice = (text: string | null | undefined, args: Record<string, unknown> | null | undefined): ModelSwitchChoice => {
    if (!text?.trim()) return 'local_once';
    const id = resolveFixedChoiceAnswer(text, args);
    return (MODEL_SWITCH_CHOICES as readonly string[]).includes(id ?? '') ? id as ModelSwitchChoice : 'abort';
};

/** 답 적용 — 전환(이 작업만·앞으로도)·다시 시도(상태 그대로)·중단(멈춤). */
async function applyModelSwitchChoice(
    state: AgentRoleState, choice: ModelSwitchChoice,
    p: { taskId: string; userId: string; fromModel: string; reason: ModelSwitchReason; onNote: Note },
): Promise<void> {
    if (choice === 'abort') stop(p.onNote, { fromModel: p.fromModel, reason: p.reason, cause: 'abort' });
    if (choice === 'retry') { p.onNote(STEP_SWITCH, getModelSwitchRetryNote(p.fromModel)); return; }
    const saved = choice === 'local_always' ? await saveLocalAssignment(p.userId, p.taskId) : undefined;
    if (state.external && !state.fallbackDone) switchToInternal(state, { taskId: p.taskId, userId: p.userId, status: 'model_switch' });
    p.onNote(STEP_SWITCHED, getModelSwitchedNote({ fromModel: p.fromModel, toModel: internalAgentFullId(), reason: p.reason, how: 'answered', ...(saved !== undefined ? { saved } : {}) }));
}

/** "이 역할은 앞으로도 로컬로" — 사용자의 agent 슬롯 배정을 내부 기본 모델로 저장한다(설정 화면과 같은 저장 경로·감사). 실패는 false(이번 작업 전환은 한다). */
async function saveLocalAssignment(userId: string, taskId: string): Promise<boolean> {
    const slotId = ROLE_SLOT[SWITCH_ROLE];
    const model = internalAgentFullId();
    try {
        const { putAssignment } = await import('../model-assignments-service');
        const { previous } = await putAssignment({ scope: userId, slotId, admin: false, model });
        try {
            const { getAuditService } = await import('../AuditService');
            await getAuditService().logAudit({ action: 'user_model_assignment_set', userId, resourceType: 'model_assignment', details: { slot: slotId, model, previous, source: STEP_SWITCH, taskId } });
        } catch { /* 감사 실패는 배정에 영향 없음 */ }
        return true;
    } catch (e) {
        logger.warn(`[${taskId}] 역할 배정 저장 실패 — 이번 작업만 전환: ${e instanceof Error ? e.message : e}`);
        return false;
    }
}

/**
 * 재개 — 모델을 다시 부르기 전에 이 실행 묶음의 마지막 전환 답을 적용한다. 답이 없으면 아무것도 하지 않는다.
 *  - 주차 중 받은(미소비) 답: 그대로 적용한다(중단·거절이면 멈춤). 여기서 소비한다 — 남겨 두면 주차 스윕이 결정 있음으로 보고 재개를 되풀이한다.
 *  - 이미 적용한 답: 전환 상태는 메모리뿐이라 재개(다른 질문으로 주차했다가)가 외부 모델로 되돌아간다 — 로컬로 고른 답이면 다시 전환만 한다.
 * 지금 상태가 이미 내부면(앞으로도 로컬로 → 배정이 바뀌었다) 전환할 것은 없다.
 */
export async function applyCarriedModelSwitch(state: AgentRoleState, p: { taskId: string; userId: string; onNote: Note }): Promise<void> {
    if (!state.external || state.fallbackDone) return;
    let row;
    try {
        row = await new AgentTaskApprovalRepository(getPool()).takeoverLatestDecisionForTool(p.taskId, MODEL_SWITCH_QUESTION_TOOL);
    } catch (e) {
        logger.warn(`[${p.taskId}] 전환 답 이어받기 조회 실패 — 다시 물으면 같은 답을 이어받는다: ${e instanceof Error ? e.message : e}`);
        return;
    }
    if (!row) return;
    const args = row.args ?? {};
    const fromModel = typeof args.fromModel === 'string' ? args.fromModel : (state.externalFullId ?? 'external');
    const reason = (typeof args.reason === 'string' ? args.reason : MODEL_SWITCH_UNKNOWN_REASON) as ModelSwitchReason;
    const choice: ModelSwitchChoice = row.status === 'approved' ? toChoice(row.answer_text, args) : 'abort';
    logger.info(`[${p.taskId}] 전환 답 이어받음(${row.fresh ? '새 답' : '앞서 쓴 답'}, ${row.status}): ${choice}`);
    if (row.fresh) {
        if (row.status !== 'approved') stop(p.onNote, { fromModel, reason, cause: 'rejected' });
        await applyModelSwitchChoice(state, choice, { ...p, fromModel, reason });
        return;
    }
    if (choice !== 'local_once' && choice !== 'local_always') return; // 다시 시도·중단을 이미 적용했다 — 되살릴 전환 없음
    switchToInternal(state, { taskId: p.taskId, userId: p.userId, status: 'model_switch' });
    p.onNote(STEP_SWITCHED, getModelSwitchResumedNote(fromModel, internalAgentFullId()));
}

/**
 * 답을 기다리다 주차 — 이 턴은 아직 모델 응답을 받지 못했으므로 재개 지점은 이 턴 앞(completedTurn = 턴 - 1)이다.
 * 이번 턴에 들어온 중간 지시까지 담긴 대화를 남긴다(모델 대기 주차는 앞 턴 끝 체크포인트를 그대로 쓴다 — 그 사이 지시가 빠진다).
 */
export async function parkForModelSwitch(p: {
    taskId: string; conversation: Parameters<typeof writeTurnCheckpoint>[1]; completedTurn: number;
    taskRuntime: TaskRuntime | null; proof?: ExecutionProof; update: (u: { status: 'paused' }) => Promise<void>;
}): Promise<never> {
    await writeTurnCheckpoint(p.taskId, p.conversation, p.completedTurn, p.taskRuntime, p.proof);
    await p.update({ status: 'paused' });
    await new AgentTaskRepository(getPool()).markParked(p.taskId);
    logger.info(`[${p.taskId}] 역할 모델 전환 질문 — 답을 기다리며 주차`);
    throw new AgentTaskParked();
}
