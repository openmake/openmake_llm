/**
 * 서버 사전 검색 근거 — 첫 턴 web_search 강제를 대신할 수 있는 것은 "이 요청의 말로 검색해 결과 1건 이상을 모델 입력에 실은" 경우뿐이다.
 * 결과 0건·실패·건너뜀·안전망 문구는 근거를 만들지 않고(허위 성공 0), 충족은 같은 목적·같은 말·실제 전달을 모두 볼 때만이다.
 * 검색 호출만 대역이고 판정은 실제 코드다.
 */
jest.mock('../search-orchestrator', () => ({ performWebSearch: jest.fn() }));

import { buildWebSearchContext } from '../build-search-context';
import { performWebSearch } from '../search-orchestrator';
import { preSearchCoverage, preSearchMessageDigest, type PreSearchEvidence } from '../pre-search-evidence';
import type { ChatMessage } from '../../../llm';

const mockSearch = performWebSearch as jest.MockedFunction<typeof performWebSearch>;
const build = (message: string, webSearchEnabled: boolean, explicitlyDisabled = false) =>
    buildWebSearchContext({ message, userLang: 'ko', webSearchEnabled, explicitlyDisabled });

const ASK = '인터넷에서 오늘 일정 검색해 줘';
const BLOCK = '\n\n## 🔍 웹 검색 결과\n[출처 1] 일정 — https://news.example/a\n';

beforeEach(() => mockSearch.mockReset());

describe('근거 만들기(buildWebSearchContext) — 모델이 볼 결과가 있을 때만', () => {
    it('결과를 실었으면 근거: 이 말의 지문, 실은 블록 그대로, 실은 결과 수', async () => {
        mockSearch.mockResolvedValue([
            { title: 'A', url: 'https://a.example/1', snippet: 's' },
            { title: 'B', url: 'https://b.example/2', snippet: 't' },
        ] as never);
        const r = await build(ASK, true);
        expect(r.evidence).toEqual({ messageDigest: preSearchMessageDigest(ASK), block: r.webSearchContext, resultCount: r.sources.length });
        expect(r.evidence?.resultCount).toBe(2);
    });

    it('결과 0건은 검색 1회로 세지만(searched) 근거가 아니다 — 빈 결과의 허위 성공 0', async () => {
        mockSearch.mockResolvedValue([] as never);
        const r = await build(ASK, true);
        expect(r.searched).toBe(true);
        expect(r.evidence).toBeUndefined();
    });

    it('시사 질의의 결과 0건은 안전망 문구가 실리지만 근거가 아니다', async () => {
        mockSearch.mockResolvedValue([] as never);
        const r = await build('오늘 뉴스 알려줘', false);
        expect(r.webSearchContext).not.toBe(''); // 결과 없음 안내
        expect(r.evidence).toBeUndefined();
    });

    it('검색 실패·건너뜀은 근거가 아니다 — 오류의 허위 성공 0', async () => {
        mockSearch.mockRejectedValue(new Error('provider down'));
        expect((await build(ASK, true)).evidence).toBeUndefined();
        mockSearch.mockReset();
        expect((await build('안녕', false)).evidence).toBeUndefined();
        expect((await build(ASK, true, true)).evidence).toBeUndefined();
        expect(mockSearch).not.toHaveBeenCalled();
    });
});

describe('충족 판정(preSearchCoverage) — 같은 목적 · 같은 요청 · 실제 전달', () => {
    const evidence = (over: Partial<PreSearchEvidence> = {}): PreSearchEvidence => ({ messageDigest: preSearchMessageDigest(ASK), block: BLOCK, resultCount: 1, ...over });
    const sent = (...m: ChatMessage[]) => m;
    const delivered = sent({ role: 'system', content: `지시\n\n${BLOCK}` }, { role: 'user', content: ASK });
    const judge = (p: Partial<Parameters<typeof preSearchCoverage>[0]> = {}) =>
        preSearchCoverage({ forcedWebSearch: true, evidence: evidence(), message: ASK, sent: delivered, ...p });

    it('셋을 모두 보면 충족 — 블록이 사용자 턴에 실려도 같다', () => {
        expect(judge()).toBe('covered');
        expect(judge({ sent: sent({ role: 'system', content: '지시' }, { role: 'user', content: `${ASK}${BLOCK}` }) })).toBe('covered');
        expect(judge({ message: `  ${ASK}\n` })).toBe('covered'); // 앞뒤 공백은 같은 말
    });

    it('강제가 검색 의도에서 오지 않았으면(통합·계획 도구) 대신하지 않는다', () => {
        expect(judge({ forcedWebSearch: false })).toBe('not-search');
    });

    it('서버 근거가 없거나(클라이언트가 보낸 같은 글 포함) 결과가 없는 근거는 쓰지 않는다', () => {
        expect(judge({ evidence: undefined })).toBe('none');
        expect(judge({ evidence: evidence({ resultCount: 0 }) })).toBe('no-results');
        expect(judge({ evidence: evidence({ block: '  ' }) })).toBe('no-results');
    });

    it('다른 요청(다른 말)의 근거는 쓰지 않는다', () => {
        expect(judge({ message: '인터넷에서 내일 날씨 검색해 줘' })).toBe('other-request');
    });

    it('보낼 메시지에 블록이 없으면 모델은 결과를 보지 못했다 — 도구 결과·앞 답변에만 있어도 마찬가지', () => {
        expect(judge({ sent: sent({ role: 'system', content: '지시' }, { role: 'user', content: ASK }) })).toBe('not-delivered');
        expect(judge({ sent: sent({ role: 'assistant', content: BLOCK }, { role: 'tool', content: BLOCK }, { role: 'user', content: ASK }) })).toBe('not-delivered');
    });
});
