/**
 * 같은 도구 반복 가드 — 페이지 읽기 도구는 넉넉한 한도 (2026-12-15).
 *
 * 배경(운영): "클로드 듀엣과 메타 뮤즈 차이점" 질문에서 모델이 서로 다른 페이지를 extract_webpage 로 읽다가 3번째에서
 * 검색어 갈아 끼우기용 경고("지금까지의 결과로 답변을 정리하세요")를 받고 얕게 끝냈다. 여러 페이지를 읽는 것은 조사의
 * 진행이라 `readsPages` 도구는 PAGE_READ_* 한도를 쓴다. web_search 의 검색어 갈아 끼우기 한도(SAME_TOOL_*)는 그대로다.
 */
jest.mock('../../../utils/logger', () => ({
    createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }),
}));
jest.mock('jsdom', () => require('../../../tools/web-search/__tests__/html-standin').htmlStandin);

import { applyToolOveruseGuard } from '../external-loop-guards';
import { LOOP_DETECTION } from '../../../config/runtime-limits';
import { readsPages } from '../../../tools/tool-results';
import type { ChatMessage } from '../../../llm';

function run(tool: string, times: number) {
    const state = { toolUseCounts: new Map<string, number>(), warnedTools: new Set<string>(), messages: [] as ChatMessage[] };
    const breaks: boolean[] = [];
    for (let i = 0; i < times; i++) breaks.push(applyToolOveruseGuard({ toolCalls: [{ name: tool }], ...state }));
    return { ...state, breaks };
}

describe('같은 도구 반복 가드 — 페이지 읽기', () => {
    it('extract_webpage·web_scrape 는 페이지 읽기 도구로, web_search 는 아니다', () => {
        expect(readsPages('extract_webpage')).toBe(true);
        expect(readsPages('web_scrape')).toBe(true);
        expect(readsPages('web_search')).toBe(false);
        expect(readsPages('없는_도구')).toBe(false);
    });

    it('페이지 읽기 한도가 검색어 갈아 끼우기 한도보다 넉넉하다', () => {
        expect(LOOP_DETECTION.PAGE_READ_WARN_AT).toBeGreaterThan(LOOP_DETECTION.SAME_TOOL_WARN_AT);
        expect(LOOP_DETECTION.PAGE_READ_BREAK_AT).toBeGreaterThan(LOOP_DETECTION.PAGE_READ_WARN_AT);
    });

    it('서로 다른 페이지를 SAME_TOOL_WARN_AT 번 읽어도 경고하지 않는다', () => {
        const r = run('extract_webpage', LOOP_DETECTION.SAME_TOOL_WARN_AT);
        expect(r.messages).toHaveLength(0);
        expect(r.breaks.every((b) => !b)).toBe(true);
    });

    it('PAGE_READ_WARN_AT 번째에 한 번 경고하고 PAGE_READ_BREAK_AT 번째에 도구를 끈다', () => {
        const warned = run('extract_webpage', LOOP_DETECTION.PAGE_READ_WARN_AT);
        expect(warned.messages).toHaveLength(1);
        expect(warned.breaks.every((b) => !b)).toBe(true);

        const broken = run('extract_webpage', LOOP_DETECTION.PAGE_READ_BREAK_AT);
        expect(broken.breaks.at(-1)).toBe(true);
        expect(broken.breaks.slice(0, -1).every((b) => !b)).toBe(true);
    });

    it('web_search 는 종전대로 SAME_TOOL_WARN_AT 번째에 경고, SAME_TOOL_BREAK_AT 번째에 끈다', () => {
        const warned = run('web_search', LOOP_DETECTION.SAME_TOOL_WARN_AT);
        expect(warned.messages).toHaveLength(1);
        expect(String(warned.messages[0].content)).toContain('web_search');

        const broken = run('web_search', LOOP_DETECTION.SAME_TOOL_BREAK_AT);
        expect(broken.breaks.at(-1)).toBe(true);
    });

    it('한 배치에 섞어 불러도 도구별로 센다 — 페이지 읽기가 web_search 한도를 당기지 않는다', () => {
        const state = { toolUseCounts: new Map<string, number>(), warnedTools: new Set<string>(), messages: [] as ChatMessage[] };
        const broke = applyToolOveruseGuard({
            toolCalls: [{ name: 'web_search' }, ...Array.from({ length: LOOP_DETECTION.SAME_TOOL_BREAK_AT }, () => ({ name: 'extract_webpage' }))],
            ...state,
        });
        expect(broke).toBe(false);
        expect(state.toolUseCounts.get('web_search')).toBe(1);
        expect(state.toolUseCounts.get('extract_webpage')).toBe(LOOP_DETECTION.SAME_TOOL_BREAK_AT);
    });
});
