/**
 * 사전 웹 검색 — 사용자가 메시지로 검색을 막은 턴 (2026-12-19).
 *
 * "웹 검색은 하지 마" 는 웹 토글을 끈 턴(explicitlyDisabled)과 같다 — 시사 낱말·검색 토글로 켜질 사전 검색을 하지 않는다.
 * 주소를 준 턴은 종전처럼 그 페이지가 근거라 "웹 검색 결과가 없다" 안전망 안내를 붙이지 않는다.
 *
 * 검색 호출만 대역이고 판정·조립(buildWebSearchContext)은 실제 코드다.
 */
jest.mock('../search-orchestrator', () => ({
    performWebSearch: jest.fn(async () => [
        { title: '검색 결과', url: 'https://result.example/1', snippet: '본문' },
    ]),
}));

import { buildWebSearchContext } from '../build-search-context';
import { performWebSearch } from '../search-orchestrator';

const mockSearch = performWebSearch as jest.MockedFunction<typeof performWebSearch>;

const build = (message: string, extra: { webSearchEnabled?: boolean; explicitlyDisabled?: boolean } = {}) =>
    buildWebSearchContext({ message, userLang: 'ko', webSearchEnabled: extra.webSearchEnabled ?? false, explicitlyDisabled: extra.explicitlyDisabled });

beforeEach(() => mockSearch.mockClear());

describe('메시지로 검색을 막은 턴', () => {
    it('시사 낱말이 있어도 사전 검색을 하지 않는다', async () => {
        const r = await build('오늘 뉴스는 웹 검색 하지 말고 네가 아는 대로 요약해 줘');
        expect(r.isCurrentEventsQuery).toBe(true); // "오늘"·"뉴스"
        expect(mockSearch).not.toHaveBeenCalled();
        expect(r.searched).toBe(false);
        expect(r.sources).toEqual([]);
        expect(r.evidence).toBeUndefined();
    });

    it('검색 토글을 켰어도 하지 않는다 — 이 턴의 말이 먼저다', async () => {
        const r = await build('검색하지 말고 최근 AI 동향을 네가 아는 대로 말해 줘', { webSearchEnabled: true });
        expect(mockSearch).not.toHaveBeenCalled();
        expect(r.sources).toEqual([]);
    });

    it('주소가 없으면 웹 토글을 끈 턴처럼 시점 한계 안내는 붙는다', async () => {
        const blocked = await build('오늘 뉴스는 웹 검색 하지 말고 네가 아는 대로 요약해 줘');
        const toggledOff = await build('오늘 뉴스 네가 아는 대로 요약해 줘', { explicitlyDisabled: true });
        expect(blocked.webSearchContext).not.toBe('');
        expect(blocked.webSearchContext).toBe(toggledOff.webSearchContext);
    });

    it('주소를 준 턴은 그 페이지가 근거다 — 안전망 안내를 붙이지 않는다(종전 주소 턴과 같다)', async () => {
        const blocked = await build('extract_webpage 로 https://example.com/news/today 를 그대로 읽어 줘. 웹 검색은 하지 마.');
        const before = await build('extract_webpage 로 https://example.com/news/today 를 그대로 읽어 줘.');
        expect(blocked.isCurrentEventsQuery).toBe(true); // 주소 속 news·today
        expect(mockSearch).not.toHaveBeenCalled();
        expect(blocked.webSearchContext).toBe('');
        expect(before.webSearchContext).toBe('');
    });
});

describe('막지 않은 턴은 종전 그대로', () => {
    it('시사 질의는 사전 검색을 한다', async () => {
        const r = await build('오늘 뉴스 요약해 줘');
        expect(mockSearch).toHaveBeenCalledTimes(1);
        expect(r.sources).toHaveLength(1);
    });

    it('요청과 금지가 함께면 금지가 메시지 전체에 걸리지 않는다 — 시사 질의 사전 검색을 한다', async () => {
        await build('오늘 뉴스는 검색해 줘. 광고 사이트는 검색하지 마.');
        expect(mockSearch).toHaveBeenCalledTimes(1);
    });

    it('검색 결과가 없을 때의 부탁은 금지가 아니다', async () => {
        await build('오늘 뉴스 찾아 줘. 검색 결과가 없으면 말해 줘');
        expect(mockSearch).toHaveBeenCalledTimes(1);
    });
});
