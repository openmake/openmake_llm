/**
 * 사전 웹 검색의 `searched` — 답의 검색 횟수(시안 D12)에 1회로 세는 근거. 검색을 실제로 돌려 응답을 받았을 때만 true
 * (결과 0건도 검색 1회), 건너뛴 턴 · 실패한 검색은 false. 검색 호출만 대역이고 판정은 실제 코드다.
 */
jest.mock('../search-orchestrator', () => ({ performWebSearch: jest.fn() }));

import { buildWebSearchContext } from '../build-search-context';
import { performWebSearch } from '../search-orchestrator';

const mockSearch = performWebSearch as jest.MockedFunction<typeof performWebSearch>;
const build = (message: string, webSearchEnabled: boolean, explicitlyDisabled = false) =>
    buildWebSearchContext({ message, userLang: 'ko', webSearchEnabled, explicitlyDisabled });

beforeEach(() => mockSearch.mockReset());

it('웹 검색을 켜고 결과가 있으면 searched — 출처도 함께', async () => {
    mockSearch.mockResolvedValue([{ title: 'A', url: 'https://a.example/1', snippet: 's' }] as never);
    const r = await build('파이썬 3.14 새 기능', true);
    expect(r.searched).toBe(true);
    expect(r.sources).toHaveLength(1);
});

it('결과가 0건이어도 검색은 한 번 했다', async () => {
    mockSearch.mockResolvedValue([] as never);
    const r = await build('파이썬 3.14 새 기능', true);
    expect(mockSearch).toHaveBeenCalledTimes(1);
    expect(r.searched).toBe(true);
    expect(r.sources).toEqual([]);
});

it('검색이 실패하면 세지 않는다', async () => {
    mockSearch.mockRejectedValue(new Error('provider down'));
    const r = await build('파이썬 3.14 새 기능', true);
    expect(r.searched).toBe(false);
});

it('검색하지 않은 턴(꺼짐 · 시사 아님)은 세지 않는다', async () => {
    expect((await build('안녕', false)).searched).toBe(false);
    expect((await build('오늘 뉴스', true, true)).searched).toBe(false);
    expect(mockSearch).not.toHaveBeenCalled();
});
