/**
 * 사전 웹 검색 — 첨부로 결과물을 만드는 요청은 "현재·지금·최근" 한 낱말로 시사 질의가 되지 않는다.
 * 배경: 이미지를 주고 pptx 를 만들어 달라는 긴 지시문의 "현재" 때문에 앞부분이 검색어가 되어 무관한 결과 1만 5천 토큰이 실렸다.
 */
jest.mock('../search-orchestrator', () => ({
    performWebSearch: jest.fn(async () => [{ title: '글', url: 'https://unrelated.example/1', snippet: '글' }]),
}));

import { CURRENT_EVENTS_KEYWORDS, CURRENT_EVENTS_TIME_WORDS } from '../../../sockets/ws-chat-locales';
import { buildWebSearchContext } from '../build-search-context';
import { performWebSearch } from '../search-orchestrator';

const mockSearch = performWebSearch as jest.MockedFunction<typeof performWebSearch>;
const build = (message: string, o: { hasAttachments?: boolean; userLang?: string; webSearchEnabled?: boolean } = {}) =>
    buildWebSearchContext({ message, userLang: o.userLang ?? 'ko', webSearchEnabled: o.webSearchEnabled ?? false, hasAttachments: o.hasAttachments });

beforeEach(() => mockSearch.mockClear());

it.each([
    ['ko', '이 이미지로 pptx 파일 만들어줘. 현재 조성은 그대로 둬'],
    ['ko', '최근 매출 파일이야. 지금 양식대로 엑셀 파일로 만들어줘'],
    ['en', 'Create a pptx file from this image and keep the current key'],
])('%s 첨부로 결과물을 만드는 요청은 검색하지 않는다 — %s', async (userLang, message) => {
    const r = await build(message, { hasAttachments: true, userLang });
    expect(r).toMatchObject({ isCurrentEventsQuery: false, webSearchContext: '', sources: [], searched: false });
    expect(mockSearch).not.toHaveBeenCalled();
});

it('주제어(뉴스·선거 등)가 있으면 첨부가 있어도 종전대로 검색한다', async () => {
    expect((await build('이 양식으로 최근 선거 결과를 엑셀 파일로 만들어줘', { hasAttachments: true })).isCurrentEventsQuery).toBe(true);
    expect(mockSearch).toHaveBeenCalledTimes(1);
});

it('첨부가 없거나 결과물을 달라는 말이 아니면 종전과 같다', async () => {
    expect((await build('현재 환율로 표를 엑셀 파일로 만들어줘')).isCurrentEventsQuery).toBe(true);
    expect((await build('이 사진 속 건물 현재 이름이 뭐야?', { hasAttachments: true })).isCurrentEventsQuery).toBe(true);
    expect(mockSearch).toHaveBeenCalledTimes(2);
});

it('사용자가 켠 웹 검색은 그대로 돈다', async () => {
    await build('이 이미지로 pptx 파일 만들어줘. 현재 조성은 그대로 둬', { hasAttachments: true, webSearchEnabled: true });
    expect(mockSearch).toHaveBeenCalledTimes(1);
});

it('때를 가리키는 말은 모두 시사 낱말 목록에 있는 말이다', () => {
    const all = new Set(Object.values(CURRENT_EVENTS_KEYWORDS).flat());
    expect([...CURRENT_EVENTS_TIME_WORDS].filter((w) => !all.has(w))).toEqual([]);
});
