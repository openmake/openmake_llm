/**
 * 외부 provider 도구 루프의 예산·반복 가드 — external-provider.ts 에서 분리 (600줄 CI 가드).
 *
 * 두 가드 모두 "도구를 끈 최종 턴으로 전환"을 유도하는 넛지 user 메시지를 messages 에
 * 밀어 넣고 boolean 을 반환한다 — 호출부(runExternalStream 루프)가 suppressTools 전환을
 * 담당한다(루프 지역 상태라 여기서 직접 만지지 않음).
 *
 * @module services/chat-service/external-loop-guards
 */
import { createLogger } from '../../utils/logger';
import { LOOP_DETECTION, AGENT_LOOP_LIMITS } from '../../config/runtime-limits';
import type { ChatMessage } from '../../llm';
import { readsPages, returnsInstructions } from '../../tools/tool-results';

const logger = createLogger('ChatExternalProvider');

/**
 * Wall-clock 예산 가드 — 턴 수와 별개로 누적 시간 초과 시 도구 끄고 최종 응답 유도.
 *
 * @returns true 면 예산 초과 — 호출부는 suppressTools 로 전환한다.
 */
export function applyWallClockGuard(p: {
    startedAt: number;
    messages: ChatMessage[];
}): boolean {
    if (AGENT_LOOP_LIMITS.MAX_WALL_CLOCK_MS <= 0
        || Date.now() - p.startedAt <= AGENT_LOOP_LIMITS.MAX_WALL_CLOCK_MS) {
        return false;
    }
    logger.warn(`⏱️ 외부 LLM 루프 wall-clock 예산 초과 (${AGENT_LOOP_LIMITS.MAX_WALL_CLOCK_MS}ms) — 도구 비활성 최종 턴으로 전환`);
    p.messages.push({
        role: 'user',
        content: '처리 시간이 초과되었습니다. 추가 도구 호출 없이 현재까지 수집한 정보로 답변을 완성하세요.',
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
}): boolean {
    for (const tc of p.toolCalls) {
        // 지침은 나눠 읽는 것이 정상이다(긴 본문 이어 보기·딸린 파일) — 같은 인자의 반복은 doom-loop 가드가 막는다
        if (returnsInstructions(tc.name)) continue;
        p.toolUseCounts.set(tc.name, (p.toolUseCounts.get(tc.name) ?? 0) + 1);
    }
    const overusedTool = [...p.toolUseCounts.entries()]
        .find(([name, n]) => n >= repeatLimits(name).breakAt);
    if (overusedTool) {
        logger.warn(`🔁 도구 과다 사용 — ${overusedTool[0]} ${overusedTool[1]}회 `
            + `(상한 ${repeatLimits(overusedTool[0]).breakAt}) — 도구 비활성 최종 턴으로 전환`);
        p.messages.push({
            role: 'user',
            content: `${overusedTool[0]} 도구를 ${overusedTool[1]}회 호출했습니다. `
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
