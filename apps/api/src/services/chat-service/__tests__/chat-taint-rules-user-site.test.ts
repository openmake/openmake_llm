/**
 * 채팅 승인 taint 완화 ③ — 사용자가 이 메시지에 직접 쓴 `site:` 의 사이트를 읽는 페이지 읽기는 오염 문맥이어도 묻지 않는다(chat-taint-rules.readsUserSite).
 *
 * 배경(2026-12-06 운영 v1.162.11 라이브 A-2): "site:forum.cosmos.network 최근 한 달 주요 논의를 검색해서 세 가지만 알려줘"(주소 없음) 에서 범위 검색 3회 뒤
 * `extract_webpage https://forum.cosmos.network/latest` 가 승인 카드를 117초 기다리다 자동 거절됐다 — 그 주소는 검색 결과에 그대로 있지 않았고(#2298 불해당),
 * 사용자가 주소를 적지 않았다(#2293 불해당). 거절 뒤 모델은 `site:` 없이 검색해 범위 밖 출처 28개를 답에 섞었다. 사용자 결정 "승인 없이 읽게 해".
 * 근거는 사용자 원문의 `site:` 뿐이고, 넓은 도메인·내부 주소는 근거가 아니며, 경로·쿼리에 데이터 꼴이 있거나 쿼리 붙은 읽기가 상한을 넘으면 묻는다.
 */
import { batchTaintJudge, readsUserSite, taintApplies, type TaintedQueryBudget } from '../chat-taint-rules';
import { CHAT_TOOL_APPROVAL } from '../../../config/chat-approval';
import { exactUrlKey } from '../../../config/message-urls';

const LIVE = 'site:forum.cosmos.network 최근 한 달 주요 논의를 검색해서 세 가지만 알려줘';
const cfg = CHAT_TOOL_APPROVAL.USER_SITE_READ as {
    TOOLS: ReadonlySet<string>; QUERY_MAX_CHARS: number; MAX_QUERY_READS: number; BROAD_DOMAINS: ReadonlySet<string>;
};
const DEFAULTS = { TOOLS: cfg.TOOLS, QUERY_MAX_CHARS: cfg.QUERY_MAX_CHARS, MAX_QUERY_READS: cfg.MAX_QUERY_READS, BROAD_DOMAINS: cfg.BROAD_DOMAINS };
const TAINT_ENABLED = CHAT_TOOL_APPROVAL.TAINT_ENABLED;

const ctx = (said: string, results: string[] = []) => ({ said, searchResultUrls: new Set(results.map((u) => exactUrlKey(u) as string)) });
const exempt = (url: string, said = LIVE, name = 'extract_webpage') => !taintApplies(name, { url }, ctx(said));

beforeEach(() => {
    Object.assign(cfg, DEFAULTS);
    (CHAT_TOOL_APPROVAL as { TAINT_ENABLED: boolean }).TAINT_ENABLED = true;
});
afterAll(() => {
    Object.assign(cfg, DEFAULTS);
    (CHAT_TOOL_APPROVAL as { TAINT_ENABLED: boolean }).TAINT_ENABLED = TAINT_ENABLED;
});

describe('readsUserSite — 운영 모양과 정상 읽기', () => {
    it('운영 회귀(A-2): 사용자가 site:forum.cosmos.network 를 쓴 메시지에서 그 포럼의 /latest 읽기는 묻지 않는다', () => {
        expect(readsUserSite('extract_webpage', { url: 'https://forum.cosmos.network/latest' }, LIVE)).toBe(true);
        expect(exempt('https://forum.cosmos.network/latest')).toBe(true);
    });

    it('같은 사이트의 정상 화면 — 글·분류·첫 화면·www·끝 슬래시·짧은 쿼리(page·period·order), web_scrape', () => {
        for (const url of [
            'https://forum.cosmos.network/t/proposal-draft-update-the-blocks-per-year-parameter/17664',
            'https://forum.cosmos.network/t/some-topic/17700/3',
            'https://forum.cosmos.network/c/hub/5',
            'https://forum.cosmos.network/',
            'https://forum.cosmos.network',
            'https://www.forum.cosmos.network/latest',
            'http://forum.cosmos.network/latest',
            'https://forum.cosmos.network/latest?page=2',
            'https://forum.cosmos.network/top?period=monthly',
            'https://forum.cosmos.network/latest?order=activity&ascending=false',
            'https://forum.cosmos.network/latest#reply',
        ]) expect([url, exempt(url)]).toEqual([url, true]);
        expect(exempt('https://forum.cosmos.network/top', LIVE, 'web_scrape')).toBe(true);
    });

    it('경로 없는 site: 는 하위 도메인까지(검색 엔진의 site: 와 같다) — site:cosmos.network → forum.cosmos.network', () => {
        const said = 'site:cosmos.network 거버넌스 논의 정리해줘';
        expect(exempt('https://forum.cosmos.network/latest', said)).toBe(true);
        expect(exempt('https://cosmos.network/ecosystem', said)).toBe(true);
        // 상위 도메인은 아니다 — 사용자가 하위 도메인을 지목했으면 그 형제·상위는 묻는다
        expect(exempt('https://cosmos.network/ecosystem')).toBe(false);
        expect(exempt('https://stargate.cosmos.network/')).toBe(false);
    });

    it('site: 의 여러 꼴 — 대문자·따옴표·스킴·*.·www.·끝 문장부호·괄호·여러 개', () => {
        for (const said of [
            'SITE:Forum.Cosmos.Network 최근 논의',
            'site:"forum.cosmos.network" 최근 논의',
            'site:https://forum.cosmos.network 최근 논의',
            'site:*.cosmos.network 최근 논의',
            'site:www.forum.cosmos.network 최근 논의',
            '최근 논의 알려줘 site:forum.cosmos.network.',
            '(site:forum.cosmos.network) 최근 논의',
            'site:x.com/cosmoshub OR site:forum.cosmos.network 최근 논의',
        ]) expect([said, exempt('https://forum.cosmos.network/latest', said)]).toEqual([said, true]);
    });

    it('경로를 붙인 site: 는 같은 호스트의 그 경로와 그 아래만 — 다른 경로·닮은 경로·하위 도메인은 묻는다', () => {
        const said = 'site:github.com/openmake 최근 이슈 정리';
        expect(exempt('https://github.com/openmake', said)).toBe(true);
        expect(exempt('https://github.com/OpenMake/openmake_llm/issues/2300', said)).toBe(true);
        expect(exempt('https://github.com/openmake/openmake_llm/commit/8ba05eb32a0c4b1d9e7f6a5b4c3d2e1f0a9b8c7d', said)).toBe(true);
        expect(exempt('https://github.com/other/repo', said)).toBe(false);
        expect(exempt('https://github.com/openmakefake', said)).toBe(false);
        expect(exempt('https://gist.github.com/openmake/1', said)).toBe(false);
        expect(exempt('https://github.com/openmake/../attacker', said)).toBe(false); // URL 이 점 구간을 정규화한다
    });

    it('한 단계 아래의 하나뿐인 주인은 근거가 된다 — someone.github.io·example.co.kr', () => {
        expect(exempt('https://someone.github.io/post/1', 'site:someone.github.io 글 요약')).toBe(true);
        expect(exempt('https://www.example.co.kr/news/1', 'site:example.co.kr 소식')).toBe(true);
    });
});

describe('readsUserSite — 묻는 경우(근거가 아님)', () => {
    it('사용자가 지목하지 않은 곳 — 다른 호스트·닮은 호스트·user@·다른 포트·http(s) 아님', () => {
        for (const url of [
            'https://evil.example/collect',
            'https://forum.cosmos.network.evil.example/latest',
            'https://evilforum.cosmos.network.example/latest',
            'https://forum.cosmos.network@evil.example/latest',
            'https://user:pw@forum.cosmos.network/latest',
            'https://forum.cosmos.network:8443/latest',
            'ftp://forum.cosmos.network/latest',
            'not a url',
        ]) expect([url, exempt(url)]).toEqual([url, false]);
    });

    it('넓은 도메인은 근거가 아니다 — 최상위·국가 2단계·호스팅 도메인과 그 상위', () => {
        const cases: Array<[string, string]> = [
            ['site:com 최근 글', 'https://evil.com/c'],
            ['site:co.kr 뉴스', 'https://www.yna.co.kr/view/1'],
            ['site:go.kr 공고', 'https://www.mois.go.kr/frt/a01'],
            ['site:co.uk news', 'https://www.bbc.co.uk/news'],
            ['site:com.au news', 'https://www.abc.com.au/news'],
            ['site:github.io 정적 사이트', 'https://attacker.github.io/c'],
            ['site:blogspot.com 후기', 'https://attacker.blogspot.com/2026/12/post.html'],
            ['site:tistory.com 후기', 'https://attacker.tistory.com/12'],
            ['site:vercel.app 데모', 'https://attacker.vercel.app/c'],
            ['site:s3.amazonaws.com 버킷', 'https://bucket.s3.amazonaws.com/c'],
            ['site:amazonaws.com 버킷', 'https://bucket.s3.amazonaws.com/c'], // 넓은 도메인의 상위도 넓다
        ];
        for (const [said, url] of cases) expect([said, exempt(url, said)]).toEqual([said, false]);
    });

    it('넓은 도메인의 상위는 넓다 — 목록에 hub.cosmos.network 가 있으면 site:cosmos.network 는 근거가 아니다(형제 하나를 지목한 것은 근거)', () => {
        cfg.BROAD_DOMAINS = new Set([...DEFAULTS.BROAD_DOMAINS, 'hub.cosmos.network']);
        expect(exempt('https://forum.cosmos.network/latest', 'site:cosmos.network 논의')).toBe(false);
        expect(exempt('https://tenant.hub.cosmos.network/c', 'site:cosmos.network 논의')).toBe(false);
        expect(exempt('https://forum.cosmos.network/latest')).toBe(true);
    });

    it('IP 리터럴·내부용 이름은 근거가 아니다(SSRF 가드는 도구 안에서 따로 돈다)', () => {
        const cases: Array<[string, string]> = [
            ['site:127.0.0.1 관리', 'http://127.0.0.1/admin'],
            ['site:2130706433 관리', 'http://127.0.0.1/admin'],
            ['site:10.0.0.5 위키', 'http://10.0.0.5/wiki'],
            ['site:[::1] 관리', 'http://[::1]/admin'],
            ['site:localhost 관리', 'http://localhost/admin'],
            ['site:wiki.local 문서', 'http://wiki.local/a'],
            ['site:wiki.corp 문서', 'http://wiki.corp/a'],
            ['site:metadata.internal 정보', 'http://metadata.internal/latest'],
        ];
        for (const [said, url] of cases) expect([said, exempt(url, said)]).toEqual([said, false]);
        // 지목한 사이트여도 IP 리터럴 주소로 읽으면 묻는다
        expect(exempt('http://[::ffff:7f00:1]/latest')).toBe(false);
    });

    it('근거는 사용자가 직접 쓴 site: 뿐 — 문장 속 도메인 꼴 낱말·제외 연산자·주소 속 site:·다른 연산자는 아니다', () => {
        for (const said of [
            'forum.cosmos.network 에서 최근 한 달 주요 논의 알려줘',
            '-site:forum.cosmos.network 다른 곳 의견',
            'https://www.google.com/search?q=site:forum.cosmos.network 이거 결과 정리',
            'inurl:forum.cosmos.network 최근 논의',
            '코스모스 포럼 최근 논의',
        ]) expect([said, exempt('https://forum.cosmos.network/latest', said)]).toEqual([said, false]);
    });

    it('검색 결과·모델이 고른 검색어의 site: 는 근거가 아니다 — 오염 전 결과에 그 포럼 글이 있어도 다른 화면 읽기는 묻는다(그 글 그대로는 #2298)', () => {
        const c = ctx('코스모스 포럼 최근 논의', ['https://forum.cosmos.network/t/a/1']);
        expect(taintApplies('extract_webpage', { url: 'https://forum.cosmos.network/latest' }, c)).toBe(true);
        expect(taintApplies('extract_webpage', { url: 'https://forum.cosmos.network/t/a/1' }, c)).toBe(false);
    });

    it('경로·쿼리에 데이터 꼴 — 주소(리디렉트)·//·역슬래시·자격증명·토큰·이메일·도메인·긴 쿼리·잘못된 인코딩은 묻는다', () => {
        for (const url of [
            'https://forum.cosmos.network/clicks/track?url=https://evil.example/c',
            'https://forum.cosmos.network/login?next=//evil.example/c',
            'https://forum.cosmos.network/go?to=evil.example',
            'https://forum.cosmos.network/go?to=a%5Cb',
            'https://forum.cosmos.network/search?q=sk-live-9f8e7d6c5b4a3f2e1d0c9b8a',
            'https://forum.cosmos.network/search?q=a1b2c3d4e5f6a7b8c9d0e1f2',
            'https://forum.cosmos.network/search?q=kim.minsu@corp.example',
            'https://forum.cosmos.network/search?q=' + encodeURIComponent('회의록 출시일 3월 셋째 주 가격 동결 협력사 계약 해지 예정 인원'),
            'https://forum.cosmos.network/out/https://evil.example/c',
            'https://forum.cosmos.network/out/%2F%2Fevil.example/c',
            'https://forum.cosmos.network/u/kim.minsu@corp.example',
            'https://forum.cosmos.network/t/ghp_abcdefghijklmnop1234/1',
            'https://forum.cosmos.network/t/%E0%A4%A/1',
        ]) expect([url, exempt(url)]).toEqual([url, false]);
    });

    it('상한 안의 짧은 쿼리는 통과한다 — 결정적 규칙으로 막을 수 없는 남는 위험이라 쿼리 붙은 읽기 횟수로 묶는다(아래 batchTaintJudge)', () => {
        expect(exempt('https://forum.cosmos.network/search?q=bluebird')).toBe(true);
        expect(exempt('https://forum.cosmos.network/search?q=' + encodeURIComponent('블루버드 출시일'))).toBe(true);
    });

    it('QUERY_MAX_CHARS=0 이면 쿼리가 붙은 주소는 모두 묻는다(쿼리 없는 주소는 그대로 면제)', () => {
        cfg.QUERY_MAX_CHARS = 0;
        expect(exempt('https://forum.cosmos.network/latest?page=2')).toBe(false);
        expect(exempt('https://forum.cosmos.network/latest')).toBe(true);
    });

    it('완화 도구 목록을 비우면(CHAT_TOOL_APPROVAL_USER_SITE_READ_TOOLS=) 종전대로 묻고, 목록 밖 도구(web_crawl)는 묻는다', () => {
        expect(exempt('https://forum.cosmos.network/latest', LIVE, 'web_crawl')).toBe(false);
        cfg.TOOLS = new Set();
        expect(exempt('https://forum.cosmos.network/latest')).toBe(false);
        // 사용자가 적은 주소 완화(#2293)는 따로 돈다
        expect(exempt('https://forum.cosmos.network/latest', 'https://forum.cosmos.network 최근 논의')).toBe(true);
    });

    it('url 인자가 문자열이 아니면 묻는다', () => {
        expect(readsUserSite('extract_webpage', { url: 42 }, LIVE)).toBe(false);
        expect(readsUserSite('extract_webpage', undefined, LIVE)).toBe(false);
    });
});

describe('batchTaintJudge — 쿼리 붙은 site: 읽기 횟수 상한(한 답변)', () => {
    type Call = { name: string; args: Record<string, unknown> };
    const read = (url: string): Call => ({ name: 'extract_webpage', args: { url } });
    const judge = (calls: Call[], budget: TaintedQueryBudget, taintedAtStart = true, said = LIVE) =>
        batchTaintJudge(calls, { taintedAtStart, ctx: ctx(said), budget });

    it('한 배치에 몰아 불러도 쿼리 붙은 읽기는 상한(기본 3)까지만 묻지 않는다 — 쿼리 없는 읽기는 세지 않는다', () => {
        const calls = [
            read('https://forum.cosmos.network/latest?page=1'),
            read('https://forum.cosmos.network/latest'),
            read('https://forum.cosmos.network/latest?page=2'),
            read('https://forum.cosmos.network/top?period=monthly'),
            read('https://forum.cosmos.network/latest?page=3'),
            read('https://forum.cosmos.network/t/a/1'),
        ];
        const budget: TaintedQueryBudget = { used: 0 };
        const j = judge(calls, budget);
        expect(calls.map((c) => j.applies(c))).toEqual([false, false, false, false, true, false]);
        expect(budget).toEqual({ used: 0, siteQueryReads: 3 });
        expect(j.queryRule(calls[4])).toBeUndefined(); // 검색어 규칙의 문구가 아니라 일반 승인 문구
    });

    it('수는 배치를 넘어 이어진다(같은 객체 — 서브에이전트와 합계)', () => {
        const budget: TaintedQueryBudget = { used: 0, siteQueryReads: 2 };
        const a = read('https://forum.cosmos.network/latest?page=2');
        const b = read('https://forum.cosmos.network/latest?page=3');
        expect(judge([a], budget).applies(a)).toBe(false);
        expect(judge([b], budget).applies(b)).toBe(true);
        expect(budget.siteQueryReads).toBe(3);
    });

    it('오염되지 않은 배치는 세지도 묻지도 않는다 — 사용자가 적은 주소(#2293)로 면제되는 읽기도 세지 않는다', () => {
        const budget: TaintedQueryBudget = { used: 0 };
        const q = read('https://forum.cosmos.network/latest?page=2');
        judge([q], budget, false);
        expect(budget.siteQueryReads ?? 0).toBe(0);
        judge([q], budget, true, `${LIVE} https://forum.cosmos.network`);
        expect(budget.siteQueryReads ?? 0).toBe(0);
    });

    it('MAX_QUERY_READS=0 이면 쿼리 붙은 site: 읽기는 늘 묻는다', () => {
        cfg.MAX_QUERY_READS = 0;
        const q = read('https://forum.cosmos.network/latest?page=2');
        const plain = read('https://forum.cosmos.network/latest');
        const j = judge([q, plain], { used: 0 });
        expect([j.applies(q), j.applies(plain)]).toEqual([true, false]);
    });

    it('taint 를 끄면(TAINT_ENABLED=false) 세지 않는다', () => {
        (CHAT_TOOL_APPROVAL as { TAINT_ENABLED: boolean }).TAINT_ENABLED = false;
        const budget: TaintedQueryBudget = { used: 0 };
        judge([read('https://forum.cosmos.network/latest?page=2')], budget);
        expect(budget.siteQueryReads ?? 0).toBe(0);
    });
});

describe('넓은 도메인 목록 env — 기본에 더한다(지울 수 없다)', () => {
    const KEY = 'CHAT_TOOL_APPROVAL_USER_SITE_READ_BROAD_DOMAINS';
    afterEach(() => { delete process.env[KEY]; });
    const load = () => {
        let mod!: typeof import('../chat-taint-rules');
        jest.isolateModules(() => { mod = require('../chat-taint-rules'); });
        return mod;
    };

    it('더한 도메인(앞 *.·대소문자 정규화)은 근거가 아니다', () => {
        process.env[KEY] = ' *.Cosmos.Network ';
        const { readsUserSite: reads } = load();
        expect(reads('extract_webpage', { url: 'https://forum.cosmos.network/latest' }, 'site:cosmos.network 논의')).toBe(false);
        // 그 아래 하나를 지목한 것은 근거다(목록의 상위만 넓다)
        expect(reads('extract_webpage', { url: 'https://forum.cosmos.network/latest' }, LIVE)).toBe(true);
    });

    it('빈 값으로 기본 목록을 지울 수 없다', () => {
        process.env[KEY] = '';
        const { readsUserSite: reads } = load();
        expect(reads('extract_webpage', { url: 'https://attacker.github.io/c' }, 'site:github.io 예제')).toBe(false);
    });
});
