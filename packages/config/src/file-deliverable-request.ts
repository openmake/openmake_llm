/**
 * 문서 파일 제작 요청 판정(위임 2단계) — **사용자가 지금 그 형식의 파일을 만들어 달라고 명령했음**이 분명한가.
 *
 * 참이면 채팅 모델 대신 에이전트 작업이 그 턴을 맡는다. 틀리면 평범한 대화를 가로채고, 놓치면 종전처럼 모델이 위임을 고를 수 있다.
 * 그래서 막을 문장을 모으지 않고 확정할 모양을 정한다 — 아래를 모두 통과해야 하고, 하나라도 걸리면 거짓이다.
 *  1. 메시지 전체에 코딩 이야기(언어·라이브러리 이름, 코드 글자)가 없다.
 *  2. 메시지의 **첫 부탁**이 파일 제작이다. 그 앞에는 인사나 첨부했다는 말만 올 수 있다 — 다른 부탁·설명·콜론이 앞서면 그 뒤는
 *     붙여 넣은 글이거나 여러 요구 중 하나일 수 있다. 목록의 한 항목도 같다.
 *  3. 그 문장이 제작 명령으로 끝난다. 도구·제품 이름이나 프로그램의 자료(배열·DB·API 응답)가 끼면 사용법이나 코딩 이야기라 뺀다.
 *     **프로그램의 어디에서 만들라는 말**(핸들러에서·유틸 폴더에·in the nightly batch)도 뺀다 — 파일을 받을 사람은 만들 자리를 말하지 않는다.
 *     csv 와 저장·내보내기·변환은 그런 이야기에서 흔한 말이라 **이번 턴에 첨부가 있을 때만** 받는다.
 *  4. 뒤따르는 말이 **그 파일의 조건이나 자료로 읽힌다**(목록·자료 줄·모양과 내용을 정하는 말). 다른 이야기로 넘어가면 앞의 부탁은
 *     옮겨 적은 문장이거나 거둔 말일 수 있다. 목록이 이어지는 긴 지시문은 받아들인다.
 *
 * 이번 턴에 첨부가 있으면 1·2·4 를 느슨하게 본다(attached-file-request) — 3 은 그대로다.
 * 한국어·영어가 아닌 말은 첨부가 있을 때만 확정한다(file-request-other-languages).
 *
 * @module file-deliverable-request
 */
import { isAttachedFileOrder, withdrawsOrder } from "./attached-file-request";
import { isAttachedFileOrderInOtherLanguage } from "./file-request-other-languages";
import {
  EN_DOCUMENT_FORMATS, EN_FILE_VERBS, EN_MODIFIERS, detectPresentationChatIntent, hasTaskDelegateIntent,
} from "./task-delegate-intent";

/** 부탁 한 문장의 길이 상한 — 이보다 길면 부탁이 아니라 붙여 넣은 글로 본다(긴 글에서 오래 걸리지 않게 하는 상한이기도 하다) */
const REQUEST_SENTENCE_MAX_CHARS = 300;

// ── 1. 코딩 이야기 ──────────────────────────────────────────────

const CODING_RES: readonly RegExp[] = [
  /```/,
  /(?<![a-z0-9])(?:python|java|javascript|typescript|js|ts|node|deno|react|vue|angular|svelte|php|ruby|perl|golang|rust|kotlin|scala|matlab|julia|vba|powershell|bash|shell|sql|mysql|mariadb|postgres(?:ql)?|sqlite|mongodb|c\+\+|c#|\.net|dotnet|pandas|numpy|polars|matplotlib|openpyxl|xlsxwriter|reportlab|weasyprint|puppeteer|playwright|selenium|latex|pandoc|docker|django|flask|fastapi|laravel|dataframe|npm|pip|sdk|regex|apache\s+poi|itext|pdfkit|[a-z]{2,}js|[a-z]+\.js)(?![a-z0-9])/i,
  /파이썬|자바|타입스크립트|리액트|노드\s*js|판다스|넘파이|오픈파이엑셀|스프링\s*부트|코틀린|스위프트|(?<![가-힣])(?:러스트|장고)|고랭(?!지)|플라스크|플러터|라텍(?!스)|레이텍|씨샵|데이터\s*프레임|딕셔너리|라이브러리|정규식|셀레니?움|매크로|아파치\s*포이|플레이라이트|퍼펫티어|파워\s*셸|비주얼\s*베이직|오토핫키|주피터|코랩|스트림릿|하스켈|엘릭서|델파이/,
  // 코드에나 나오는 글자 — 변수(df·to_excel·saveFile), 호출, 태그. "sales_data.csv" 같은 파일 이름은 아니다
  /(?<![\w.])(?:df\d?|[a-z]+(?:_[a-z0-9]+)+|[a-z]{2,}[A-Z][a-z]\w*)(?!\w|\.\w)|\w\(\)|=>|<\/?[a-z]+>|\bSELECT\s.{1,80}\sFROM\s/,
];

/** 코드의 자리를 부르는 이름 — 다른 뜻으로 거의 쓰지 않아 메시지 어디에 있어도 코딩 이야기다. 일상 뜻도 있는 이름은 CODE_PLACE_RE 가 본다 */
const CODE_PLACE_NAME_RE = new RegExp(
  "핸들러|컨트롤러|라우터|백\\s*엔드|프론트\\s*엔드|미들웨어|엔드\\s*포인트|리졸버|리듀서|웹\\s*훅|인터셉터|레포지토리|리포지토리|메서드|메소드|서블릿|뷰\\s*모델|트랜잭션|스케줄러|디스패처|로직(?!\\s*트리)"
  + "|(?<![a-z0-9])(?:handlers?|controllers?|routers?|back-?\\s?end|front-?\\s?end|middlewares?|endpoints?|resolvers?|reducers?|web\\s?hooks?|interceptors?|servlets?|view\\s?models?|cron(?:\\s?jobs?)?|schedulers?|dispatchers?|microservices?)(?![a-z0-9])", "i",
);

/** 파일 이야기가 프로그램의 요구사항이 되는 부탁 */
const PROGRAM_REQUEST_RE = /(?:코드|함수|스크립트|쿼리|클래스|프로그램|앱|어플|사이트|웹\s*페이지|홈페이지|기능|api|서버|봇|플러그인|모듈|컴포넌트|버튼)\s*(?:을|를|도|하나|좀)?\s*(?:짜|작성|만들|제작|구현|개발|추가|완성|고쳐|수정)/i;

// ── 2. 문장 나누기와 앞선 말 ─────────────────────────────────────

interface Sentence {
  text: string;
  /** 목록의 한 항목인가 — 여러 요구 중 하나이거나 파일의 조건이다 */
  listed: boolean;
}

const LIST_MARK_RE = /^(?:[-*•·▪◦‣□☐✓]|\(?\d{1,2}[.)]|[①-⑳]|\[[ x]?\])\s*(?=\S)/i;
/**
 * 따옴표 속 문장·인라인 코드·인용 줄 — 사용자가 부탁한 말이 아니다.
 * 여는 따옴표마다 다음 따옴표까지만 본다. 겹치는 반복(`[^”]*\s[^”]*`)으로 쓰면 긴 글에서 급격히 느려진다.
 */
const QUOTED_RE = /^[^\S\n\r\u2028\u2029]*>.*$|“(?=[^“”]*\s)[^“”]*”|‘(?=[^‘’]*\s)[^‘’]*’|「[^「」]*」|『[^『』]*』|"(?=[^"\n]*\s)[^"\n]*"|`[^`\n]*`|(?<=^|[\s(])'(?=[^'\n]*\s)[^'\n]*'/gm;

function sentencesOf(text: string): Sentence[] {
  return text.replace(QUOTED_RE, " ").split("\n").flatMap((line) => {
    const trimmed = line.trim();
    const listed = LIST_MARK_RE.test(trimmed);
    return trimmed.replace(LIST_MARK_RE, "").split(/(?<=[.!?。])\s+/)
      .map((s) => s.trim()).filter(Boolean).map((s) => ({ text: s, listed }));
  });
}

/** 남이 한 말·남에게 받은 글을 가리키는 말 — 뒤따르는 요청은 사용자의 것이 아닐 수 있다 */
const OTHERS_TEXT = "말|메일|메시지|문자|편지|요청|문의|댓글|티켓|공지|안내|과제|프롬프트|대화|톡|카톡";
const EN_OTHERS_TEXT = "e-?mails?|messages?|tickets?|requests?|letters?|comments?|prompts?|tasks?|assignments?|posts?|quer(?:y|ies)";
/** 부탁 앞에 와도 되는 말 — 인사, 재료를 붙였다는 말, 표의 한 줄. 그 밖의 말이 앞서면 확정하지 않는다 */
const NEUTRAL_LEAD_RES: readonly RegExp[] = [
  /^(?:안녕(?:하세요|하십니까)?|반가워요?|수고(?:하세요|하십니다|많으십니다)|저기요?|hi|hello|hey|good\s+(?:morning|afternoon|evening))(?:\s+(?:there|클로드|claude))?[\s,.!~]*$/i,
  new RegExp(`^(?![^\\n]*(?:${OTHERS_TEXT}))[^\\n?!:]{0,80}(?:첨부|업로드)\\s*(?:했(?:어요?|습니다)|합니다|해요|드립니다|드려요)[.~]*$`),
  new RegExp(`^(?![^\\n]*(?:${OTHERS_TEXT}))[^\\n?!:]{0,80}(?:올렸(?:어요?|습니다)|올립니다|붙였(?:어요?|습니다))[.~]*$`),
  new RegExp(`^(?![^\\n]*\\b(?:${EN_OTHERS_TEXT})\\b)(?:i|we)(?:['’]ve|\\s+have)?\\s+(?:just\\s+)?(?:attached|uploaded)\\b[^\\n?!:]{0,80}[.]?$`, "i"),
  /^\|.*\|$|\t/,
];

// ── 3-0. 도구 이름과 프로그램의 자료 ─────────────────────────────

/** 이름만으로 그 제품 이야기인 말 — "노션 페이지를 pdf 파일로 저장해줘" 는 그 제품의 사용법이다 */
const KO_PRODUCTS = "구글\\s*(?:스프레드\\s*시트|시트|문서|닥스|독스|드라이브|폼|설문지?|슬라이드|캘린더)|노션|카톡|카카오톡|슬랙|지라|컨플루언스|트렐로|에어테이블|팀즈|아웃룩|지메일|원노트|캔바|피그마|포토샵|일러스트레이터|아크로뱃|한컴|리브레\\s*오피스|챗\\s*gpt|챗지피티|지피티|제미나이|코파일럿|태블로|파워\\s*(?:쿼리|bi|오토메이트)|윈도우즈?|맥(?:북|os)|리눅스|우분투|아이폰|아이패드|안드로이드|갤럭시|크롬";
const EN_PRODUCTS = "jira|confluence|notion|trello|asana|airtable|salesforce|hubspot|quickbooks|acrobat|adobe|canva|figma|photoshop|google\\s+(?:sheets?|docs?|slides?|drive|forms?|calendar)|gmail|outlook|onenote|sharepoint|onedrive|dropbox|power\\s*(?:bi|query|automate)|tableau|libre\\s*office|open\\s*office|chatgpt|gemini|copilot|whatsapp|kakaotalk|macos|macbook|linux|ubuntu|iphone|ipad|android";
/** 다른 뜻도 있는 이름 — "on windows 11" 처럼 도구 자리에 올 때만 제품이다 */
const EN_PRODUCTS_IN_PLACE = "(?:on|in|with|using|from|via)\\s+(?:an?\\s+|my\\s+|the\\s+|microsoft\\s+)?(?:windows|mac|chrome|edge|safari|slack|teams|zoom)";
/** 프로그램이 다루는 자료 — 사람이 붙인 이름("신청자 리스트", "이 표")과 겹치는 낱말은 홀로 쓰일 때만 본다 */
const KO_PROGRAM_DATA = "배열|튜플|반환\\s*값|리턴|콘솔|위젯|크롤링|스크래핑|스크랩핑|디비|데이터\\s*베이스|테이블(?=[을를의로에]|\\s*(?:데이터|내용))|^리스트(?=[를의로에])";
const EN_PROGRAM_DATA = "arrays?|dict(?:s|ionary|ionaries)?|tuples?|widgets?|databases?|db|(?:web\\s*)?(?:scrap(?:ed?|ing)|crawl(?:ed|ing|er)?)|lists?\\s+of\\s+(?:dict|tuple|list|object|string)\\w*|from\\s+(?:a|the)\\s+list$";
const TOOL_OR_PROGRAM_DATA_RE = new RegExp(`${KO_PRODUCTS}|${KO_PROGRAM_DATA}|(?<![a-z0-9])(?:${EN_PRODUCTS}|${EN_PRODUCTS_IN_PLACE}|${EN_PROGRAM_DATA}|api)(?![a-z0-9])`, "i");

/** 일상 뜻도 있는 자리 이름 — "우리 서비스 소개서"·"a delivery route" 는 아니고 "서비스에서"·"in the route" 처럼 자리를 말할 때만 본다 */
const KO_CODE_PLACES = "서비스|프론트|워커|콜백|배치|(?<![가-힣])(?:잡|큐|훅)|모듈|컴포넌트|레이어|(?<!취약\\s?|소외\\s?|저소득\\s?)계층|파이프라인|어댑터|팩토리|퍼사드|픽스처|클라이언트|스레드|데몬|컨슈머|리스너|트리거|게이트웨이|컨테이너|런타임|객체|엔티티|모달|팝업|화면|액션|유스\\s*케이스|구독자|이벤트\\s*버스";
const EN_CODE_PLACES = "routes?|services?|workers?|callbacks?|event\\s+bus|message\\s+broker|bucket(?!\\s+list)|batch|jobs?|queue|hooks?|modules?|components?|(?:service|data|domain|storage|persistence|business|presentation)\\s+layer|adapters?|factory|facade|fixtures?|daemon|thread|consumer|listener|lambda|gateway|repository|repo|transaction|server|pipeline|dialog|modal|interactor|use\\s?case|saga|mapper|decorator|wrapper|serializer|(?:test|build|set-?up|deploy(?:ment)?|release|ci)\\s+(?:steps?|stages?|phase|suite|run)";
/** 일상의 자리로 쓰지 않는 이름 — 도구·서버·저장소. 문서의 주제일 수는 있어("쿠버네티스 교육 자료") 자리를 말하는 조사나 전치사가 붙을 때만 본다 */
const KO_INFRA_PLACES = "젠킨스|도커|쿠버네티스|에어플로우|레디스|카프카|엔진엑스|깃랩|깃(?![가-힣]*발)|스테이징|스토리지|데이터\\s*(?:레이크|웨어하우스)|버킷|브랜치|레포|서버|클러스터|인스턴스|람다|러너|파드|컴포넌트|런타임|데몬|컨슈머|리스너|엔티티|콜백|픽스처|어댑터|(?<![a-z0-9])(?:s3|aws|gcs|gcp|ec2|k8s|ci|git)";
const EN_INFRA_PLACES = "jenkins|kubernetes|k8s|s3|aws|gcs|gcp|azure|ec2|airflow|redis|kafka|nginx|terraform|ansible|heroku|vercel|netlify|supabase|firebase|github|gitlab|bitbucket|git|staging|prod|ci(?:\\/cd)?|rails|spring\\s+boot|symfony|servers?|clusters?|container|pod|(?:main|master|dev|develop|feature|release)\\s+branch";
const INFRA_PLACE_RE = new RegExp(
  `(?:${KO_INFRA_PLACES})\\s*(?:(?:이미지|컨테이너|볼륨|잡|안|내부|쪽|위)\\s*)?(?:에서|에다가?|에|으로|로|마다)(?=\\s)`
  + `|\\b(?:in|into|inside|within|from|at|on|onto|to|by|via|through|with|using)\\s+(?:(?:the|an?|our|my|this|that|each|every)\\s+)?(?:[\\w'’-]+\\s+){0,2}?(?:${EN_INFRA_PLACES})(?![a-z0-9-])`, "i",
);
const CODE_PLACE_RE = new RegExp(
  `(?:${KO_CODE_PLACES})\\s*(?:(?:안|내부|쪽|단)\\s*)?(?:에서|에다가?|(?:안|쪽|단)에)|서비스\\s*(?:레이어|계층|단|클래스|객체)`
  + `|\\b(?:in|inside|within|from|at|on|by|via|during|after)\\s+(?:(?:the|an?|our|my|this|that|each|every)\\s+)?(?:[\\w'’-]+\\s+){0,3}?(?:${EN_CODE_PLACES})(?![a-z0-9])`, "i",
);

// ── 3. 한국어 제작 명령 ──────────────────────────────────────────

/** 이 낱말로 만들어 달라면 파일인 형식 — 채팅 글로는 줄 수 없다 */
const FILE_ONLY_FORMATS = "엑셀|스프레드시트|xlsx|pdf|pptx|docx";
/** "파일"·"저장" 을 함께 말해야 파일인 형식 — 글로도 줄 수 있거나(csv) 낱말이 넓다(ppt 는 채팅 발표자료, word·doc 은 다른 뜻) */
const AMBIGUOUS_FORMATS = "csv|ppt|doc|워드|word|파워포인트|powerpoint|excel";
/** 형식 낱말 하나 — 영문은 낱말 경계를 본다("docker" 의 doc 을 문서로 읽지 않게) */
const FORMAT_WORD_RE = new RegExp(`(?<![a-z0-9_-])\\.?(?:(?<fileOnly>${FILE_ONLY_FORMATS})|${AMBIGUOUS_FORMATS})(?![a-z0-9])`, "gi");
/** 형식 낱말 앞의 말이 가리키는 것이 이미 있는 파일인가("첨부한 pdf", "이 엑셀") */
const EXISTING_FILE_BEFORE_RE = /(?:^|\s)(?:첨부(?:한|된|의)?|올린|보낸|업로드(?:한|된)|기존|원본|이|그|저|위|해당|방금)\s+$/;

/** 형식 낱말에 바로 붙는 말 — 닫는 괄호·따옴표와 확장자 표기("PowerPoint(.pptx)") */
const FORMAT_SUFFIX = `[)\\]"'”’]*(?:\\s*\\(\\.?[a-z]{3,4}\\))?`;
/** 만들 것이 파일이라고 말하는 낱말. pptx 는 슬라이드가 곧 그 파일의 내용이다 */
const FILE_WORD = "(?<file>\\s*(?:형식\\s*의?\\s*)?(?:(?![가-힣]*(?:고|해서|아서|어서|는|은|한|된|를|을|의|로|에)\\s)[가-힣]{2,6}\\s+)?(?:파일|문서)(?:\\s*(?:하나|한\\s*개|\\d+\\s*개)만?)?|\\s*(?:슬라이드|발표\\s*자료)(?:\\s*\\d+\\s*(?:장|페이지))?)?";
/** 형식과 동사 사이에 끼어도 만들 것이 바뀌지 않는 말 — 다른 명사(파서·요약·표)가 오면 그것이 만들 것이다 */
const FILLER = "(?:\\s*(?:새로|다시|하나|각각|모두|전부|바로|직접|좀|꼭|반드시|잘|따로|별도로|보기|정리(?:해서|하여|해)|옮겨서?|[가-힣]{1,6}게)(?=\\s))*";
/** "pdf 로·pptx 파일로 …" — 결과의 형식을 말한다 */
const AS_FORMAT_RE = new RegExp(`^${FORMAT_SUFFIX}${FILE_WORD}\\s*(?:으로|로)도?${FILLER}\\s*(?<verb>만들|생성|작성|제작|저장|변환|출력|내보내|뽑)`, "i");
/** "엑셀 파일을·pdf …" — 형식이 곧 만들 것이다. 저장·변환·출력은 빼야 한다("csv 파일 출력해줘" 의 파일은 입력이다) */
const FORMAT_OBJECT_RE = new RegExp(`^${FORMAT_SUFFIX}${FILE_WORD}\\s*(?:을|를|도)?${FILLER}\\s*(?<verb>만들|생성|작성|제작)`, "i");

/** 첨부를 다른 형식으로 옮기는 말까지 — 재료가 이번 턴에 있으면 "엑셀로 정리해 줘"·"워드로 옮겨 줘"·"엑셀로 줘" 도 파일을 달라는 말이다 */
const FROM_ATTACHMENT_RE = new RegExp(
  `^${FORMAT_SUFFIX}${FILE_WORD}\\s*(?:으로|로)도?${FILLER}\\s*(?<verb>만들|생성|작성|제작|저장|변환|전환|출력|내보내|뽑|정리|옮겨|옮기|바꿔|타이핑|합쳐|묶|그려|꾸며|(?=(?:줘|주|부탁)))`, "i",
);
/** 글로도 줄 수 있지만 첨부를 옮겨 달라면 파일인 형식 — ppt 는 채팅 발표자료와 겹쳐 뺀다 */
const FILE_FROM_ATTACHMENT_RE = /^\.?(?:csv|docx?|워드|word|excel)$/i;
/** "…만들어 주고 …", "…만들어 주시고, …" — 뒤에 조건이 이어진다 */
const AND_THEN_TAIL_RE = /^(?:어|아|해|하여)?\s*주(?:고|시고)(?=[\s,])/;

const GIVE = "(?:줘(?:요|봐요?|라)?|주라|주셈|죠|줬으면\\s*(?:좋겠(?:어요?|습니다|다)|해요?|합니다)|주세요|주십시오|줄래요?|주실래요?|다오|주시(?:겠어요|겠습니까|면\\s*(?:감사(?:하겠습니다|합니다|해요)|고맙겠(?:습니다|어요)|좋겠(?:습니다|어요)|됩니다|돼요)|기\\s*바랍니다|길\\s*(?:부탁드립니다|바랍니다)))";
/** 문장의 끝 — 뒤에 말이 더 붙으면("…만들어줘 를 영어로", "…만들어줘서 고마워") 부탁이 아니다. 인사와 괄호 속 조건은 붙을 수 있다 */
const END = "(?:\\s*\\([^()\\n]{0,80}\\))?[\\s.!~)\\]\"'”’:;^ㅎㅋㅠㅜ…]*(?:(?:감사(?:합니다|해요)|고마워요?|부탁해요?|부탁드(?:립니다|려요)|땡큐|please|thanks?(?:\\s+you)?)[\\s.!~^ㅎㅋㅠㅜ]*)?\\p{Extended_Pictographic}*\\s*$";
/** 동사 바로 뒤가 명령으로 끝난다 */
const COMMAND_TAIL_RE = new RegExp(
  `^(?:(?:어|아|해|하여)?\\s*(?:서\\s*)?(?:내\\s*|놔\\s*)?${GIVE}[?？]?|(?:어라|해라|하라|하세요|하십시오|하시오)|\\s*(?:을|를)?\\s*(?:좀\\s*)?(?:부탁(?:해요?|드(?:립니다|려요|리겠습니다|릴게요)|합니다)?|요청\\s*드(?:립니다|려요))|(?:어|아|해|하여)?\\s*(?:주실|줄)\\s*수\\s*있(?<ability>[^\\s?]{1,8}\\s*[?？]?))${END}`, "iu",
);
/** 명령 뒤에 마침표 없이 말이 이어진다("…만들어줘 항목은 식비, 교통비") — 이어진 말은 뒤따르는 문장과 같은 잣대로 본다 */
const COMMAND_RUN_ON_RE = new RegExp(`^(?:어|아|해|하여)?\\s*${GIVE}[\\s,~ㅎㅋㅠㅜ^]+(?<more>\\S.*)$`, "u");
/** 이어진 말이 앞말을 옮긴 것으로 만든다("…만들어줘 를 영어로", "…만들어줘 라고 했는데") */
const QUOTING_PARTICLE_RE = /^(?:(?:를|을|는|은|가|이|의|에|로|와|과|도|만|래|라)(?=[\s,.!?]|$)|라고|라는|하고|하는|하면|했|그랬|이랬|같은|처럼|말고)/;
/** "같은 품번이 두 번 나오면 …" — 앞말을 옮긴 것이 아니라 조건의 첫머리다 */
const SAME_THING_RE = /^같은\s+[가-힣A-Za-z0-9]+(?:이|가|은|는|을|를|에|끼리|별로)\s/;
/** 말끝이 짧은 요청("엑셀 파일 만들어", "PDF 파일 생성") — 사실을 적은 말과 모양이 같아 그것뿐인 메시지에서만 요청으로 본다 */
const SHORT_TAIL_RE = new RegExp(`^(?:어|해|자|하자)?${END}`, "iu");
/** 이어지는 요청("만들어서 보내줘", "저장하고 합계도 알려줘") — 지난 일("저장해서 보냈는데")이면 아니다 */
const THEN_REQUEST_RE = new RegExp(
  `^(?:(?:어서|아서|해서|하여)\\s+(?:[가-힣]+\\s+){0,2}?(?:보내|전달|제공|첨부|공유|올려|제출|건네)|하?고(?!\\s*(?:싶|있|나서|난|보니|서))|한\\s*(?:뒤|다음|후))`
  + `(?![^\\n]*(?:는데|[았었했렸]|더니|지만|니까|전에|대신|[는을]\\s*법))[^\\n]{0,30}${GIVE}${END}`, "iu",
);

/** 방법·까닭을 묻거나, 파일이 아니라 코드를 달라거나, 프로그램이 할 일을 적은 문장 */
const NOT_ORDER_RE = /방법|어떻게|왜(?:\s|$)|오류|에러|차이|수식|예제|json|xml|html|코드|함수|스크립트|쿼리/i;
/** 첨부를 옮기는 부탁에서는 수식·오류·차이가 파일의 내용일 때가 많다 */
const NOT_ORDER_FROM_ATTACHMENT_RE = /방법|어떻게|왜(?:\s|$)|json|xml|html|코드|함수|스크립트|쿼리/i;
/** 부탁 앞에 붙어 "프로그램이 그때 할 일" 로 만드는 말 */
const CONDITION_RE = /누르|클릭|버튼|사용자가|자동으로|매일|매주|매달|(?:(?<!가능)하|(?<!괜찮|있)으|되|르|오|나|리|주)면(?=\s)/;
/** 부탁보다 앞에서 말이 한 번 끊긴다 — 콜론·대시 뒤는 옮겨 적은 글이고, 앞의 부탁·전한 말은 이 문장이 그 일부라는 뜻이다 */
const BROKEN_LEAD_RE = /[:：;；](?=\s|$)|\s[-–—]\s|→|=>|^["'“‘「『<]|(?:줘|주세요|주십시오|해라|하세요|하십시오|라고|다고|달라|달래요?|하래요?)(?=[\s,])/;

/** 재료 — 이런 말로 끝나는 이름("9월 회의록", "가격표") */
const MATERIAL = "악보|사진|이미지|그림|표|차트|데이터|자료|내용|본문|목록|리스트|결과|기록|회의록|메모|노트|파일|문서|스캔본?|수치|숫자|통계|정보|조건|명단|일정|견적서?|영수증|계획서?|보고서|초안|원고|대본|스크린샷|캡처|가사|이력서|계약서|설문|답변|매출|내역|주소록|연락처|명함";
/** "~로·~에서·~를 써서" 앞에 오면 도구인 이름(다른 뜻도 있는 언어 이름 포함) — 그 밖의 말("바탕으로·월별로·회의에서")은 재료·기준·모양이다 */
const TOOL_BEFORE_PARTICLE_RE = /(?:^|\s)(?:구글|맥|엑셀|워드|파워포인트|excel|word|powerpoint|ai|인공지능|노드|루비|펄|줄리아|스칼라|루아|뷰|넥스트|스프링|레일즈|피닉스|도커|터미널|브라우저|서버|메모장|r|c|go)(?:으로|로|에서|(?:을|를)?\s*(?:써서|(?:이용|사용|활용)(?:해서?|하여|하고)))(?:만|도|는)?(?=[\s,]|$)/i;
/** 영문 낱말에 조사가 붙은 것 — 변수나 모르는 도구 이름일 수 있다. 문서 형식과 용지(a4), 대문자 줄임말(KPI·IR)은 아니다 */
const LATIN_NAME_RE = new RegExp(`(?<![\\w.])(?!(?:${EN_DOCUMENT_FORMATS}|word|excel|[ab]\\d)(?![a-z])|[\\w.-]+\\.[a-z]{2,4}(?![a-z0-9]))[A-Za-z]*[a-z][\\w.+#-]*\\s?(?:을|를|은|는|이|가|의|으로|로)(?=[\\s,])`, "i");

// ── 만들 장소 ────────────────────────────────────────────────────
// "야간 배치에서 엑셀 파일을 만들어줘"·"유틸 폴더에 …" 는 프로그램의 어느 자리에서 만들라는 말이다. 이름은 끝이 없어 두 가지로 가른다.
//  - 이름이 코드의 자리처럼 생겼으면(식별자·경로·폴더) 늘 막는다.
//  - 그 밖의 "X에서" 는 뒤에 꾸미는 동사가 오면 일상의 장소다("유치원에서 보낼 안내문"). 없으면 만드는 동사에 걸리는 장소라 막는다.

/** 파일 경로 — "/tmp", "./out", "src/jobs". 빗금으로 늘어놓은 말("name/date", "24/7")은 아니라서 이어 쓴 경로는 첫 폴더 이름으로 안다 */
const PATH_RE = /(?<![\w/.:])(?:(?:~|\.{1,2})?\/[a-z][\w.-]*|(?:src|apps?|libs?|dist|build|public|out(?:put)?|exports?|te?mp|var|assets|static|packages|services|scripts|tests?|docs|jobs|config|components|modules|utils)\/[a-z{])/i;
/** 식별자 — "ReportService", "exportJob". 제품처럼 굳은 이름은 아니다 */
const IDENTIFIER = "(?!(?:PowerPoint|YouTube|OneDrive|OneNote|LinkedIn|KakaoTalk|TikTok|WhatsApp|PayPal|GitHub|McDonald|iPhone|iPad|eBook)(?![a-z]))(?:[A-Z][a-z0-9]+(?:[A-Z][a-z0-9]*)+|[a-z]+[A-Z][A-Za-z0-9]*|\\w+_\\w+)";
const KO_IDENTIFIER_PLACE_RE = new RegExp(`(?<![\\w.])${IDENTIFIER}\\s*(?:(?:클래스|객체|파일|안|내부|쪽|밑|아래)\\s*)?(?:에서|에다가?|에)(?=\\s)`);
/** 영문 이름이 붙은 폴더("common 폴더에 넣을") — 뒤에 꾸미는 동사가 와도 프로그램의 자리다. "공유 폴더에 넣을 회의록" 은 아니다 */
const LATIN_FOLDER_PLACE_RE = /(?<![\w.])(?!(?:usb|pc)(?![a-z]))[a-z][\w.-]*\s*(?:폴더|디렉[터토]리|패키지|저장소|레포|네임스페이스)\s*(?:(?:안|내부|밑|아래|하위)\s*)?(?:에서|에다가?|에|으로|로)(?=\s)/i;
const KO_FOLDER_PLACE_RE = /(?:폴더|디렉[터토]리|루트|경로|패키지|저장소|레포|워크스페이스|네임스페이스)\s*(?:(?:(?:안|내부|밑|아래|하위)\s*)?(?:에서|에다가?|에|마다)|(?:안|내부|밑|아래|하위))(?=\s)/;
const EN_FOLDER_PLACE_RE = /\b(?:in|into|inside|within|under|to|at)\s+(?:[\w./-]+\s+){0,4}?(?:folder|directory|dir|(?:repo|repository|project)(?:\s+root)?|root|package|namespace|workspace)(?![a-z0-9])/i;
const EN_IDENTIFIER_PLACE_RE = new RegExp(`\\b(?:in|into|inside|within|under|from|at|on)\\s+(?:the\\s+)?${IDENTIFIER}(?!\\w)`);
/** 영문 소문자 이름의 자리("utils에 …") — 뒤에 꾸미는 동사가 오면 일상의 장소일 수 있다("cafe에서 쓸") */
const LATIN_PLACE_RE = new RegExp(`(?<![\\w.])(?!(?:${EN_DOCUMENT_FORMATS}|word|excel)(?![a-z]))[a-z][\\w.+#-]*\\s*(?:(?:안|내부|밑|아래)\\s*)?(?:에서|에다가?|에)(?=\\s)`, "g");

/** ㄴ·ㄹ 받침이나 "는" 으로 끝나지만 꾸미는 동사가 아닌 말 */
const NOT_ADNOMINAL_RE = /^(?:[달일월년분건말글물길날전반번안편돈문]|이번|지난|다음|오늘|내일|매일|매월|매년|매주|최근|주말|연말|월말|기말|평일|당일|전일|금일|작년|올해|파일|메일|매출|주문|회원|직원|인원|기간|시간|구간|월간|주간|연간|일간|사진|도면|화면|질문|답변|전문|본문|논문|원본|사본|견본|버전|현금|전달|배달|수출|지출|대출|과일|생일|요일|[월화수목금토일]요일|제출|교실|현실|사실|개인|본인|확인|승인|할인|라인|디자인|온라인|오프라인|요약본|빈|\S+[블플]|\S+[별단선원관권련론년건견편판문전반번산]|간단한|새로운|깔끔한|예쁜|같은|모든|어떤|이런|그런|저런|\d.*)$|(?:표|서|록|장|안|문|지|자료|결과|내용|이름|제목|항목|파일|메일|데이터|목록|일정|명단|내역|보고서)(?:은|는)$/;
/** "을·은" 으로 끝나는 말은 대개 조사가 붙은 이름이다("내역을") — 받침 있는 동사일 때만 꾸미는 말이다("붙을", "걷은") */
const CLOSED_STEM_RE = /(?:[있없먹읽걷받찾넣앉입신씻놓닫묶담남심닦잡적싶볶뽑접꽂싣얻믿쌓찍갚깎섞엮빗꺾듣물])[을은]$/;
function isAdnominal(word: string): boolean {
  if (NOT_ADNOMINAL_RE.test(word) || !/^[가-힣]+$/.test(word)) return false;
  if (/[을를은]$/.test(word)) return CLOSED_STEM_RE.test(word);
  const final = (word.charCodeAt(word.length - 1) - 0xac00) % 28;
  return /[는던]$/.test(word) ? word.length > 1 : final === 4 || final === 8;
}
/** 장소 뒤 네 낱말 안에 꾸미는 동사가 있는가("집에서 할 수 있는 운동", "텃밭에서 아이들이 키우는 작물") */
const isDescribed = (after: string): boolean => after.trim().split(/[\s,]+/).slice(0, 4).some(isAdnominal);

/** "X에서" 가 자료이거나 범위다("설문 결과에서", "2시에서 4시까지") */
const SOURCE_OR_RANGE_RE = new RegExp(`^(?:\\S*(?:${MATERIAL}|\\d[^\\s\\d]*)에서|첨부\\S*에서|\\S*에서(?:만|는|도)?\\s+\\S+(?:까지|사이)(?=\\s))`);
/** "X에" 의 X 가 때·범위·문서의 한 부분이다("주말에", "한 장에", "첫 시트에") — 만들 장소가 아니다 */
const NOT_A_PLACE_RE = new RegExp(`(?:[전후뒤중안때날주말일월년시분번끝밖외김]|동안|사이|시간|오전|오후|아침|점심|저녁|새벽|기간|이번|다음|지난번?|덕분|때문|대신|기준|처음|마지막|한꺼번|단번|가운데|[장쪽칸셀열행줄]|페이지|시트|슬라이드|제목|표지|본문|머리글|바닥글|양식|서식|목차|상단|하단|왼쪽|오른쪽|위|아래|옆|앞면|뒷면|${MATERIAL})에다?가?$`);
/** "X에" 가 만드는 동사가 아니라 그 앞의 다른 말에 걸린다("환경오염에 대해", "명단에 연락처 칸 넣어서") */
const BOUND_ELSEWHERE_RE = /^\s*(?:대해|관해|대하여|관하여|따라|맞춰|맞게|비해|의해|걸쳐|이어|관련)|(?:아서|어서|해서|여서|려고|하고|적고|넣고|있고|도록|면서|넣어|맞춰|담아|적어|모아|추가해|정리해|[가-힣]게)(?=\s)/;

/** 프로그램이 도는 때("빌드할 때 …", "로그인할 때마다") — 그 밖의 "…할 때" 는 바로 형식이 이어질 때만 그렇다("여행 갈 때 준비물 목록을" 은 아니다) */
const RUN_TIME_RE = /(?:빌드|배포|커밋|머지|푸시|컴파일|릴리스|로그인|로그아웃|실행|호출|구동|부팅|업로드|결제|가입|저장|종료|실패|만료|타임아웃|초기화|동기화|인덱싱|백업|(?:앱|어플|서버|세션|시스템|프로그램|프로세스)\S?\s*(?:시작|기동|재시작))\s*(?:할|될|하는|되는)?\s*(?:때|시점|시)(?:마다|에)?(?=\s)|(?:때|시점)(?:마다|에)?\s*$/;
/** 프로그램이 되풀이하는 일마다("요청마다", "배포 후") — "학생마다"·"행사 후" 는 아니다 */
const RUN_EVENT_RE = /(?:빌드|배포|커밋|머지|푸시|컴파일|릴리스|로그인|호출|요청|트랜잭션|동기화|인덱싱|백업|마이그레이션|(?<![a-z])(?:pr|api))\s*(?:(?:건|때|시)?\s*마다|(?:이|가)?\s*(?:완료|성공|실패|끝난|끝나고|완료된|성공한|실패한|된|한|[하되돌끝나]+기)?\s*(?:직?후|직?전|뒤)(?:에)?)(?=\s)|하루(?:에)?\s*(?:한|두|세|\d+)\s*번(?:씩)?\s*$|매\s*(?:요청|호출|실행|빌드|배포|커밋|로그인)\S*(?=\s)/i;

function namesMakingPlace(before: string): boolean {
  if ([KO_IDENTIFIER_PLACE_RE, LATIN_FOLDER_PLACE_RE, PATH_RE].some((re) => re.test(before))) return true;
  const after = (m: RegExpMatchArray): string => before.slice((m.index ?? 0) + m[0].length);
  const undescribed = (m: RegExpMatchArray): boolean => !isDescribed(after(m));
  const named = [KO_FOLDER_PLACE_RE, RUN_TIME_RE, RUN_EVENT_RE].map((re) => re.exec(before));
  return named.some((m) => m !== null && undescribed(m)) || [...before.matchAll(LATIN_PLACE_RE)].some(undescribed)
    || [...before.matchAll(/\S*에서(?:만|는|도)?(?=\s)/g)].some((m) => !SOURCE_OR_RANGE_RE.test(before.slice(m.index)) && undescribed(m))
    || [...before.matchAll(/\S*[가-힣]에(?:다가?)?(?=\s)/g)].some((m) => !NOT_A_PLACE_RE.test(m[0]) && !BOUND_ELSEWHERE_RE.test(after(m)) && undescribed(m));
}

function leadsToOwnFile(before: string): boolean {
  return !namesMakingPlace(before) && ![BROKEN_LEAD_RE, CONDITION_RE, TOOL_BEFORE_PARTICLE_RE].some((re) => re.test(before))
    && !LATIN_NAME_RE.test(before.replace(/\b[A-Z]{2,5}\b/g, ""));
}

/** 할 수 있느냐는 물음은 무엇을 만들지까지 말해야 부탁이다("엑셀 파일로 만들어 줄 수 있어?" 는 능력을 묻는 말이다) */
const HAS_OBJECT_RE = new RegExp(`[가-힣]{2,}(?:을|를)\\s|(?:이거|이걸|이것|그거|그걸|위|첨부한?)(?=\\s)|(?:${MATERIAL})\\s*$`);
/** 붙인 것을 재료로 가리키는 말("이 이미지로 CSV 파일 만들어 줄 수 있어?") — 첨부가 있으면 무엇으로 만들지 말한 것이다 */
const WITH_THIS_RE = new RegExp(`(?:^|\\s)(?:이|위|첨부한?|올린|보낸)\\s*(?:${MATERIAL})(?:으)?로\\s*$`);

/** 산출물을 정하는 줄("최종 결과: pptx 파일 생성", "결과물은 pptx 파일로 저장한다") — 명령하는 말끝이 없어도 만들 것을 정한 말이다 */
const DELIVERABLE_LINE_RE = /^(?:최종\s*|완성\s*)?(?:결과물?|산출물|출력물|제출물)\s*(?:은|는|:|：)\s*/;
const SPEC_TAIL_RE = new RegExp(`^(?:한다|(?:어|해)야\\s*(?:한다|합니다|함|해|된다|됩니다|됨)|\\s*(?:할\\s*)?것|)${END}`, "iu");

/** 재료가 이번 턴에 있어야 부탁인 동사 — 첨부가 없으면 다른 프로그램의 사용법이나 코딩 이야기일 때가 많다 */
const KO_NEEDS_ATTACHMENT_RE = /저장|변환|내보내/;

/** 판정에 쓰는 턴의 사정 */
export interface FileRequestTurn {
  /** 이번 메시지에 파일이나 이미지를 새로 붙였는가 — 모르면 붙이지 않은 것으로 본다 */
  hasAttachment?: boolean;
}

/** fromAttachment — 첨부를 재료로 한 부탁으로 읽는가(ordersFromAttachment). 동사와 형식을 넓게 본다 */
interface Reading extends FileRequestTurn {
  fromAttachment?: boolean;
}

type KoreanTail = "order" | "order-or-short" | "spec";

/** 이 문장이 문서 파일을 만들라는 말로 끝나는가 */
function koreanOrdersFile(sentence: string, kind: KoreanTail, turn: Reading): boolean {
  if ([turn.fromAttachment ? NOT_ORDER_FROM_ATTACHMENT_RE : NOT_ORDER_RE, TOOL_OR_PROGRAM_DATA_RE, CODE_PLACE_RE, INFRA_PLACE_RE].some((re) => re.test(sentence))) return false;
  for (const format of sentence.matchAll(FORMAT_WORD_RE)) {
    const before = sentence.slice(0, format.index);
    if (EXISTING_FILE_BEFORE_RE.test(before)) continue;
    const rest = sentence.slice(format.index + format[0].length);
    const made = (turn.fromAttachment ? FROM_ATTACHMENT_RE : AS_FORMAT_RE).exec(rest) ?? FORMAT_OBJECT_RE.exec(rest);
    if (!made?.groups) continue;
    const isFile = !!format.groups?.fileOnly || !!made.groups.file || (turn.fromAttachment && FILE_FROM_ATTACHMENT_RE.test(format[0]));
    if (!isFile && !/저장|내보내/.test(made.groups.verb)) continue;
    if (!turn.hasAttachment && (/csv/i.test(format[0]) || KO_NEEDS_ATTACHMENT_RE.test(made.groups.verb))) return false;
    const tail = rest.slice(made[0].length);
    if (kind === "spec") return SPEC_TAIL_RE.test(tail);
    if (!leadsToOwnFile(before)) return false;
    const command = COMMAND_TAIL_RE.exec(tail);
    if (command) return !command.groups?.ability || HAS_OBJECT_RE.test(before) || (!!turn.fromAttachment && WITH_THIS_RE.test(before));
    if (THEN_REQUEST_RE.test(tail) || (turn.fromAttachment && AND_THEN_TAIL_RE.test(tail))) return true;
    const more = COMMAND_RUN_ON_RE.exec(tail)?.groups?.more;
    if (more) return readsAsTerms([{ text: more, listed: false }]);
    if (kind === "order-or-short" && SHORT_TAIL_RE.test(tail)) return true;
  }
  return false;
}

// ── 3'. 영어 제작 명령 ───────────────────────────────────────────

const EN_FILE_ONLY = "xlsx|pdf|pptx|docx|excel|spreadsheet";
const EN_AMBIGUOUS = "csv|ppt|doc|word|powerpoint";
const EN_FILE_NOUN = "(?:\\s*\\(\\.?(?:xlsx|csv|pdf|pptx?|docx?)\\)|\\s+(?:files?|documents?|docs?|decks?|workbooks?|spreadsheets?|presentations?|slides)(?:\\s+files?)?)";
/** 형식이 꾸미는 문서("a PDF resume") — 화면 부품과 겹치는 이름(form·menu)은 뺀다 */
const EN_PDF_KIND = "(?:pdf|docx)\\s+(?:resume|cv|invoice|report|(?:cover\\s+)?letter|handout|flyer|brochure|certificate|worksheet|schedule|checklist|booklet)";
/** 만들 파일 — 파일이라고 말했거나, 형식 낱말만으로 파일인 것 */
const EN_FORMAT = `\\.?(?<![a-z0-9_-])(?=(?<csv>csv)?)(?:(?:${EN_FILE_ONLY}|${EN_AMBIGUOUS})(?<noun>${EN_FILE_NOUN})|(?<kind>${EN_PDF_KIND})|(?:${EN_FILE_ONLY}))(?![a-z0-9-])`;
/** 글 속에서 남이 할 일("an email asking them to send it as a pdf file", "a guide on opening it as an Excel file") — 만들 것은 그 글이다 */
const EN_NO_INNER_TASK = "(?!\\b(?:who|that|which|asking|telling|saying|saving|sending|exporting|converting|printing|(?:of|on|about|for|by|to)\\s+[a-z]+ing|to\\s+(?:save|send|submit|upload|export|convert|turn|print|share|open))\\b)";
const EN_OBJECT = `(?:${EN_NO_INNER_TASK}[^\\n.?!:;]|\\.(?=\\S)){0,120}?`;
const EN_ARTICLES = "(?:(?:an?|one|single|new|separate|editable|clean|nice|proper)\\s+)";
/** 만들 것의 재료가 문장에 들어 있는 꼴("this … as a docx file", "turn these notes into …")은 물음이어도 부탁이다 */
const EN_ORDER_RES: readonly { re: RegExp; hasObject: boolean; needsAttachment?: boolean }[] = [
  { re: new RegExp(`^(?:${EN_FILE_VERBS})\\s+(?:me\\s+|us\\s+)?${EN_MODIFIERS}${EN_FORMAT}(?<tail>.*)$`, "i"), hasObject: false },
  { re: new RegExp(`^give\\s+(?:me|us)\\s+${EN_MODIFIERS}${EN_FORMAT}(?<tail>\\s+(?:of|with|from|containing)\\s.*)$`, "i"), hasObject: false },
  { re: new RegExp(`^(?:${EN_FILE_VERBS}|give\\s+(?:me|us))\\b${EN_OBJECT}\\sas\\s+${EN_ARTICLES}{1,3}${EN_FORMAT}(?<tail>.*)$`, "i"), hasObject: true },
  { re: new RegExp(`^(?:turn\\b${EN_OBJECT}|(?:make|put)\\s+(?:this|these|that|it|them|my|the|our)\\b${EN_OBJECT})\\s(?:as|to|into)\\s+${EN_ARTICLES}{0,3}${EN_FORMAT}(?<tail>.*)$`, "i"), hasObject: true },
  { re: new RegExp(`^(?:convert|export|save)\\b${EN_OBJECT}\\s(?:as|to|into)\\s+${EN_ARTICLES}{0,3}${EN_FORMAT}(?<tail>.*)$`, "i"), hasObject: true, needsAttachment: true },
  { re: new RegExp(`^make\\s+(?:this|these|it|them)\\s+${EN_ARTICLES}{1,3}${EN_FORMAT}(?<tail>.*)$`, "i"), hasObject: true },
];
/** 부탁 앞에 붙는 말 — 인사, 재료("Using the attached image, …"), 공손한 말, 이어지는 부탁의 앞 절("Read the image and …") */
const EN_GREETING_RE = /^(?:(?:hi|hello|hey|ok(?:ay)?|sure|great|thanks)(?:\s+(?:there|claude))?[\s,!]+)+/i;
const EN_MATERIAL_LEAD_RE = /^(?:using|from|with|based\s+on)\s+(?:the|this|these|my|our|attached)\s[^\n.?!:;,]{0,80},\s*|^here(?:['’]s|\s+(?:is|are))\s+(?:the|my|our)\s[^\n.?!:;,]{0,60},\s*/i;
const EN_POLITE_RE = /^(?:(?:please|pls|plz|now|then|also|kindly)[\s,]+|(?:can|could|would|will)\s+(?:you|u)\s+(?:please\s+|pls\s+)?|(?:i|we)(?:\s+(?:want|need)|\s+would\s+like|['’]d\s+like)\s+you\s+to\s+)+/i;
const EN_FIRST_STEP_RE = /^(?:read|use|take|look|open|analy[sz]e|summari[sz]e|extract|translate|review|collect|combine|merge|organi[sz]e|gather|clean|tidy|sort|transcribe)\b[^\n.?!:;]{0,160}?\b(?:and|then)\s+(?:then\s+)?/i;
const EN_NOT_ORDER_RE = /\b(?:how|why|what|which|when|if(?!\s+possible)|whenever|does|did|code|scripts?|functions?|macros?|formulas?\s+(?:to|for|that)|programs?|quer(?:y|ies)|apps?|websites?|buttons?|api|json|xml|html|(?:(?:js|npm|node|open-?source|third-?party|external|pdf|excel)\s+|(?:using|with|via)\s+(?:an?|some|any)\s+(?:[\w-]+\s+)?)library|users?|clicks?|says?|automatically|(?:every|each)\s+(?:minute|hour|night)|every\s+(?:day|week|month))\b/i;

/** 형식 뒤에 이어져도 되는 말 — 그 파일의 내용이나 이름 */
const EN_TAIL_START_RE = /^(?:\s*$|\s+w\/\s|[\s,]+(?:with|from|(?:out\s+)?of|for|on|containing|based\s+on|that|to\s+(?:track|log|record|plan|organi[sz]e|compare)|(?:i|we)\s+can|named|called|titled|showing|listing|about|so|where|in|using|please|and\s+(?:then\s+)?(?:include|add|name|call|use|make|format|save|attach|put|highlight|sort|keep|bold|(?:give|send)\s+(?:me|it))|thanks?)\b)/i;
/** 형식 낱말뿐일 때("an excel that sums column A" 의 excel 은 수식일 수 있다) */
const EN_BARE_TAIL_START_RE = /^(?:\s*$|[\s,]+(?:with|from|(?:out\s+)?of|for|containing|based\s+on|named|called|titled|showing|listing|please|thanks?)\b)/i;
const EN_IN_OK_RE = /^(?:the|this|my|our|a|an|each|one|two|three|\d+|korean|english|japanese|chinese|spanish|french|german|landscape|portrait|colou?r|black|bold|room|hall|building|section|unit|alphabetical|chronological|date|descending|ascending|order|a[345]|usd|krw|euros?|dollars?)$/i;
/** 때("in May", "in 2027")와 고유명사 — "our trip to Rome in May", "a wedding in Busan". 도구 이름은 위의 목록과 INFRA_PLACE_RE 가 본다 */
const EN_MONTH_RE = /^(?:january|february|march|april|may|june|july|august|september|october|november|december|spring|summer|autumn|fall|winter|(?:19|20)\d\d)$/i;
/** 사람들이 모이거나 가는 일 — 뒤의 "in <소문자 이름>" 은 그 일이 있는 곳이다("our trip in yosemite") */
const EN_OCCASION_RE = /\b(?:trips?|vacation|holidays?|honeymoon|getaway|retreat|tour|visit|stay|hikes?|camp(?:ing)?|wedding|party|picnic|barbecue|bbq|festival|fair|concert|conference|convention|workshop|class(?:es)?|lessons?|meet-?ups?|meetings?|reunion|event|evening|night|dinner|lunch|breakfast|ceremony|recital|talk|lecture|race|marathon|tournament|exhibition|market|weekend|move|apartment|house|home|shop|store|cafe|restaurant|school|church|garden)\s+(?:[\w'’-]+\s+){0,2}?$/i;
const EN_OWN_THING_RE = /^(?:the|this|that|these|those|it|them|my|our|your|a|an|all|only|each|every|one|two|three|four|five|\d+|attached|same|following|data|numbers|images?|photos?|charts?|tables?|columns?|rows?|headers?|formulas?|slides?)$/i;

/** "a PDF file on every request"·"per login" — 프로그램이 되풀이하는 일마다 만들라는 말이다. "a row for each request" 는 파일의 내용이라 파일 바로 뒤만 본다 */
const EN_RUN_EVENT_RE = /^\s+(?:(?:on|upon|after|before|during|for|with|at)\s+(?:(?:every|each|any)\s+(?:[\w-]+\s+){0,2}?|(?:an?\s+|the\s+)?(?:successful\s+|failed\s+)?(?=deploy|build|commit|push|merge|log-?in|checkout))|on\s+(?:(?:form|page|app)\s+)?(?=submit|save|load|start-?up|boot|error|failure|success|completion)|(?:every\s+time|whenever|once\s+per|per)\s+(?:[\w-]+\s+){0,2}?)(?:requests?|calls?|log-?ins?|sign-?ins?|sign-?ups?|deploy(?:s|ment|ments)?|builds?|commits?|push(?:es)?|merges?|releases?|runs?|executions?|invocations?|transactions?|checkouts?|uploads?|submissions?|webhooks?|page\s+loads?|pull\s+requests?|pipelines?|submit|save|load|start-?up|boot|errors?|failures?|success|completion)(?![\w-])/i;
/** "a PDF file in the <자리>" — 파일 바로 뒤의 장소는 만들 곳이다. 모양이나 차례를 말하는 것("in the same order", "in a clean layout")은 아니다 */
const EN_MAKING_PLACE_RE = /^\s+(?:in|inside|within)\s+(?:the|an?|our|my|this|that|each|every)\s+(?!(?:[\w-]+,?\s+){0,4}?(?:same|following|attached|background|formats?|styles?|layouts?|order|tone|fonts?|languages?|design|size|tables?|grid|columns?|colou?rs?|way|manner|theme|template|orientation)\b)/i;

/** "in <이름>" 이 만드는 도구가 아니라 그 파일이 다루는 일의 때나 곳인가 — 파일 바로 뒤에 오면("a PDF file in Rails") 도구로 본다 */
function namesOccasionPlace(before: string, name: string): boolean {
  if (EN_IN_OK_RE.test(name) || EN_MONTH_RE.test(name)) return true;
  return before.trim() !== "" && (/^[A-Z][a-z]{2,}/.test(name) || EN_OCCASION_RE.test(`${before.trimEnd()} `));
}

function englishTailFits(tail: string, isFileNamed: boolean): boolean {
  const t = tail.replace(/(?:[\s.!?~)"'”’:,]|\b(?:please|pls|plz|thx|thanks?(?:\s+you)?))+$/iu, "");
  if (EN_MAKING_PLACE_RE.test(t) || EN_RUN_EVENT_RE.test(t)) return false;
  if (!(isFileNamed ? EN_TAIL_START_RE : EN_BARE_TAIL_START_RE).test(t)) {
    const terms = /^\s*,\s*(\S.*)$/.exec(t)?.[1]; // 쉼표 뒤에 조건이 이어진다("…cover letter, keep it under one page")
    if (!terms || !readsAsTerms([{ text: terms, listed: false }])) return false;
  }
  if (/\bas\b(?!\s+(?:well|shown|follows|possible|soon|is)\b)/i.test(t)) return false; // 다른 모양으로 달라는 말("… as markdown")
  for (const m of t.matchAll(/\bin\s+([\w#+.]+)/gi)) if (!namesOccasionPlace(t.slice(0, m.index), m[1])) return false; // "in Java"
  for (const [, next] of t.matchAll(/\b(?:using|via|through)\s+([\w#+.]+)/gi)) if (!EN_OWN_THING_RE.test(next)) return false; // "using <도구>"
  if (/\band\s+(?:then\s+)?(?:tell|explain|give\s+me\s+(?!the\s+file|it)|show|answer|help|translate|reply|e-?mail)\b/i.test(t)) return false; // 다른 부탁이 섞였다
  // "with <이름 하나>" 로 끝나면 도구일 수 있다. 꾸미는 말이 있거나 여러 개를 말하면 내용이다
  const last = /\bwith\s+([\w#+.-]+)$/i.exec(t);
  return !last || EN_OWN_THING_RE.test(last[1]) || /^[a-z]{3,}s$/.test(last[1]);
}

function englishOrdersFile(sentence: string, turn: FileRequestTurn): boolean {
  if ([EN_NOT_ORDER_RE, TOOL_OR_PROGRAM_DATA_RE, CODE_PLACE_RE, INFRA_PLACE_RE, PATH_RE, EN_FOLDER_PLACE_RE, EN_IDENTIFIER_PLACE_RE].some((re) => re.test(sentence))) return false;
  const opened = sentence.replace(EN_GREETING_RE, "").replace(EN_MATERIAL_LEAD_RE, "");
  const polite = EN_POLITE_RE.exec(opened);
  const order = opened.slice(polite?.[0].length ?? 0).replace(EN_FIRST_STEP_RE, "");
  const isQuestion = /[?？]\s*$/.test(sentence);
  if (isQuestion && !(polite && /\b(?:you|u)\b/i.test(polite[0]))) return false;
  // 할 수 있느냐는 물음은 무엇을 만들지까지 말해야 부탁이다("Can you create a PDF file?" 는 능력을 묻는 말이다)
  const namesObject = !isQuestion || /\b(?:this|these|those|it|them|my|our|attached|above|below|following)\b/i.test(sentence);
  return EN_ORDER_RES.some(({ re, hasObject, needsAttachment }) => {
    const m = re.exec(order);
    return !!m?.groups && (turn.hasAttachment || !(needsAttachment || m.groups.csv)) && (hasObject || namesObject) && englishTailFits(m.groups.tail, (m.groups.noun ?? m.groups.kind) !== undefined);
  });
}

// ── 4. 뒤따르는 말 ──────────────────────────────────────────────

/** 부탁을 거두거나, 그 글 자체를 다루라거나, 남의 말을 옮긴 것이라는 말. 파일의 조건("설명은 작성하지 마세요")은 걸리지 않아야 한다 */
const UNDOES_REQUEST_RES: readonly RegExp[] = [
  /^(?:아니(?![오])|아냐|아\s|앗|됐|취소|농담|잠깐|잠시만|그냥)|취소(?!선)|농담|^(?:파일(?:은|을)?\s*)?(?:만들|생성|저장|작성|변환)\S{0,2}지\s*(?:마|말)|^필요\s*없/,
  /\b(?:kidding|joking|never\s*mind|nvm|cancel|scratch\s+that|forget\s+(?:it|that|about)|second\s+thought)\b|^(?:actually|wait|no|nah|instead)\b|^(?:please\s+)?don['’]?t\s+(?:create|make|bother|do\s+it)\b/i,
  /^(?:이거|이걸|이것|그거|그걸|위에?|방금)?\s*(?:을|를)?\s*(?:영어|한국어|영문|국문|일본어|중국어)로(?:는|\s*(?:뭐|번역|바꿔|옮겨)|[\s.!~]*$|\s*하면)|답장|회신|^(?:번역|해석|교정|첨삭)(?!(?:은|는|도|하지))|뭐라(?:고|\s)/,
  /(?:위|이|앞|다음|아래)\s*(?:의\s*)?(?:문장|글|말|문구|메일|메시지|문자|요청|프롬프트|표현)(?=[\s을를이은는]).*(?:번역|고쳐|바꿔|다듬|자연스|맞는|어때|답|요약|설명|평가|분석|봐)/,
  /^(?:please\s+)?(?:translate|proofread|rewrite|rephrase|paraphrase|reply|respond|explain)\b|\b(?:the\s+above|above\s+(?:steps?|text|sentences?|messages?|requests?)|this\s+(?:sentence|message|request|prompt|e-?mail)|check\s+(?:the\s+|my\s+)?grammar)\b/i,
  /말(?:했|하(?:는데|더라|셨))|라고\s*(?:했|하네|하는데|왔|보냈|답)|(?:보냈|왔)(?:어|는데|습니다|네)|달라(?:는데|네|던)|\b(?:he|she|they|client|customer|boss|manager)\s+(?:said|wrote|asked|told)\b/i,
];
/** 물음표가 없어도 묻는 말 — 의문사이거나 묻는 말끝 */
const KO_ASKS_RE = /(?:할까|을까|일까|인가요|나요|뭐야|뭐지|어때요?|어떻게\s*(?:돼|해|생각\S*)|맞(?:아요?|지요?|죠|는지)|(?<!하|바나)나|냐|(?:은|는|인|한)가)[\s.~ㅋㅎㅠㅜ]*$|뭐가|무엇이|어느\s*(?:게|것|쪽|문장)|어떤\s*(?:게|것|쪽)|둘\s*중|(?:^|\s)왜(?=\s|$)/;
const EN_ASKS_RE = /^(?:which|what|who|why|how|is|are|was|does|do\s+(?:you|i|we)|did|should|would|could\s+(?:i|this|that|it))\b|\bor\s+(?:too|not|is|does|should)\b/i;
/** 앞의 글을 문장으로 놓고 따지는 말 — 맞춤법·어감·문구 */
const JUDGES_WORDING_RE = /띄어쓰기|맞춤법|문법|오타|어색|더\s*(?:자연스|나아|나은|낫)|캡션|슬로건|카피\s*(?:로|문구)|←|⬅|<-|<<|\b(?:grammar|grammatical(?:ly)?|typos?|captions?|slogans?|taglines?|phrasing|sounds?\s+(?:ok(?:ay)?|right|good|natural|weird|rude|better|too))\b/i;
/** 첫 문장과 거의 같은 문장이 또 나온다 — 부탁이 아니라 표현을 견주는 글이다 */
const openingOf = (text: string): string => text.toLowerCase().split(/\s+/).slice(0, 2).join(" ");

/** 파일이 아니라 채팅에서 답할 일을 새로 시킨다 */
const NEW_TASK_RE = /(?:알려|말해|추천해|설명해|가르쳐|골라|지어|다듬어|분류해|비교해|평가해|번역해|찾아|제안해|바꿔|고쳐|봐)\s*(?:줘|주|줄|봐)|분류해|채팅(?:창|으로|에)|보여\s*(?:주|줘)|(?:메일|문구|메시지|문자|글|답변)\S*\s*(?:좀\s*)?(?:써|작성|만들)|파일\S*\s*(?:필요\s*없|말고)|아직|나중에|미안|무시|^(?:suggest|give\s+me|tell|show|list|explain|help|draft|classify|compare|which|not)\b|\b(?:yet|already|sorry|ignore|typed\s+out|in\s+(?:the\s+|this\s+)?chat|alternatives|any\s+idea)\b/i;

/** 만드는 프로그램 이야기나 장난 — 앞의 부탁은 화면 문구·요구사항이거나 농담이다 */
const PRODUCT_TALK_RE = /(?:^|\s)(?:앱|어플)(?:$|[\s을를이가은는에의])|버튼|유저|사용자\s*(?:가|는|스토리)|인수\s*조건|이슈|챗봇|발화|개발자|ㅋ{3,}|ㅎ{4,}|\b(?:api|buttons?|user\s+stor(?:y|ies)|endpoints?|features?|apps?|sprint|backlog|testers?|devs?|developers?|chatbot|lol|lmao|haha\w*)\b/i;

function keepsRequest({ text, listed }: Sentence): boolean {
  if (listed) return true; // 목록 속 물음은 점검할 조건이다("- 모든 마디가 들어갔는가?")
  return !/[?？]/.test(text) && !QUOTING_PARTICLE_RE.test(text)
    && ![KO_ASKS_RE, EN_ASKS_RE, JUDGES_WORDING_RE, NEW_TASK_RE, PRODUCT_TALK_RE, ...UNDOES_REQUEST_RES].some((re) => re.test(text));
}

const COURTESY_RE = /^(?:감사|고마|부탁|잘\s*부탁|땡큐|thanks?|thank\s+you|thx|please|cheers)[^,\n]{0,20}$/i;
/** 파일의 모양과 내용을 정하는 말 */
const KO_TERMS_RE = /제목|머리글|표지|목차|본문|글자|글씨|글꼴|폰트|서체|굵게|색(?:은|상|깔|을|도|으로)|배경|테두리|여백|간격|정렬|병합|시트|그래프|차트|슬라이드|페이지|항목|컬럼|합계|평균|소계|단위|날짜|순서|순으로|번호|로고|사진|이미지|그림|주제|분량|가로|세로|크기|비율|인쇄|조건|형식|양식|구성|레이아웃|디자인|파일\s*(?:명|이름)|(?:^|\s)(?:행|열|셀|칸|줄|쪽|표)(?:은|는|이|을|를|에|마다|도|로|별)|\d\s*(?:장|쪽|행|열|칸|줄|개|명)|넣(?!은|었)|빼|포함|제외|표시|나눠|나누|채워|비워|남겨|유지|추가|맞춰|(?:설명|내용)\S*\s*(?:작성|만들|쓰|적|필요)|(?:되|있|보이|나오|들어가)게[\s.!~]*$/;
const EN_TERMS_RE = /^(?:(?:and|also|then|please)\s+)*(?:include|add|leave|keep|use|put|make\s+(?:sure|it|the|each)|sort|highlight|group|split|number|start|end|do\s*n['’]?t|do\s+not|no|without|only|each|one|max(?:imum)?|at\s+most|around|about\s+\d)\b|\b(?:titles?|headings?|headers?|footers?|columns?|rows?|sheets?|tabs?|tables?|cells?|pages?|slides?|fonts?|margins?|bullets?|sections?|totals?|averages?|charts?|graphs?|images?|photos?|pictures?|logos?|colou?rs?|background|layout|landscape|portrait|a4|spacing|bold|align(?:ed)?|sort(?:ed)?|paragraphs?|speaker\s+notes|topic)\b/i;
/** 자료 한 줄 — "이름: 값", 쉼표로 늘어놓은 값, 숫자가 많은 줄 */
function isDataLine(text: string): boolean {
  if (/^[^:：]{1,30}[:：]\s*\S|\t|\|/.test(text) || (/(?:[^,]+,){2}/.test(text) && !/\b(?:i|i['’]m|you|we)\b/i.test(text))) return true;
  const words = text.split(/\s+/);
  return words.filter((w) => /\d/.test(w)).length / words.length > 0.3;
}

/** 아주 긴 문장은 앞뒤만 본다 — 붙여 넣은 글 한 줄이 길면 정규식이 길이의 제곱으로 느려진다 */
function endsOnly(s: Sentence): Sentence {
  const max = REQUEST_SENTENCE_MAX_CHARS;
  return s.text.length <= max * 2 ? s : { ...s, text: `${s.text.slice(0, max)} ${s.text.slice(-max)}` };
}

/** 짧은 줄 여러 개가 대부분 숫자나 구분 기호를 담았다 — 붙여 넣은 자료 */
function isDataBlock(rest: readonly Sentence[]): boolean {
  return rest.length >= 2 && rest.every((s) => s.text.length <= 60)
    && rest.filter((s) => /\d|[,/:]/.test(s.text)).length * 3 >= rest.length * 2;
}

/** 이어지는 말이 앞의 부탁이 만들 파일의 조건·자료로 읽히는가 — 바로 다음 말이 그래야 하고, 긴 지시문이라도 3분의 1까지만 다른 말을 봐준다 */
function readsAsTerms(following: readonly Sentence[]): boolean {
  if (!following.every(keepsRequest)) return false;
  const rest = following.filter((s) => s.listed || !COURTESY_RE.test(s.text));
  const known = rest.map((s, i) => s.listed || rest[i + 1]?.listed || /^[#[【<(]|[:：]$/.test(s.text)
    || KO_TERMS_RE.test(s.text) || EN_TERMS_RE.test(s.text) || isDataLine(s.text));
  return rest.length === 0 || isDataBlock(rest) || (known[0] === true && known.filter(Boolean).length * 3 >= known.length * 2);
}

/** 만들 것이 산출물 줄에만 적힌 지시("악보를 옮겨 줘. / 결과물은 pptx 파일로 저장한다") — 첫 문장이 사용자의 부탁이고 남의 글을 다루라는 말이 아니어야 한다 */
const OWN_ORDER_RE = new RegExp(`${GIVE}[.!~]*$`);
const ABOUT_TEXT_RE = new RegExp(`아래|다음|요구\\s*사항|번역|교정|검토|정리|요약|평가|설명|분석|읽어|봐|알려|답|고쳐|다듬|써\\s*줘|${OTHERS_TEXT}`);

function namesDeliverable(sentences: readonly Sentence[], turn: FileRequestTurn): boolean {
  const at = sentences.findIndex((s) => DELIVERABLE_LINE_RE.test(s.text) && s.text.length <= REQUEST_SENTENCE_MAX_CHARS
    && koreanOrdersFile(s.text.replace(DELIVERABLE_LINE_RE, ""), "spec", turn));
  if (at < 0) return false;
  const others = sentences.filter((_, i) => i !== at);
  if (others.length === 0) return true;
  const first = others[0].text;
  return at > 0 && OWN_ORDER_RE.test(first) && !ABOUT_TEXT_RE.test(first) && readsAsTerms(others.slice(1).map(endsOnly));
}

/** 규칙 2~4 를 모두 지키는 요청 — 첨부가 없어도 확정한다 */
function ordersInFull(sentences: readonly Sentence[], turn: FileRequestTurn): boolean {
  const at = sentences.findIndex((s) => s.listed || !NEUTRAL_LEAD_RES.some((re) => re.test(s.text)));
  const first = sentences[at];
  if (first && !first.listed && first.text.length <= REQUEST_SENTENCE_MAX_CHARS
    && (koreanOrdersFile(first.text, sentences.length === 1 ? "order-or-short" : "order", turn) || englishOrdersFile(first.text, turn))) {
    const following = sentences.slice(at + 1).map(endsOnly);
    // "…만들어줘:" 뒤에는 붙여 넣은 재료가 온다 — 조건으로 읽히지 않아도 된다
    const holds = /[:：]$/.test(first.text) ? following.every(keepsRequest) : readsAsTerms(following);
    return holds && following.every((s) => s.listed || (openingOf(s.text) !== openingOf(first.text) && !(turn.hasAttachment && withdrawsOrder(s.text))));
  }
  return namesDeliverable(sentences, turn);
}

const isCodingTalk = (text: string): boolean => [...CODING_RES, CODE_PLACE_NAME_RE, PROGRAM_REQUEST_RE].some((re) => re.test(text));
/** 돌다가 잘못됐다는 말 — 코딩 이야기와 한 문장에 있으면 코드를 고쳐 달라는 글이다("openpyxl 오류가 나") */
const TROUBLE_RE = /오류|에러|실패|예외|안\s*(?:돼|되|나와|나오|열려|열리)|왜(?=\s|$)|\b(?:errors?|exceptions?|traceback|fail(?:s|ed|ure)?|crash(?:es|ed)?|bugs?|doesn['’]?t\s+work|not\s+working)\b|\w(?:Error|Exception)\b/i;

/** 첨부가 있는 턴 — 코딩 이야기는 부탁 문장에서만 보고(지시문에 "python-pptx 로 넣지 말고" 같은 말이 섞인다), 코드 블록과 코드가 잘못됐다는 말은 어디에 있어도 뺀다 */
function ordersFromAttachment(text: string, sentences: readonly Sentence[], turn: FileRequestTurn): boolean {
  if (!turn.hasAttachment || CODING_RES[0].test(text)) return false;
  const opening = sentences.map((s) => openingOf(s.text));
  const reading: Reading = { ...turn, fromAttachment: true };
  if (isAttachedFileOrderInOtherLanguage(text, (s) => !isCodingTalk(s))) return true;
  return isAttachedFileOrder(sentences.map(endsOnly), {
    ordersFile: (s, alone) => s.length <= REQUEST_SENTENCE_MAX_CHARS && !isCodingTalk(s)
      && (koreanOrdersFile(s, alone ? "order-or-short" : "order", reading) || englishOrdersFile(s.replace(/\b(excel)\s+(?=sheets?\b)/i, "$1 spread"), turn))
      && opening.indexOf(openingOf(s)) === opening.lastIndexOf(openingOf(s)),
    isNeutralLead: (s) => NEUTRAL_LEAD_RES.some((re) => re.test(s)),
    undoes: (s) => (QUOTING_PARTICLE_RE.test(s) && !SAME_THING_RE.test(s)) || (TROUBLE_RE.test(s) && isCodingTalk(s)) || PROGRAM_REQUEST_RE.test(s) || UNDOES_REQUEST_RES.some((re) => re.test(s)),
    readsAsTerm: (s) => s.listed || /^[#[【<(]|[:：]$/.test(s.text) || KO_TERMS_RE.test(s.text) || EN_TERMS_RE.test(s.text) || isDataLine(s.text),
  });
}

/** 만들 것이 문서 파일임이 분명한 요청인가 — 맞으면 채팅 모델의 선택에 맡기지 않고 작업으로 보낸다. 규칙은 파일 머리말 */
export function isFileDeliverableRequest(text: string, turn: FileRequestTurn = {}): boolean {
  if (detectPresentationChatIntent(text) || !hasTaskDelegateIntent(text)) return false;
  const sentences = sentencesOf(text);
  return (!isCodingTalk(text) && ordersInFull(sentences, turn)) || ordersFromAttachment(text, sentences, turn);
}
