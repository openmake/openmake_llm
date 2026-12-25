/**
 * 외부 provider 도구 루프의 예산·반복 가드 — external-provider.ts 에서 분리 (600줄 CI 가드).
 *
 * 가드는 모두 "도구를 끈 최종 턴으로 전환"을 유도하는 넛지 user 메시지를 messages 에
 * 밀어 넣고 boolean 을 반환한다 — 호출부(runExternalStream 루프)가 suppressTools 전환을
 * 담당한다(루프 지역 상태라 여기서 직접 만지지 않음).
 *
 * 위임 도구가 있던 턴은 그 도구만 남긴다(handoffToolsOf). 파일은 채팅에서 만들 수 없는데 맡길 길까지 끄면
 * "시간이 모자라 만들지 못했다"는 답으로 끝난다. 남겼으면 넛지도 맡기라는 말로 바뀐다.
 *
 * @module services/chat-service/external-loop-guards
 */
import { createLogger } from '../../utils/logger';
import { LOOP_DETECTION, AGENT_LOOP_LIMITS } from '../../config/runtime-limits';
import { ORCHESTRATION_DISPATCH } from '../../config/runtime-limits-services';
import type { ChatMessage, ToolDefinition } from '../../llm';
import { CLOSING_HANDOFF_NUDGE } from '../../prompts/chat-delegate-task';
import { DELEGATE_AGENT_TASK_TOOL_NAME } from './confirmed-delegation';
import { readsPages, returnsInstructions } from '../../tools/tool-results';

const logger = createLogger('ChatExternalProvider');

/** 시간·횟수로 도구를 끈 턴에도 남길 도구 — 이 답변에서 이미 불러 봤거나 부를 수 있는 횟수를 다 썼으면 없다 */
export function handoffToolsOf(tools: readonly ToolDefinition[], used: { toolUseCounts: ReadonlyMap<string, number>; orchestrationCalls: number }): ToolDefinition[] {
    if (used.toolUseCounts.has(DELEGATE_AGENT_TASK_TOOL_NAME) || used.orchestrationCalls >= ORCHESTRATION_DISPATCH.MAX_CALLS_PER_MESSAGE) return [];
    return tools.filter((t) => t.function.name === DELEGATE_AGENT_TASK_TOOL_NAME);
}

/** 도구를 끈 턴의 호출 가운데 남겨 둔 도구를 부른 것 — 없으면 null(호출을 실행하지 않고 끝낸다) */
export function handoffCallsOf<T extends { name: string }>(toolCalls: readonly T[] | undefined, offered: readonly ToolDefinition[]): T[] | null {
    const calls = (toolCalls ?? []).filter((tc) => offered.some((t) => t.function.name === tc.name));
    return calls.length > 0 ? calls : null;
}

/**
 * Wall-clock 예산 가드 — 턴 수와 별개로 누적 시간 초과 시 도구 끄고 최종 응답 유도.
 *
 * @returns true 면 예산 초과 — 호출부는 suppressTools 로 전환한다.
 */
export function applyWallClockGuard(p: {
    startedAt: number;
    messages: ChatMessage[];
    /** 위임 도구를 남기는가(handoffToolsOf) */
    handoff: boolean;
}): boolean {
    if (AGENT_LOOP_LIMITS.MAX_WALL_CLOCK_MS <= 0
        || Date.now() - p.startedAt <= AGENT_LOOP_LIMITS.MAX_WALL_CLOCK_MS) {
        return false;
    }
    logger.warn(`⏱️ 외부 LLM 루프 wall-clock 예산 초과 (${AGENT_LOOP_LIMITS.MAX_WALL_CLOCK_MS}ms) — ${closingLabel(p.handoff)} 최종 턴으로 전환`);
    p.messages.push({
        role: 'user',
        content: p.handoff ? CLOSING_HANDOFF_NUDGE : '처리 시간이 초과되었습니다. 추가 도구 호출 없이 현재까지 수집한 정보로 답변을 완성하세요.',
    });
    return true;
}

const closingLabel = (handoff: boolean): string => (handoff ? '위임 도구만 남긴' : '도구 비활성');

/** 턴을 다 썼지만 위임 도구를 아직 부르지 않은 턴 — 그 도구만으로 한 번 더 돈다. 남길 도구가 없으면 호출부의 마무리 턴이 맡는다 */
export function applyTurnLimitGuard(p: { turn: number; maxTurns: number; messages: ChatMessage[]; handoff: boolean }): boolean {
    if (p.turn < p.maxTurns || !p.handoff) return false;
    logger.warn(`⏳ 외부 LLM 턴 예산 소진(${p.maxTurns}턴) — ${closingLabel(true)} 최종 턴으로 전환`);
    p.messages.push({ role: 'user', content: CLOSING_HANDOFF_NUDGE });
    return true;
}

/** 직전 도구 배치와 같은 배치가 이어진 횟수 — 호출부가 턴 사이에 들고 있는다 */
export interface BatchRepeat { sig: string | null; count: number }

/**
 * Doom-loop 가드 (strategy 경로의 detectLoop 경량 이식) — 같은 도구 배치(이름 + 인자)가 연속 반복되면 도구를 끈 최종 턴으로 바꿔
 * 남은 턴 낭비와 컨텍스트 누적을 막는다. 5턴 예산으로는 BREAK_AT(5)에 닿지 않아 WARN_AT(3)를 조기 종료 기준으로 쓴다.
 * true 면 호출부는 반복된 호출을 실행하지 않고 버린다(assistant tool_calls 를 넣지 않으므로 messages 정합성이 유지된다).
 */
export function applyRepeatedBatchGuard(p: {
    toolCalls: ReadonlyArray<{ name: string; args: unknown }>;
    repeat: BatchRepeat;
    messages: ChatMessage[];
    handoff: boolean;
}): boolean {
    const sig = p.toolCalls
        .map((tc) => `${tc.name}:${JSON.stringify(tc.args).slice(0, LOOP_DETECTION.ARGS_HASH_MAX_LENGTH)}`)
        .sort()
        .join('|');
    p.repeat.count = sig === p.repeat.sig ? p.repeat.count + 1 : 1;
    p.repeat.sig = sig;
    if (p.repeat.count < LOOP_DETECTION.SAME_CALL_WARN_AT) return false;
    logger.warn(`🔁 외부 LLM doom-loop 감지 (동일 도구 배치 ${p.repeat.count}회 반복) — ${closingLabel(p.handoff)} 최종 턴으로 전환`);
    p.messages.push({
        role: 'user',
        content: p.handoff ? CLOSING_HANDOFF_NUDGE : '동일한 도구 호출이 반복되고 있습니다. 추가 도구 호출 없이 현재까지 수집한 정보로 답변을 완성하세요.',
    });
    return true;
}

/**
 * 도구별 반복 한도 — 페이지를 읽는 도구(`readsPages`)는 여러 페이지를 읽는 것이 조사의 진행이라 더 넉넉한 한도를 쓴다
 * (2026-12-15 운영: 검색어 갈아 끼우기용 한도(3회)가 서로 다른 페이지 3번째 읽기에서 마무리를 유도해 비교 질문이 얕게 끝났다).
 * 같은 페이지를 같은 인자로 다시 읽는 반복은 doom-loop 가드가, 전체 길이는 턴 수·시간 예산이 막는다.
 */
function repeatLimits(name: string): { warnAt: number; breakAt: number } {
    return readsPages(name)
        ? { warnAt: LOOP_DETECTION.PAGE_READ_WARN_AT, breakAt: LOOP_DETECTION.PAGE_READ_BREAK_AT }
        : { warnAt: LOOP_DETECTION.SAME_TOOL_WARN_AT, breakAt: LOOP_DETECTION.SAME_TOOL_BREAK_AT };
}

/**
 * 같은 도구 반복 사용 가드 (인자 무관) — 검색어만 바꿔가며 부르는 패턴은
 * doom-loop(도구+인자 해시)에 걸리지 않아 최대 턴까지 소진된다.
 * 매 턴 모델 prefill 이 누적되므로 지연의 지배 요인이다(2026-08-02 실측).
 *
 * BREAK_AT 도달 시 중단 넛지를 push 하고 true 반환 — 호출부는 suppressTools 전환 후
 * continue. WARN_AT 도달 시(도구별 1회) 마무리 유도 넛지만 push 하고 false 반환.
 */
export function applyToolOveruseGuard(p: {
    toolCalls: ReadonlyArray<{ name: string }>;
    toolUseCounts: Map<string, number>;
    warnedTools: Set<string>;
    messages: ChatMessage[];
    /** 위임 도구를 남기는가 — 이번 배치를 센 뒤의 값이어야 해서 함수로 받는다 */
    handoff?: () => boolean;
}): boolean {
    for (const tc of p.toolCalls) {
        // 지침은 나눠 읽는 것이 정상이다(긴 본문 이어 보기·딸린 파일) — 같은 인자의 반복은 doom-loop 가드가 막는다
        if (returnsInstructions(tc.name)) continue;
        p.toolUseCounts.set(tc.name, (p.toolUseCounts.get(tc.name) ?? 0) + 1);
    }
    const overusedTool = [...p.toolUseCounts.entries()]
        .find(([name, n]) => n >= repeatLimits(name).breakAt);
    if (overusedTool) {
        const handoff = p.handoff?.() ?? false;
        logger.warn(`🔁 도구 과다 사용 — ${overusedTool[0]} ${overusedTool[1]}회 `
            + `(상한 ${repeatLimits(overusedTool[0]).breakAt}) — ${closingLabel(handoff)} 최종 턴으로 전환`);
        p.messages.push({
            role: 'user',
            content: handoff ? CLOSING_HANDOFF_NUDGE : `${overusedTool[0]} 도구를 ${overusedTool[1]}회 호출했습니다. `
                + '더 검색하지 말고 지금까지 수집한 정보로 답변을 완성하세요. '
                + '확인되지 않은 부분은 모른다고 밝히면 됩니다. '
                + '(이 제한은 이번 응답에만 적용됩니다 — 당신의 도구 능력이 사라진 것이 아니므로 '
                + '"검색 불가"라고 말하지 마세요.)',
        });
        return true;
    }
    const warnTool = [...p.toolUseCounts.entries()]
        .find(([name, n]) => n >= repeatLimits(name).warnAt && !p.warnedTools.has(name));
    if (warnTool) {
        p.warnedTools.add(warnTool[0]);
        logger.info(`⚠️ 도구 반복 경고 — ${warnTool[0]} ${warnTool[1]}회 (마무리 유도)`);
        p.messages.push({
            role: 'user',
            content: `${warnTool[0]} 도구를 이미 ${warnTool[1]}회 호출했습니다. `
                + '검색어를 바꿔 다시 시도하기보다, 지금까지의 결과로 답변을 정리하세요. '
                + '정말 필요한 경우에만 한 번 더 호출하세요.',
        });
    }
    return false;
}
