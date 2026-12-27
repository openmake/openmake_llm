/**
 * 설치 요청 판정 규칙 — "<주소> 설치해줘" (L2 config). 판정 함수는 services/chat-service/install-intent.
 *
 * 설치 도구는 이 규칙에 걸린 턴에만 보인다(상시 노출 금지). 요청이 설치 하나뿐이면 모델을 거치지 않고 바로 부른다.
 *
 * @module config/install-intent
 */

/** 문장 속 주소 — 스킴 있는 주소, 스킴 없는 github.com, git@host:. 주소에 붙여 쓴 조사·동사에서 끊는다 */
export const INSTALL_URL_RE = /(?:(?:git\+https?|git\+ssh|https?|ssh|git|oci|local|internal):\/\/|(?:www\.)?github\.com\/|git@[\w.-]+:)[^\s"'`ㄱ-ㅎ가-힣ぁ-んァ-ヶ一-龥]+/gi;

/** 저장소 첫 화면·파일·폴더·릴리스가 아닌 github.com 화면(이슈·PR·설정…) — 설치할 것을 가리키는 주소가 아니다 */
export const GITHUB_OTHER_VIEW_RE = /github\.com\/[^/\s]+\/[^/\s]+\/(?!(?:tree|blob|raw|blame|edit|commit|releases|archive)(?:\/|$))[A-Za-z]/i;

/** 설치 요청 동사(명령형) — 이것만으로 설치로 본다. "설치된·설치했는데·설치 방법" 은 잡지 않는다 */
export const INSTALL_VERB_PATTERNS: readonly RegExp[] = [
    /설치\s*(?:좀\s*)?(?:해|하자|하고|부탁|진행|시켜|요청|바람|바랍|[.!~]*\s*$)/i,
    /깔아|인스톨/i,
    /\binstall\b/i,
    /インストール|安装|安裝|\binstallier(?:e|en)?\b/i,
];

/** 넓은 동사(추가·가져와·add) — 구성요소 종류가 함께 있을 때만. 없으면 "저장소에 기능 추가해줘" 같은 코딩 요청과 겹친다 */
export const INSTALL_BROAD_VERB_PATTERNS: readonly RegExp[] = [
    /(?:추가|등록|연결|연동|업데이트)\s*(?:좀\s*)?(?:해|하자|부탁)|가져와/i,
    /\b(?:add|import|connect|update|set\s*up)\b/i,
    /追加|添加|連携|連接|连接|更新|\b(?:hinzufügen|verbinden|aktualisieren)\b/i,
];

/**
 * 구성요소가 도구로 쓰이거나 상태를 말하는 모양 — "MCP 로 … 가져와", "using the … MCP",
 * "연결돼 있는지". 넓은 동사만으로 본 설치에서는 이 모양이면 설치 이야기로 보지 않는다.
 * "(으)로" 뒤에 등록·추가가 바로 오면("MCP 서버로 등록해줘") 설치이므로 제외한다.
 */
const INSTALL_COMPONENT = String.raw`(?:확장\s*프로그램|확장|플러그인|스킬|커넥터|서버|\bmcp\b|\bextensions?\b|\bplugins?\b|\bskills?\b|\bconnectors?\b|\bservers?\b|プラグイン|スキル|拡張機能|サーバー|插件|技能|扩展)`;
export const INSTALL_TOOL_USE_PATTERNS: readonly RegExp[] = [
    // 구성요소 + (으)로/에서 — 뒤에 등록·추가·연결 요청이 바로 오면 설치다
    new RegExp(`${INSTALL_COMPONENT}\\s*(?:으로|로|에서)(?!\\s*(?:등록|추가|연결|연동)\\s*(?:해|하자|부탁))`, 'i'),
    // 구성요소(을/를) 써서·통해·이용해·활용해 … 가져와 — 추가·등록·연결을 함께 말하면 설치일 수 있어 보지 않는다
    new RegExp(`^(?![\\s\\S]*(?:추가|등록|연결|연동))[\\s\\S]*${INSTALL_COMPONENT}\\s*(?:을|를)?\\s*(?:써서|통해|이용해|활용해)`, 'i'),
    // 구성요소에 연결해서 … — 이미 있는 것에 붙어 읽는 모양
    new RegExp(`${INSTALL_COMPONENT}\\s*에\\s*연결(?:해서|하고|한\\s*뒤|한\\s*후)`, 'i'),
    // using/with/use/via + 구성요소, 用 + 구성요소, 구성요소 + で
    new RegExp(`\\b(?:using|with|use|via)\\s+(?:the\\s+|a\\s+|an\\s+|this\\s+)?(?:[\\w-]+\\s+){0,2}?${INSTALL_COMPONENT}`, 'i'),
    new RegExp(`用\\s*(?:[\\w-]+\\s*)?${INSTALL_COMPONENT}`, 'i'),
    new RegExp(`${INSTALL_COMPONENT}\\s*で`, 'i'),
    // 상태를 말하는 말 — 연결돼/연결 확인/검증, 連携確認
    /연결돼|연결되어|연결\s*확인|연결\s*상태|확인용|검증입니다|검증용|連携確認|接続確認/i,
    // 넓은 동사가 명사로 쓰인 모양 — "업데이트 내역", "추가 방법"
    /(?:업데이트|추가|등록|연결)\s*(?:내역|내용|방법|기록|목록)/i,
];

/**
 * 구성요소를 설치 대상으로 분명히 말한 부분 — "MCP 서버 추가해주고", "add the MCP server",
 * "添加这个插件". 뒤에 도구·상태 표시가 함께 있어도(설치하고 바로 써 보려는 요청)
 * 설치 이야기로 본다. 읽기 요청의 "add a server section" 같은 말은 걸리지 않게 좁게 잡는다.
 */
export const INSTALL_TARGET_PATTERNS: readonly RegExp[] = [
    // 구성요소 … 추가·등록·연결해줘 — 사이에 읽기·이동 동사가 끼면 설치 대상이 아니다
    new RegExp(`${INSTALL_COMPONENT}\\s*(?:을|를|으로|로)?(?:(?!(?:해서|하고|열어|접속|가져와|읽어))[\\s\\S]){0,20}?(?:추가|등록|연결|연동)해(?:줘|주세요|주고|주십시오|줄래)`, 'i'),
    // 문장 앞·please·and 뒤의 add/import/connect + 구성요소
    new RegExp(`(?:^|\\bplease\\s+|\\band\\s+|,\\s*|\\b(?:can|could|would)\\s+you\\s+)(?:add|import|connect)\\s+(?:the\\s+|this\\s+|a\\s+|an\\s+|my\\s+)?(?:[\\w-]+\\s+){0,2}?${INSTALL_COMPONENT}`, 'i'),
    // 添加 … 插件, 構成要素を追加
    new RegExp(`添加[^，。]{0,12}?${INSTALL_COMPONENT}`, 'i'),
    new RegExp(`${INSTALL_COMPONENT}\\s*を\\s*(?:追加|登録|接続)`, 'i'),
];

/**
 * 읽은 내용을 다른 곳에 적어 달라는 어구 — "제목을 표에 추가해줘", "add the result … to my notes". 설치 동사를 세기 전에 지운다.
 * 설치를 놓치는 쪽이 더 나쁘므로 좁게 잡는다: 목록·설정·프로젝트·워크스페이스는 설치할 곳일 수 있어 넣지 않고,
 * 추가할 대상이 구성요소이거나 주소이면(지운 주소 자리에는 빈칸만 남는다) 지우지 않는다.
 */
export const INSTALL_ELSEWHERE_RE = new RegExp([
    String.raw`(?<!(?:${INSTALL_COMPONENT}\s*(?:을|를|도|좀)?|(?:^|\s)(?:을|를|도|좀)|^\s*|\s\s)\s*(?:(?:우리|내|제|팀|회사|회의|업무|구글|노션|엑셀)\s*)*)(?<![가-힣])(?:표|시트|노트|메모|문서|보고서|슬라이드|본문|캘린더|장바구니)에(?:다|도)?\s*(?:추가|등록)\s*(?:좀\s*)?(?:해|하|부탁)`,
    String.raw`\badd\s+(?:[\w-]+\s+){0,4}?(?:results?|outputs?|titles?|headings?|summary|contents?|text|data|numbers?|prices?|links?|details|findings|answers?|values?)\b(?:(?!${INSTALL_COMPONENT}|\b(?:add|install|import|connect)\b)[^.?!\n]){0,60}?\bto\s+(?:the|my|our|a|an|this)\s+(?:[\w-]+\s+)?(?:tables?|notes?|sheets?|spreadsheets?|docs?|documents?|slides?|reports?|pages?|emails?|calendar|cart)\b(?!\s+${INSTALL_COMPONENT})`,
].join('|'), 'gi');

/** 설치된 도구를 웹 화면에 붙여 읽는 말 — "connect the MCP to <주소> and get the title". 주소가 MCP 엔드포인트가 아닐 때만 본다 */
export const INSTALL_CONNECT_TO_PAGE_RE = new RegExp(
    String.raw`\bconnect\s+(?:(?:the|this|my|a|an)\s+)?(?:[\w-]+\s+){0,2}?${INSTALL_COMPONENT}(?:\s+[\w-]+)?\s+to\s+https?:\/\/\S+\s+(?:and|then)\s+(?:get(?!\s+it\b)|read|fetch|open|extract|grab)\b`, 'i');

/** 원격 MCP 서버를 붙여 달라는 부탁 — 주소가 MCP 엔드포인트 모양이면 종류를 적지 않아도 설치 요청이다 */
export const INSTALL_CONNECT_VERB_PATTERNS: readonly RegExp[] = [
    /(?:연결|연동|추가|등록)\s*(?:좀\s*)?(?:(?:해|시켜)\s*(?:줘|주세요|주십시오|주실|주시|줄래|달라|봐(?!도|야)|놔|둬|[.!~]*\s*$)|하자|부탁|해서|하고(?!\s*(?:나서|나니|나면|난|있)))/i,
    /\b(?:connect|add|register)\b/i,
    /接続|連携|追加|连接|連接|添加|\b(?:verbinden?|hinzufügen)\b/i,
];

/** MCP 엔드포인트 모양 — 호스트의 한 칸이 mcp 이거나 경로가 /mcp·/sse 로 끝난다. 문서 화면(/mcp/guide)은 아니다 */
export const MCP_ENDPOINT_URL_RE = /^https?:\/\/(?:(?:[\w-]+\.)*mcp\.[^/?#]+(?:\/(?:v\d+\/?)?)?|[^/?#]+(?:\/[^?#]*)?\/(?:mcp|sse)(?:\/v\d+)?\/?)(?:[?#]|$)/i;

export const INSTALL_COMPONENT_WORD_RE = /확장|플러그인|스킬|커넥터|\bmcp\b|\bextensions?\b|\bplugins?\b|\bskills?\b|\bconnectors?\b|プラグイン|スキル|插件|技能/i;

/** 부탁이 분명한 말 — 질문·검토가 섞여 있어도 도구는 보인다. "설치하고 나서·설치하고 있는데" 는 지난 일이다 */
export const INSTALL_REQUEST_RE = /(?:설치|추가|연결|인스톨)\s*(?:좀\s*)?(?:(?:해|시켜|진행해)\s*(?:줘|주세요|주십시오|줄래|달라)|부탁|해서|하고(?!\s*(?:나서|나니|나면|난|있)))|깔아\s*(?:줘|주세요)|^\s*install\b(?!\s+(?:fail|error))|\b(?:please|and|then)\s+install\b|インストールして|请安装|請安裝/i;

/** 질문·검토·코딩 문장 — 설치 동사가 있어도 스스로 부르지 않는다 */
export const INSTALL_INTENT_EXCLUDE_PATTERNS: readonly RegExp[] = [
    /방법|하는\s*법|어떻게|절차|가이드|매뉴얼|설명|알려|요약|정리해|분석|리뷰|검토|비교|차이|번역|왜\s|무엇|뭐야|뭔가요|어때|어떨/i,
    /(?:설치|추가)\s*해도\s*(?:되|될|괜찮|안전)|(?:설치|추가)\s*해야|(?:되나|될까|가능한가|가능해\?|할\s*수\s*있)/i,
    /(?:설치|추가)\s*(?:하지\s*마|하지\s*말|말고|없이)|안\s*(?:설치|깔)/i,
    // 설치 해제·이미 한 이야기·실패 보고·설치 스크립트
    /설치\s*(?:를\s*)?해제|アンインストール/i,
    /(?:설치\s*(?:를\s*)?해|깔아)\s*(?:봤|봐도|보니|서|도|놨|놓|뒀|둔|두었|준)|설치\s*하고\s*(?:나서|나니|나면|난|있)/i,
    /실패|(?:오류|에러)(?!\s*(?:추적|모니터|수집|분석))|안\s*(?:돼|되|됨|된)|失敗|エラー|失败|错误|報錯|报错|\b(?:fehler|fehlgeschlagen)\b/i,
    /\b(?:fail(?:s|ed|ing|ure)?|errors?(?!\s*[- ]?(?:track|monitor|report|log))|tried|trying|attempt(?:ed|ing)?|unable|cannot|can'?t|couldn'?t|won'?t|didn'?t)\b/i,
    /\binstall(?:\.(?:sh|ps1|py|js)|[\s-]+scripts?)\b/i,
    /이슈|풀\s*리퀘스트|\bpr\b|스크립트|코드를?\s*(?:작성|짜|수정)|도커|docker/i,
    /\b(?:how|why|what|explain|describe|summari[sz]e|review|compare|guide|steps|instructions?|documentation|should\s+i|can\s+i|is\s+it|don'?t|do\s+not|without)\b/i,
    /方法|どう|教えて|怎么|如何|什么|\b(?:wie|warum|anleitung|nicht|ohne)\b/i,
];

const COMPONENT = INSTALL_COMPONENT_WORD_RE.source;
const INSTALL = String.raw`설치|깔아|\binstall\b|インストール|安装|安裝|\binstallier(?:e|en)?\b`;

/** 주소 없이도 설치 도구를 보일 문장 — 모델이 주소를 묻거나 찾아서 부른다 */
export const INSTALL_TOOL_INTENT_PATTERNS: readonly RegExp[] = [
    new RegExp(String.raw`(?:${COMPONENT})[^\n]{0,40}?(?:${INSTALL}|업데이트해|\bupdate\b)`, 'i'),
    new RegExp(String.raw`(?:${INSTALL})[^\n]{0,40}?(?:${COMPONENT})`, 'i'),
    new RegExp(String.raw`(?:마켓플레이스|marketplace)[^\n]{0,30}?(?:${INSTALL})`, 'i'),
    // 붙여 넣은 MCP 설정
    /"(?:mcpServers|context_servers)"\s*:/,
    // 이름 설치 "플러그인@마켓플레이스 설치해줘"
    /(?:^|[\s`'"(])[A-Za-z0-9][A-Za-z0-9._-]*@[A-Za-z0-9][A-Za-z0-9._-]*[`'")]?[^\n]{0,15}?(?:설치|\binstall\b)/i,
];

/** 요청이 설치 하나뿐인지 볼 때 지우는 말 — 설치를 뜻하는 어구 */
export const INSTALL_PHRASE_RE = new RegExp([
    String.raw`(?:설치|추가|등록|연결|연동|업데이트|인스톨)\s*(?:좀\s*)?(?:(?:해|시켜|진행해)\s*(?:주세요|주십시오|주실래요|주시겠어요|주시겠습니까|줄래요?|줘요?|달라|봐(?:줘)?|놔(?:줘)?|둬)|하자|해라|해요?|부탁(?:해요?|드려요|드립니다|합니다)?|요청(?:합니다|드립니다)|바랍니다|바람)?`,
    String.raw`깔아\s*(?:주세요|줘요?)?|가져와\s*(?:주세요|줘요?)?`,
    String.raw`\b(?:(?:can|could|would)\s+you|i\s+want\s+to|let'?s|please|install|add|import|connect|update|set\s*up|for\s+me)\b`,
    String.raw`(?:[をにへ]\s*)?(?:インストール|追加|接続|連携|更新)(?:して(?:ください)?|お願いします)?|(?:请|請|帮我|幫我)?(?:安装|安裝|添加|连接|連接|更新)(?:一下)?`,
    String.raw`\bbitte\b|\b(?:installier(?:e|en)?|hinzufügen|verbinden?|aktualisieren)\b`,
].join('|'), 'giu');

/** 설치할 것을 가리키는 말 */
export const INSTALL_FILLER_RE = new RegExp([
    String.raw`이거|이것|이걸|저거|요거|좀|한번|바로|지금|부탁(?:해요?|드려요|드립니다|합니다)?|해\s*(?:주세요|줘요?)|주세요|줘요?`,
    String.raw`서버|스킬|플러그인|확장(?:\s*프로그램)?|커넥터|저장소|레포|주소|링크|깃허브|깃헙`,
    String.raw`\b(?:the|this|that|it|me|and|from|as|an?|to|my|mcp|servers?|skills?|plugins?|extensions?|connectors?|repo(?:sitory)?|url|link|github)\b`,
    String.raw`プラグイン|スキル|サーバー?|插件|技能|服务器|这个|這個|これ`,
    // 남은 조사
    String.raw`(?<![가-힣])(?:을|를|로|으로|은|는|이|가|의|에|에서)(?![가-힣])`,
].join('|'), 'giu');

/** 앞 답변의 후보 목록·설치 카드를 거슬러 찾는 범위 — 사이에 낀 다른 답변 수, 보는 메시지 수, 읽는 답변 길이 */
export const INSTALL_TALK_LOOKBACK = { OTHER_ANSWERS: 4, MESSAGES: 60, ANSWER_CHARS: 20_000 } as const;

/** 한 번에 고를 수 있는 수 — 넘으면 모델이 나눠서 처리한다. 보이는 후보 수보다 적어, 다 보이지 않은 목록의 "전부" 는 바로 부르지 않는다 */
export const INSTALL_PICK_MAX = 10;

/** 이름·번호 사이에 띄지 않고 낀 이음말("docsとblog"·"1번이랑6번") */
export const INSTALL_PICK_JOINER_RE = /(?<=[A-Za-z0-9]\s?(?:번|番|号|號|个|個)?)(?:이랑|랑|하고|과|와|と|や|和)(?=\s?[A-Za-z0-9])/gu;

/** 번호 뒤에 붙는 말 */
const NUMBER_TAIL = String.raw`(?:\s?(?:번(?:째)?|番(?:目)?|号|號|个|個))?(?:까지|まで)?(?:이랑|랑|하고|과|와|도|만|으로|로|을|를|은|는|이요|요|이|가|で|を|と|も|に|和)?`;
const NUMBER_EDGE = String.raw`(?![\p{L}\p{N}_/@-]|\.\d)`;

/** "2" · "2번으로" · "第2个" — 낱말·소수·버전의 일부는 번호가 아니다 */
export const INSTALL_PICK_NUMBER_RE = new RegExp(String.raw`(?<![\p{L}\p{N}._/@-])(?:第\s?)?(\d{1,3})${NUMBER_TAIL}${NUMBER_EDGE}`, 'gu');

/** "1~3" · "1번부터 3번까지" */
export const INSTALL_PICK_RANGE_RE = new RegExp(String.raw`(?<![\p{L}\p{N}._/@-])(\d{1,3})\s?(?:번|番)?\s?(?:~|～|–|—|-|…|부터|から|\bto\b|\bbis\b)\s?(\d{1,3})${NUMBER_TAIL}${NUMBER_EDGE}`, 'giu');

/** 후보 모두 */
export const INSTALL_PICK_ALL_RE = /(?<![가-힣])(?:전부|모두|전체)(?:\s*다)?(?:를|로)?(?![가-힣])|(?<![가-힣])다(?![가-힣])|\b(?:all|everything|alle|alles)\b(?:\s+of\s+them)?|全部|すべて|全て/giu;

/** 후보 둘을 모두 */
export const INSTALL_PICK_BOTH_RE = /(?<![가-힣])둘\s*다(?![가-힣])|\bboth\b|\bbeide\b|両方|两个都|兩個都/giu;

/** 고르는 말에 곁들이는 말 — 이것과 설치를 뜻하는 어구만 남으면 고르기뿐인 말이다 */
export const INSTALL_PICK_FILLER_RE = new RegExp([
    String.raw`(?<![가-힣])(?:도|만|랑|이랑|하고|와|과|및|그리고|또|더|요|이요|거|것|꺼|걸|거로|걸로|것으로|같이|함께|먼저|우선|그럼|그러면|이번엔|이번에는|다음은|다음으로|네|넵|응|할게요?|할래요?|하자|갈게요?|고를게요?|고르자|선택(?:할게요?|해\s*줘|해\s*주세요)?)(?![가-힣])`,
    String.raw`\b(?:also|too|as\s+well|then|now|next|ok(?:ay)?|yes|number|option|one|ones|i'?ll\s+(?:take|go\s+with)|i\s+want|go\s+with|let'?s|und|auch|nummer|ich\s+nehme)\b`,
    String.raw`お願いします|ください|にします|也要|我要|选|選|[をとも和也]`,
].join('|'), 'giu');

/** 고르는 말 사이의 부호 */
export const INSTALL_PICK_PUNCTUATION_RE = /[.!~,"'`*#&+·、，。：:()]/g;

/** 답변에 적힌 번호 목록의 줄 */
export const INSTALL_NUMBERED_LINE_RE = /^[ \t]{0,3}\d{1,3}[.)][ \t].*$/gm;

/** 남은 후보를 가리키는 말 — 무엇인지는 모델이 정한다 */
export const INSTALL_PICK_HINT_RE = /나머지|다른\s*(?:것|거|하나)|(?:첫|두|세|네|다섯)\s*번째|마지막|전부|모두|둘\s*다|\b(?:rest|others?|remaining|first|second|third|last|all|both)\b|残り|最後|最初|其他|剩下|最后|第[一二三四五]|\b(?:übrigen?|letzten?|ersten?|zweiten?)\b/iu;

/** 실행·설치 명령의 첫 단어 — 문장 안에서 명령이 시작하는 자리 */
export const INSTALL_COMMAND_IN_TEXT_RE = /(?:^|[\s:`])((?:npx|bunx|uvx|pnpm\s+dlx|yarn\s+dlx|pipx\s+run|uv\s+tool\s+run|(?:claude|codex|gemini|qwen|copilot|droid|opencode)\s+(?:mcp|plugin|extensions)|\/plugin)\s[^\n`]+)/i;

/** 명령 뒤에 붙은 문장 — 명령에는 쓰이지 않는 글자나 부탁하는 말이 나오면 거기서 끊는다 */
export const TRAILING_SENTENCE_RE = /\s*(?=[ㄱ-ㅎ가-힣ぁ-んァ-ヶ一-龥])[\s\S]*$|\s+(?:please|pls|thanks?|thank\s+you|for\s+me)[\s.!]*$/iu;
