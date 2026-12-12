/**
 * 답 하나의 웹 검색 횟수(시안 D12) — 세는 규칙(@openmake/config search-count)과 저장 길(chat/message-search-count).
 */
import { SEARCH_TOOL_NAMES, bareToolName, isSearchToolName } from '@openmake/config';
import { addMessageSearch, clearMessageSearchCounts, takeMessageSearchCount } from '../message-search-count';
import { MESSAGE_SOURCES_LIMITS } from '../../config/runtime-limits';

beforeEach(() => clearMessageSearchCounts());

describe('세는 규칙 — 검색 도구 이름', () => {
    it('web_search · fact_check · research_topic 만 검색이다(서버 접두를 떼고 본다)', () => {
        expect([...SEARCH_TOOL_NAMES]).toEqual(['web_search', 'fact_check', 'research_topic']);
        expect(isSearchToolName('web_search')).toBe(true);
        expect(isSearchToolName('builtin::fact_check')).toBe(true);
        expect(isSearchToolName('a::b::research_topic')).toBe(true);
        expect(bareToolName('srv::web_search')).toBe('web_search');
    });

    it('페이지 읽기 · 그 밖의 도구는 검색이 아니다("N곳 읽음" · "도구 N회" 쪽)', () => {
        for (const name of ['web_scrape', 'web_crawl', 'extract_webpage', 'run_code', 'web_search_extra', 'srv::web_scrape']) {
            expect(isSearchToolName(name)).toBe(false);
        }
    });
});

describe('저장 길 — messageId 별 합계', () => {
    it('더할 때마다 지금까지의 합계를 돌려주고, 저장 때 한 번 꺼내면 지워진다', () => {
        expect(addMessageSearch('m1')).toBe(1);
        expect(addMessageSearch('m1')).toBe(2);
        expect(addMessageSearch('m2')).toBe(1);
        expect(takeMessageSearchCount('m1')).toBe(2);
        expect(takeMessageSearchCount('m1')).toBeUndefined();
        expect(takeMessageSearchCount('m2')).toBe(1);
    });

    it('검색이 없었던 답 · 키 없는 저장은 undefined(NULL 로 저장 — 필드 없이 내려간다)', () => {
        expect(takeMessageSearchCount('none')).toBeUndefined();
        expect(takeMessageSearchCount(undefined)).toBeUndefined();
        expect(addMessageSearch('')).toBe(0);
    });

    it('수명이 지난 값은 꺼내지 않고, 이어서 더하면 1부터 다시 센다', () => {
        const t0 = 1_000_000;
        addMessageSearch('m1', t0);
        expect(takeMessageSearchCount('m1', t0 + MESSAGE_SOURCES_LIMITS.TTL_MS + 1)).toBeUndefined();
        addMessageSearch('m2', t0);
        expect(addMessageSearch('m2', t0 + MESSAGE_SOURCES_LIMITS.TTL_MS + 1)).toBe(1);
    });
});
