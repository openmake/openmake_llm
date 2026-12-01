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
    String.raw`(?:を\s*)?(?:インストール|追加|連携|更新)(?:して(?:ください)?|お願いします)?|(?:请|請|帮我|幫我)?(?:安装|安裝|添加|连接|連接|更新)(?:一下)?`,
    String.raw`\bbitte\b|\b(?:installier(?:e|en)?|hinzufügen|verbinden|aktualisieren)\b`,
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

/** 실행·설치 명령의 첫 단어 — 문장 안에서 명령이 시작하는 자리 */
export const INSTALL_COMMAND_IN_TEXT_RE = /(?:^|[\s:`])((?:npx|bunx|uvx|pnpm\s+dlx|yarn\s+dlx|pipx\s+run|uv\s+tool\s+run|(?:claude|codex|gemini|qwen|copilot|droid|opencode)\s+(?:mcp|plugin|extensions)|\/plugin)\s[^\n`]+)/i;

/** 명령 뒤에 붙은 문장 — 명령에는 쓰이지 않는 글자나 부탁하는 말이 나오면 거기서 끊는다 */
export const TRAILING_SENTENCE_RE = /\s*(?=[ㄱ-ㅎ가-힣ぁ-んァ-ヶ一-龥])[\s\S]*$|\s+(?:please|pls|thanks?|thank\s+you|for\s+me)[\s.!]*$/iu;
