/**
 * 웹 검색을 하지 말라는 말 (L2 config, 2026-12-19). 판정은 tools/web-search/search-directive.
 *
 * 배경(운영 2026-12-19 v1.191.4, 로컬 모델): "extract_webpage 도구로 http://…/health 를 그대로 읽어 줘. 웹 검색은 하지 마." 가
 * 검색 요청 패턴(`WEB_SEARCH_INTENT_PATTERNS` 의 "웹 … 검색")에 걸려 첫 턴에 web_search 를 강제했고, 23곳을 읽느라 59초가
 * 걸린 뒤 출처 22개가 답에 붙었다. 요청 패턴은 말이 있는지만 보고 그 말이 부정되는지는 보지 않았다.
 *
 * 패턴은 "검색이라는 말 + 하지 말라는 말"을 한 덩어리로 잡는다 — 판정은 이 덩어리를 지운 나머지 글에 검색을 가리키는 말이
 * 남았는지로 금지가 메시지 전체에 걸리는지 본다("A 는 검색해 줘, B 는 검색하지 마" 는 요청이 남아 강제를 유지한다).
 * - 부정이 검색에 걸려야 한다: "하지 말아야 할 일을 검색해 줘" 는 부정이 다른 말에 걸려 잡지 않는다(검색이 먼저 와야 한다).
 * - "검색 결과가 없으면 말해 줘"·"no search results" 는 금지가 아니다(결과·엔진·창은 뒤보기로 뺀다).
 * - 이중 부정("검색하지 않으면 안 돼")은 잡지 않는다 — "않고·않아도" 만 받고 "않으면" 은 받지 않는다.
 * - 언어: 요청 패턴이 다루는 한국어·영어 + 사전 검색의 시사 낱말(`CURRENT_EVENTS_KEYWORDS`)이 다루는 일본어·중국어·독일어.
 *
 * ⚠️ 되추적 금지: 감지 앞단 정규식이 되추적하면 긴 글 하나가 API 전체를 멈춘다(v1.158.0 5천 자 18.8초). 빈칸 수량자(`\s*`·`\s+`)
 * 둘이 사이에 글자 없이 맞붙지 않게 쓴다 — 생략 가능한 낱말은 뒤에 자기 빈칸을 달고(`(?:(?:은|는)\s*)?`), 앞에 달지 않는다.
 * 넓은 창(`[^\n]{0,N}`)도 쓰지 않는다. 5만 자 시간 시험(search-directive.test)이 지킨다.
 *
 * @module config/web-search-negation
 */

/** 검색이라는 말 — "웹 검색"·"인터넷에서 검색"·"검색"·"웹서치"·"구글링"·도구 이름(web_search), 뒤에 "도구·기능" 이 붙어도 된다 */
const KO_SEARCH_WORD = String.raw`(?:(?:(?:인터넷|웹|온라인)\s*(?:(?:에서|으로|로|상)\s*)?)?(?:검색|검샏)|웹\s*서치|구글링|web_search)(?:\s*(?:도구|기능|툴))?`;
/** 검색 뒤 조사·강조 — 각자 뒤에 빈칸을 단다(되추적 금지) */
const KO_PARTICLE = String.raw`(?:(?:은|는|을|를|도|같은\s*(?:건|거|것은?))\s*)?(?:(?:절대로?|굳이|따로|아예|일절|더는)\s*)?`;
/** 하지 말라는 말 — "않으면"(이중 부정)·"금지어"(낱말)·"말고도"(~뿐 아니라)는 받지 않는다 */
const KO_PROHIBIT = String.raw`(?:하지\s*(?:마|말|않고|않은\s*채|않아도)|안\s*(?:하고|해도|하셔도|해야)|하면\s*안\s*(?:돼|되|됩)|해서는\s*안|(?:쓰|사용하|돌리|이용하|활용하)지\s*(?:마|말|않고)|없이|금지(?!어|된|되|당)|사절|불필요|생략하고|생략해|빼고|말고(?!도)|(?:할\s*)?필요\s*(?:(?:는|가|도)\s*)?없)`;

/** 영어 — 검색을 가리키는 말. 뒤에 결과·엔진·창 등이 붙으면 검색 행위가 아니다("why don't search engines index…") */
const EN_SEARCH_NOT_NOUN = String.raw`(?!\s*(?:engines?|results?|bars?|box(?:es)?|console|index(?:es)?|terms?|history|hits?|matches))`;
const EN_SEARCH_ACT = String.raw`(?:(?:web|internet|online)\s*search(?:es|ing)?|web_search|search(?:ing|es)?\b${EN_SEARCH_NOT_NOUN}|googl(?:e|ing)|look(?:ing)?\s+(?:it|this|that|them|anything|things)\s+up|brows(?:e|ing)(?:\s+the\s+(?:web|internet))?)`;

/**
 * 웹 검색 금지 표현. 판정 쪽이 전역(g) 복사본으로 메시지 안의 덩어리를 모두 찾는다 — 여기에는 g 를 달지 않는다.
 */
export const WEB_SEARCH_PROHIBITION_PATTERNS: readonly RegExp[] = [
    // 한국어 — "웹 검색은 하지 마"·"검색하지 말고"·"검색 없이"·"검색은 쓰지 말고"·"검색 금지"·"웹 검색 말고 …로"·"검색할 필요 없어"
    new RegExp(`${KO_SEARCH_WORD}\\s*${KO_PARTICLE}${KO_PROHIBIT}`),
    // 한국어 — "웹에서 찾아보지 마"·"인터넷에서 찾지 말고"
    /(?:인터넷|웹|온라인)\s*(?:(?:에서|으로)\s*(?:(?:는|도)\s*)?)?찾(?:아\s*보)?지\s*(?:마|말|않고)/,
    // 영어 — "don't search the web"·"do not look it up online"·"never google it"·"don't use web search"
    new RegExp(String.raw`\b(?:don['’]?t|do\s+not|never|no\s+need\s+to)\s+(?:(?:use|run|do|perform|try)\s+(?:(?:a|an|any|the)\s+)?)?${EN_SEARCH_ACT}`, 'i'),
    // 영어 — "without searching"·"without using web search"·"without looking it up"
    new RegExp(String.raw`\bwithout\s+(?:(?:a|an|any|the|using|doing|running)\s+(?:(?:a|an|any|the)\s+)?)?${EN_SEARCH_ACT}`, 'i'),
    // 영어 — "no web search"·"no searching" ("no search results" 는 아니다)
    new RegExp(String.raw`\bno\s+(?:(?:web|internet|online)\s*)?(?:search(?:ing|es)?|googling|browsing|web_search)\b${EN_SEARCH_NOT_NOUN}`, 'i'),
    // 영어 — "skip the web search"·"avoid googling"·"instead of searching"·"rather than looking it up"
    new RegExp(String.raw`\b(?:skip|avoid|forgo|instead\s+of|rather\s+than)\s+(?:(?:the|a|any|doing\s+a|using(?:\s+the)?)\s+)?${EN_SEARCH_ACT}`, 'i'),
    // 영어 — "web search is not needed"·"searching is unnecessary"
    /\b(?:(?:web|internet|online)\s*search(?:es|ing)?|web_search|search(?:ing)?|googling)\s+(?:(?:is|are)\s+)?(?:not\s+(?:needed|necessary|required|allowed|permitted)|unnecessary|forbidden|prohibited|off[-\s]limits)\b/i,
    // 일본어 — "ウェブ検索はしないで"·"検索せずに"·"検索なしで"·"検索不要"·"ネットで調べないで"
    /(?:(?:ウェブ|web|ネット|インターネット|オンライン)\s*(?:で\s*)?)?検索(?:\s*(?:ツール|機能))?\s*(?:(?:は|を|も)\s*)?(?:しないで|しなくて(?:いい|良い|も)|せずに|せず|するな|禁止|不要|なしで|無しで|なし|使わないで|使わずに)/i,
    /(?:ネット|ウェブ|インターネット)\s*で\s*調べ(?:ないで|ずに|なくて)/,
    // 중국어 — "不要搜索"·"别上网查"·"无需联网搜索"·"不使用网络搜索"
    /(?:不要|别|別|不用|无需|無需|不必|禁止|请勿|請勿|不需要)\s*(?:(?:上网|网上|在网上|联网|上網|網上)\s*(?:搜索|搜尋|检索|查找|查询|查|搜)|(?:(?:网络|網路|联网|网页)\s*)?(?:搜索|搜尋|检索|檢索))/,
    /不(?:要|用)?\s*使用\s*(?:(?:网络|網路|联网|网页)\s*)?(?:搜索|搜尋|检索)/,
    // 독일어 — "ohne Websuche"·"keine Internetsuche"·"nicht im Internet suchen"·"such nicht online"
    /\bohne\s+(?:(?:eine|die|jede)\s+)?(?:web|internet|online)?-?(?:suche|recherche)\b/i,
    /\bkeine\s+(?:web|internet|online)?-?(?:suche|recherche)\b/i,
    /\bnicht\s+(?:(?:im\s+(?:internet|netz|web)|online)\s+)?(?:suchen|googeln|recherchieren|nachschlagen)\b/i,
    /\bsuch(?:e|t)?\s+nicht\s+(?:im\s+(?:internet|netz|web)|online)\b/i,
] as const;

/**
 * 검색을 가리키는 말 — 금지 덩어리를 지운 나머지에 이 말이 남으면 금지는 그 대상에만 걸린 것으로 본다(메시지 전체 금지 아님).
 * 주소(URL)는 지우고 본다(`…/search?q=` 속 낱말은 말이 아니다). "찾아 줘"·"조사해 줘" 처럼 검색이라는 말이 없는 부탁은 넣지 않는다 —
 * "웹 검색은 하지 말고 내 문서에서 찾아 줘"·"검색하지 말고 아는 대로 조사해 줘" 는 금지가 메시지 전체에 걸린다.
 */
export const WEB_SEARCH_MENTION_PATTERNS: readonly RegExp[] = [
    /검색|검샏|웹\s*서치|구글링/,
    /(?:인터넷|웹|온라인)\s*(?:(?:에서|으로)\s*)?찾/,
    /\bsearch|\bgoogl|web_search|\blook\s+\S+\s+up\b/i,
    /検索/,
    /搜索|搜尋|检索|檢索|上网查|网上查/,
    /\bsuch(?:e|en|t|st)?\b|websuche|internetsuche|onlinesuche|\bgoogeln\b|\brecherchier/i,
] as const;
