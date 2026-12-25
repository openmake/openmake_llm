/**
 * Agent Task 턴 자원 가드 — AgentTaskService 에서 분리 (파일 크기 가드).
 *
 * 턴 시작 시 자원 상태(검색/브라우저 호출 수·토큰 예산·남은 턴·승인 무응답)를 판정해
 * 이 턴에 노출할 도구 세트를 깎고, 각 가드의 최초 발동 시 1회 nudge 주입 + 스텝 기록을
 * 수행한다. 프롬프트 지시를 모델이 무시해도 도구 자체가 사라지므로 폭주가 끊긴다.
 *
 * @module services/agent-task/turn-gate
 */
import { getUnifiedDatabase } from '../../data/models/unified-database';
import { AGENT_TASK_LIMITS } from '../../config/runtime-limits';
import { getAgentTaskBrowserLimitNudge, getAgentTaskDeliverFirstNudge, getAgentTaskFinalTurnNudge, getAgentTaskApprovalTimeoutNudge } from '../../prompts/agent-task-prompt';
import { stripApprovalGatedTools } from '../task-sandbox/approval-gate';
import { isSearchTool } from './task-steps';
import { isOneShotNotice, oneShotNotice } from './one-shot-notice';
import { describeSpentTokens } from './cache-usage';
import { shouldFinalizeForContext } from './context-pressure';
import { CONTEXT_FINAL_TURN_LABEL, getContextFinalTurnNudge } from '../../prompts/agent-task-turn-loop';
import { createLogger } from '../../utils/logger';
import type { ChatMessage, ToolDefinition } from '../../llm/types';
import type { TaskSandboxConfig } from '../../config/task-sandbox';
import { memorySaveExposed } from './memory-save-tool';
import { MEMORY_SAVE_TOOL_NAME } from '../../config/agent-task-skill-memory';
import { AGENT_TASK_LONG_RUNNING } from '../../config/agent-task-long-running';
import { AgentTaskAbort, TurnFinalizeNeeded, type ContinuationReason } from './types';

const logger = createLogger('AgentTaskService');

type FinalTurnReason = 'turns' | 'tokens' | 'context' | null;

/** 가드별 "1회 nudge 주입" 플래그 — 턴 루프가 소유하고 이 모듈이 제자리 갱신한다. */
export interface TurnGateFlags {
    searchLimitNotified: boolean;
    browserLimitNotified: boolean;
    finalTurnNotified: boolean;
    approvalDegradeNotified: boolean;
    /** 산출 턴 안내를 했는가 — 재개하면 체크포인트에서 되살린다(continuation-hook, execution-proof) */
    deliverFirstNotified?: boolean;
    /** 끊긴 시도로 마무리 기준에 닿았으면 그 시도 하나의 토큰(afterLostTokens 가 적는다). 지우지 않는다 — 쓴 토큰은 늘기만 해, 한 번 여유가 없으면 뒤에도 없다 */
    cutTokens?: number;
}

interface TurnGateInput {
    taskId: string;
    turn: number;
    startTurn: number;
    turnCeiling: number;
    /** 실제 누적 토큰 — 단계 기록·체인 예산에 쓴다 */
    totalTokens: number;
    /** 상한과 견줄 토큰 — 캐시 적중 입력을 낮게 센 값(cache-usage.budgetTokens). 없으면 totalTokens */
    budgetTokens?: number;
    /** 이번 실행이 쓴 활성 시간 ÷ 시간 상한 — 산출 턴 판정용(continuation-hook) */
    timeRatio?: number;
    searchCalls: number;
    browserCalls: number;
    /** 승인 무응답(timeout) 누적 — HITL 강등 판정(명시 거절은 카운트 제외). */
    approvalTimeouts: number;
    tools: ToolDefinition[];
    sandboxCfg: TaskSandboxConfig;
    /** nudge 주입 대상 — 제자리 갱신. */
    conversation: ChatMessage[];
    /** 제자리 갱신. */
    flags: TurnGateFlags;
    stepNumber: number;
    emitStep: (stepType: string, toolName?: string, content?: string | null) => void;
    /** 장기 실행 체인(188) — 있으면 상한 사유를 마무리 턴 대신 이어가기로 돌린다. contextRatio 는 turn-context.contextUsageRatio.
     *  timeUp: 세그먼트 활성 시간이 시간 상한의 SEGMENT_TIME_RATIO 이상(continuation-hook.chainGateInput) — 시간 초과(failed) 전에 잇는다. */
    chain?: { canContinue: boolean; contextRatio: number | null; timeUp?: boolean };
}

interface TurnGateResult {
    effectiveTools: ToolDefinition[];
    /** 마무리 턴 전환 사유 — 호출부의 "마무리 턴 도구 차단" 가드가 이어서 사용. */
    finalTurnReason: FinalTurnReason;
    /** 이어가기 사유(188) — 값이 있으면 finalTurnReason 은 null 이고 마무리 nudge·스텝은 남기지 않는다. */
    continuationReason: ContinuationReason | null;
    /** 마무리 기준에 닿았지만 마무리 턴보다 먼저 준 턴인가(deliversBeforeFinal) — 이 턴의 답도 마무리 턴처럼 상한을 넘겨도 받는다(pastLimitAfterTurn). */
    beforeFinal: boolean;
    stepNumber: number;
}

/** PURE: 상한이 다가오는가 — 토큰·턴·시간 가운데 산출 턴 비율(토큰은 DELIVER_FIRST_TOKEN_RATIO)을 넘은 것과 그 비율. 턴은 이번 실행이 쓴 몫만 센다(재개는 앞 실행의 턴을 이어받는다). */
function nearingLimit(p: TurnGateInput, budgetTokens: number): { limit: string; ratio: number } | null {
    const { DELIVER_FIRST_RATIO: ratio, DELIVER_FIRST_TOKEN_RATIO: tokenRatio } = AGENT_TASK_LIMITS;
    if (ratio <= 0) return null;
    if (tokenRatio > 0 && budgetTokens >= AGENT_TASK_LIMITS.MAX_TOTAL_TOKENS * tokenRatio) return { limit: '토큰 예산', ratio: tokenRatio };
    if (p.turn > p.startTurn && p.turn - p.startTurn >= (p.turnCeiling - p.startTurn) * ratio) return { limit: '턴', ratio };
    return (p.timeRatio ?? 0) >= ratio ? { limit: '시간', ratio } : null;
}

/**
 * PURE: 끊긴 시도로 마무리 기준에 닿았지만 산출 안내부터 할 것인가 — 끊김은 안내할 턴을 건너뛰어 마무리 턴으로 보내므로, 만들던 파일을 남길 기회가 없다.
 * 안내한 적이 없고, 끊긴 시도만큼을 두 번(도구를 둔 이 턴과 다음 마무리 턴) 더 써도 상한 안일 때만이다. 한 번뿐이다 — 안내한 뒤 또 끊기면 마무리로 간다.
 * tools 는 횟수 한도 등으로 뺀 뒤 이 턴에 실제로 줄 도구다 — 하나도 없으면 안내를 따를 수 없고, 안내했다는 표시도 서지 않아 같은 턴이 거듭 열린다.
 */
function deliversBeforeFinal(p: TurnGateInput, tools: readonly ToolDefinition[], budgetTokens: number, cutTokens: number | undefined): boolean {
    return cutTokens !== undefined && !p.flags.deliverFirstNotified && !p.chain?.canContinue && tools.length > 0
        && nearingLimit(p, budgetTokens)?.limit === '토큰 예산'
        && budgetTokens + cutTokens * 2 <= AGENT_TASK_LIMITS.MAX_TOTAL_TOKENS;
}

/**
 * 턴 자원 가드 일괄 적용. 각 가드의 근거·순서는 다음과 같다.
 *
 * - 마무리 턴: 자원 상한에 **닿기 전에** 도구를 전부 끊어 종합 답변을 받는다. 상한에서 그냥
 *   끊으면 산출물을 이미 만든 작업도 사족에서 절단돼 결과가 남지 않는다(2026-08-03: 예약
 *   리포트 20/20 3건 중 2건이 리포트 생성 후 검증 사족에서 절단). 턴 사유는 도구를 쓸 턴이
 *   최소 하나 있었을 때만 건다 — maxTurns=1 이면 유일한 턴이 곧 마지막이라 조건 없이 걸면
 *   도구를 한 번도 못 쓴다. 토큰 사유엔 이 가드가 없다: 누적이 임계를 넘었다는 건 resume 으로
 *   이미 예산을 소진하고 들어왔다는 뜻이라 첫 턴부터 마무리로 보내는 것이 맞다.
 *   컨텍스트 사유: 창 초과로 대화를 줄이는 일이 작업 안에서 되풀이되면(context-pressure) 같은 경로로 마무리한다.
 * - 산출 턴: 마무리 턴보다 앞서 한 번, 도구를 그대로 둔 채 산출물 파일부터 만들게 한다(nearingLimit). 마무리·이어가기로 가는 턴에는 넣지 않고,
 *   체인 예산이 남은 장기 실행은 상한에서 후속 작업으로 이어지므로 재촉하지 않는다. 끊긴 시도로 곧바로 마무리 기준에 닿았으면 여유가 있을 때 한 턴 먼저 준다(deliversBeforeFinal).
 * - 검색/브라우저 cap: browser 는 SEARCH_TOOL_KEYWORDS 에 안 잡혀 검색 throttle 로 제어
 *   불가하므로 별도 cap.
 * - HITL 무응답 강등: 승인 timeout 이 임계에 달하면 승인 필요 도구를 제거해 대기-소진 반복
 *   대신 확보한 정보로 마무리를 강제한다(명시 거절은 카운트 안 함).
 *
 * nudge 발동은 스텝으로 남긴다 — ① 사용자에겐 "왜 도구가 갑자기 멈췄는지"의 설명이 되고
 * ② 발동 빈도·사유를 DB 로 집계할 수 있다(로그만으론 재기동 시 유실). 기록 실패는 fail-open.
 */
export async function applyTurnResourceGates(p: TurnGateInput): Promise<TurnGateResult> {
    const { taskId, turn, turnCeiling, totalTokens, conversation, flags, emitStep } = p;
    const db = getUnifiedDatabase();
    const budgetTokens = p.budgetTokens ?? totalTokens;
    const spent = describeSpentTokens(totalTokens, budgetTokens);
    let stepNumber = p.stepNumber;

    const overSearchLimit = p.searchCalls >= AGENT_TASK_LIMITS.MAX_SEARCH_CALLS;
    const overBrowserLimit = p.browserCalls >= AGENT_TASK_LIMITS.MAX_BROWSER_CALLS;
    const hitlDegraded = AGENT_TASK_LIMITS.HITL_TIMEOUT_DEGRADE_AFTER > 0
        && p.approvalTimeouts >= AGENT_TASK_LIMITS.HITL_TIMEOUT_DEGRADE_AFTER;
    const withinCaps = p.tools.filter(({ function: { name } }) => !(overSearchLimit && isSearchTool(name)) && !(overBrowserLimit && name === 'browser'));
    const usableTools = hitlDegraded
        ? stripApprovalGatedTools(withinCaps, p.sandboxCfg.approvalPolicy, { deviceGatesShell: p.sandboxCfg.deviceGatesShell })
        : withinCaps;
    const deliverFirst = !hitlDegraded && deliversBeforeFinal(p, usableTools, budgetTokens, flags.cutTokens);
    const finalTurnReason: FinalTurnReason = !AGENT_TASK_LIMITS.FINAL_TURN_NUDGE_ENABLED
        ? null
        : pastTokenSoftLimit(budgetTokens) && !deliverFirst
            ? 'tokens'
            : (turn > p.startTurn && turn === turnCeiling - 1)
                ? 'turns'
                : shouldFinalizeForContext(conversation) ? 'context' : null;

    // 이어가기(188): 장기 실행 작업은 상한 사유를 마무리 대신 후속 작업으로 돌린다. 컨텍스트는 사용률 기준이 하나 더 있다.
    const nearFull = p.chain?.contextRatio != null && p.chain.contextRatio >= AGENT_TASK_LONG_RUNNING.CONTINUE_AT_RATIO;
    const continuationReason: ContinuationReason | null = p.chain?.canContinue ? (finalTurnReason ?? (nearFull ? 'context' : p.chain.timeUp ? 'time' : null)) : null;
    const effectiveFinalReason: FinalTurnReason = continuationReason ? null : finalTurnReason;

    const effectiveTools = effectiveFinalReason ? [] : usableTools;

    if (effectiveFinalReason && !flags.finalTurnNotified) {
        conversation.push(oneShotNotice(effectiveFinalReason === 'context' ? getContextFinalTurnNudge() : getAgentTaskFinalTurnNudge(effectiveFinalReason)));
        flags.finalTurnNotified = true;
        const note = `자원 상한 임박(${effectiveFinalReason === 'context' ? CONTEXT_FINAL_TURN_LABEL : effectiveFinalReason === 'tokens' ? '토큰 예산' : '남은 턴'})`
            + ` — 도구를 중단하고 최종 정리로 전환 (턴 ${turn + 1}/${turnCeiling}, ${spent})`;
        await db.addAgentTaskStep({ taskId, stepNumber: stepNumber++, stepType: 'final_turn', content: note })
            .catch(() => { /* 관측 실패가 작업을 죽이지 않게 fail-open */ });
        emitStep('final_turn', undefined, note);
        logger.info(`[AgentTask] 마무리 턴 전환: ${taskId} (사유=${effectiveFinalReason}, `
            + `턴 ${turn + 1}/${turnCeiling}, ${spent})`);
    }
    const nearing = !effectiveFinalReason && !p.chain?.canContinue && !flags.deliverFirstNotified && effectiveTools.length > 0 ? nearingLimit(p, budgetTokens) : null;
    if (nearing) {
        flags.deliverFirstNotified = true;
        const nudge = getAgentTaskDeliverFirstNudge();
        // 표시 없이 저장된 체크포인트를 재개했어도 대화에 이미 있으면 다시 넣지 않는다
        if (!conversation.some((m) => isOneShotNotice(m) && m.content === nudge)) {
            conversation.push(oneShotNotice(nudge));
            const note = `실행 한도의 ${Math.round(nearing.ratio * 100)}%를 넘김(${nearing.limit}) — 산출물 파일부터 만들도록 안내 (턴 ${turn + 1}/${turnCeiling}, ${spent})`;
            await db.addAgentTaskStep({ taskId, stepNumber: stepNumber++, stepType: 'deliver_first', content: note })
                .catch(() => { /* 관측 실패가 작업을 죽이지 않게 fail-open */ });
            emitStep('deliver_first', undefined, note);
            logger.info(`[AgentTask] 산출 턴 안내: ${taskId} (${nearing.limit}, 턴 ${turn + 1}/${turnCeiling}, ${spent})`);
        }
    }
    if (hitlDegraded && !flags.approvalDegradeNotified) {
        conversation.push(oneShotNotice(getAgentTaskApprovalTimeoutNudge()));
        flags.approvalDegradeNotified = true;
        const note = `승인 무응답 ${p.approvalTimeouts}회 — 승인 필요 도구를 제거하고 확보한 정보로 마무리 전환 (턴 ${turn + 1}/${turnCeiling})`;
        await db.addAgentTaskStep({ taskId, stepNumber: stepNumber++, stepType: 'hitl_degrade', content: note })
            .catch(() => { /* 관측 실패가 작업을 죽이지 않게 fail-open */ });
        emitStep('hitl_degrade', undefined, note);
        logger.info(`[AgentTask] HITL 무응답 강등: ${taskId} (timeouts=${p.approvalTimeouts}, 턴 ${turn + 1})`);
    }
    if (overSearchLimit && !flags.searchLimitNotified) {
        conversation.push(oneShotNotice(
            '검색 횟수 한도에 도달했습니다. 더 이상 검색하지 말고, 지금까지 수집한 정보만으로 최종 결과물(예: 블로그 초안)을 완성해 작성하세요.',
        ));
        flags.searchLimitNotified = true;
    }
    if (overBrowserLimit && !flags.browserLimitNotified) {
        conversation.push(oneShotNotice(getAgentTaskBrowserLimitNudge()));
        flags.browserLimitNotified = true;
    }

    return { effectiveTools, finalTurnReason: effectiveFinalReason, continuationReason, beforeFinal: deliverFirst, stepNumber };
}

/** PURE: 마무리 턴으로 넘길 만큼 토큰을 썼는가 */
function pastTokenSoftLimit(budgetTokens: number): boolean {
    return budgetTokens >= AGENT_TASK_LIMITS.MAX_TOTAL_TOKENS * AGENT_TASK_LIMITS.TOKEN_SOFT_RATIO;
}

/**
 * 받다가 끊긴 시도의 토큰을 더한 뒤, 다시 묻지 말아야 하면 던질 오류 — 없으면 그대로 다시 묻는다.
 * 끊긴 시도는 입력을 전액으로 세어(캐시 적중을 알 수 없다) 몇 번이면 상한을 넘긴다. 상한까지 다시 물으면 마무리 턴 없이 실패로 끝나므로
 * 마무리 턴의 기준에서 멈춘다. 이미 마무리 턴이거나 마무리 턴을 꺼 두었으면 상한까지 다시 묻는다(되돌아가도 같은 턴이라 끝나지 않는다).
 * cutTokens 는 그 시도 하나의 토큰 — 다시 여는 관문이 산출 안내를 먼저 할 여유가 있는지 보게 flags 에 적는다.
 */
export function afterLostTokens(budgetTokens: number, finalTurn: boolean, flags: TurnGateFlags, cutTokens: number): Error | undefined {
    if (budgetTokens > AGENT_TASK_LIMITS.MAX_TOTAL_TOKENS) return new AgentTaskAbort('token_limit');
    if (finalTurn || !AGENT_TASK_LIMITS.FINAL_TURN_NUDGE_ENABLED || !pastTokenSoftLimit(budgetTokens)) return undefined;
    flags.cutTokens = cutTokens;
    return new TurnFinalizeNeeded();
}

/**
 * PURE: 답을 받은 직후의 토큰 상한 검사 — 넘었으면 멈춘다. 마무리 턴의 답은 버리지 않는다: 이미 받은 마지막 답이라, 버리면 쓴 토큰은 그대로인 채 결과만 없다.
 * 그때는 true 를 돌려주어 부르는 쪽이 이 답으로 끝내게 한다(더 부르려 하면 다음 턴 앞의 assertWithinLimits 가 멈춘다).
 * 마무리 턴보다 먼저 준 턴(beforeFinal)도 같다 — 그 턴을 주지 않았으면 마무리 턴의 답으로 끝났을 작업이다. keepAnswer 는 둘 가운데 하나인가이다.
 * 실제 누적의 상한(ACTUAL_TOKEN_CEILING_RATIO)을 넘었으면 그 답이어도 멈춘다.
 */
export function pastLimitAfterTurn(totalTokens: number, budgetTokens: number, keepAnswer: boolean): boolean {
    if (budgetTokens <= AGENT_TASK_LIMITS.MAX_TOTAL_TOKENS) return false;
    if (!keepAnswer || totalTokens > AGENT_TASK_LIMITS.MAX_TOTAL_TOKENS * AGENT_TASK_LIMITS.ACTUAL_TOKEN_CEILING_RATIO) throw new AgentTaskAbort('token_limit');
    return true;
}

/**
 * 마무리 턴(자원 상한으로 도구를 막은 턴)에서 모델이 도구 호출과 본문을 함께 뱉었을 때,
 * 본문을 최종 답변으로 채택할지 판정한다.
 *
 * 종전엔 도구 호출이 섞이면 응답 전체를 버려서, 산출물을 다 만들어 놓고 마지막 턴에 확인용
 * 도구를 한 번 더 부르려 한 작업이 `max_turns_exhausted` 로 실패 기록됐다(2026-08-08 예약
 * 리포트 — 렌더 완료된 report.html 이 게시되지 못하고 workspace 와 함께 폐기).
 *
 * 텍스트 도구 호출(XML) 케이스는 본문 자체가 도구 호출문이라 채택하지 않는다.
 */
export function shouldAdoptFinalTurnAnswer(p: {
    /** 자원 상한으로 도구를 막은 턴인가(finalTurnReason 유무). */
    finalTurn: boolean;
    hasNativeTools: boolean;
    hasTextTools: boolean;
    /** 본문 trim 후 길이. */
    answerLength: number;
}): boolean {
    if (!p.finalTurn || !p.hasNativeTools || p.hasTextTools) return false;
    return p.answerLength >= AGENT_TASK_LIMITS.FINAL_TURN_MIN_ANSWER_CHARS;
}

/**
 * PURE: 상한을 넘긴 산출 턴(beforeFinal)이 도구를 함께 불렀을 때, 도구를 실행한 뒤 함께 온 본문으로 끝낼 것인가 — 더 부를 수 없어 이 본문이 마지막 답이다.
 * 기준은 마무리 턴과 같다. 짧으면 답이 아니라 할 일을 알리는 말이라 끝내지 않는다: 다음 턴 앞에서 토큰 상한으로 멈추고, 만든 파일과 체크포인트는 남는다.
 */
export function endsAfterTools(content: string | null | undefined): boolean {
    return (content ?? '').trim().length >= AGENT_TASK_LIMITS.FINAL_TURN_MIN_ANSWER_CHARS;
}

/**
 * PURE: 사용자가 저장을 청하지 않은 대화면 도구 목록에서 memory_save 를 뺀다(memory-save-tool 의 memorySaveExposed).
 * 호출부는 이 턴의 중간 지시(steering)를 대화에 넣은 **뒤에** 부른다 — 관문 안에서 거르면 지시가 온 바로 그 턴에는 도구가 안 보인다.
 */
export function withMemorySaveExposure(tools: ToolDefinition[], conversation: readonly ChatMessage[]): ToolDefinition[] {
    return memorySaveExposed(conversation) ? tools : tools.filter((t) => t.function.name !== MEMORY_SAVE_TOOL_NAME);
}
