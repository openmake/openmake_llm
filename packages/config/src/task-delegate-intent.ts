/**
 * 백그라운드 작업 위임 의도 — 웹(첨부 자동 위임)과 서버(위임 도구 노출·위임 확정)가 같이 쓰는 판정.
 *
 * 두 단계다.
 *  1. `TASK_DELEGATE_INTENT_PATTERNS` — 넓은 의도. 걸리면 채팅 모델에게 위임 도구를 보인다(모델이 고른다).
 *  2. `isFileDeliverableRequest` — 그중 **만들 것이 그 형식의 파일**임이 분명한 요청(xlsx·csv·pdf·pptx·docx). 모델의 선택에 맡기지
 *     않고 작업으로 보낸다. 형식 낱말이 주제("pdf 보안 글")·입력("csv 요약")·기능 이름("pdf 뷰어")·글의 모양("csv 형식으로 출력")이면
 *     1단계에 남긴다. 잘못 잡으면 평범한 채팅이 답 대신 작업이 되므로 애매하면 늘 1단계 쪽이다.
 *
 * 2단계는 1단계에 걸린 말만 본다(부분집합) — 확정한 턴에는 위임 도구가 늘 노출돼 있다.
 */

/** 문서 파일 형식 — 채팅 글로는 만들 수 없고 샌드박스에서 파일로 만들어야 하는 것 */
const DOCUMENT_FORMATS = "엑셀|스프레드시트|xlsx|csv|pdf|pptx?|docx?";
/** 그 밖의 산출물 — 채팅의 코드 블록으로도 답할 수 있어 모델이 고른다 */
const GENERAL_DELIVERABLES = "파일|스크립트|프로그램";
const PRODUCE_VERBS = "만들|생성|작성|저장|변환|출력";
const EN_PRODUCE_VERBS = "create|generate|build|write";
const EN_DOCUMENT_FORMATS = "excel|spreadsheet|powerpoint|xlsx|csv|pdf|pptx?|docx?";

/** 위임 의도 — 위임 도구(delegate_agent_task) 노출 조건. '보고서' 는 채팅 보고서 흐름과 겹쳐 일부러 뺐다. */
export const TASK_DELEGATE_INTENT_PATTERNS: readonly RegExp[] = [
  /백그라운드|에이전트\s*작업/i,
  new RegExp(`(${GENERAL_DELIVERABLES}|${DOCUMENT_FORMATS})[^\\n]{0,20}?(${PRODUCE_VERBS})`, "i"),
  /코드를?\s*(실행|돌려|구동)|스크립트를?\s*(실행|돌려|구동)/i,
  /장시간|(시간이?\s*)?오래\s*걸(리|려)|시간\s*오래/i,
  new RegExp(
    `in\\s+the\\s+background|as\\s+an?\\s+agent\\s+task|(${EN_PRODUCE_VERBS})\\s+(a\\s+)?[^\\n]{0,15}?(file|script|${EN_DOCUMENT_FORMATS})`,
    "i",
  ),
  // "… as a PowerPoint deck", "… to a .xlsx file" — 산출물 낱말이 문장 뒤에 온다
  new RegExp(
    `\\b(?:${EN_PRODUCE_VERBS}|make|convert|export|save|turn)\\b[^\\n?!]{0,120}?\\s(?:as|to|into)\\s+(?:[a-z]+\\s+){0,3}?\\.?(?:${EN_DOCUMENT_FORMATS}|word\\s+(?:file|document))(?![a-z0-9])`,
    "i",
  ),
];

/** 발표자료 제작 낱말 — 채팅에만 발표자료 스킬이 연결돼 있어 위임하지 않는다. */
const PRESENTATION_CHAT_TOKENS: readonly string[] = [
  "발표자료", "발표 자료", "발표용", "프레젠테이션", "슬라이드", "피치덱", "피치 덱",
  "presentation", "slide", "pitch deck",
];
/** 명시적 .pptx 파일 산출 요청 — 진짜 파일이 필요하므로 발표 의도라도 위임한다. */
const EXPLICIT_PPTX_FILE_RE = /pptx|ppt\s*파일/i;

/** 발표자료 제작 요청이라 채팅에 남겨야 하는가. 명시적 pptx 파일 요청은 아니다. */
export function detectPresentationChatIntent(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (!t || EXPLICIT_PPTX_FILE_RE.test(t)) return false;
  return PRESENTATION_CHAT_TOKENS.some((tok) => t.includes(tok));
}

/** 이 낱말로 만들어 달라면 파일인 형식 — 채팅 글로는 줄 수 없다 */
const FILE_ONLY_FORMATS = "엑셀|스프레드시트|xlsx|pdf|pptx|docx";
/** "파일"·"저장" 을 함께 말해야 파일인 형식 — 글로도 줄 수 있거나(csv) 낱말이 넓다(ppt 는 채팅 발표자료, word·doc 은 다른 뜻) */
const AMBIGUOUS_FORMATS = "csv|ppt|doc|워드|word|파워포인트|powerpoint|excel";
/** 형식 낱말 앞뒤로 살피는 글자 수 — 긴 글을 붙여 넣어도 오래 걸리지 않게 */
const NEAR_CHARS = 60;
/** 형식 낱말 하나 — 영문은 낱말 경계를 본다("docker" 의 doc, 라이브러리 이름 "python-pptx" 를 문서로 읽지 않게) */
const FORMAT_WORD_RE = new RegExp(`(?<![a-z0-9_-])\\.?(?:(?<fileOnly>${FILE_ONLY_FORMATS})|${AMBIGUOUS_FORMATS})(?![a-z0-9])`, "gi");
/** 형식 낱말 앞의 말이 가리키는 것이 이미 있는 파일인가("첨부한 pdf", "이 엑셀") */
const EXISTING_FILE_BEFORE_RE = /(?:^|\s)(?:첨부(?:한|된|의)?|올린|보낸|업로드(?:한|된)|기존|원본|이|그|저|위|해당|방금)\s+$/;

/** 형식 낱말에 바로 붙는 말 — 닫는 괄호·따옴표와 확장자 표기("PowerPoint(.pptx)") */
const FORMAT_SUFFIX = `[)\\]"'”’]*(?:\\s*\\(\\.?[a-z]{3,4}\\))?`;
/** 만들 것이 파일이라고 말하는 낱말. pptx 는 슬라이드가 곧 그 파일의 내용이다 */
const FILE_WORD = "(?<file>\\s*(?:형식\\s*의?\\s*)?(?:파일|문서)(?:\\s*(?:하나|한\\s*개|\\d+\\s*개))?|\\s*(?:슬라이드|발표\\s*자료)(?:\\s*\\d+\\s*(?:장|페이지))?)?";
/** 형식과 동사 사이에 끼어도 만들 것이 바뀌지 않는 말 — 다른 명사(파서·요약·표)가 오면 그것이 만들 것이다 */
const FILLER = "(?:\\s*(?:새로|다시|하나|각각|모두|전부|바로|직접|좀|꼭|반드시|잘|따로|별도로|보기|정리(?:해서|하여|해)|[가-힣]{1,6}게)(?=\\s))*";
/** "pdf 로·pptx 파일로 …" — 결과의 형식을 말한다 */
const AS_FORMAT_RE = new RegExp(`^${FORMAT_SUFFIX}${FILE_WORD}\\s*(?:으로|로)도?${FILLER}\\s*(?<verb>${PRODUCE_VERBS})`, "i");
/** "엑셀 파일을·pdf …" — 형식이 곧 만들 것이다. 저장·변환·출력은 빼야 한다("csv 파일 출력해줘" 의 파일은 입력이다) */
const FORMAT_OBJECT_RE = new RegExp(`^${FORMAT_SUFFIX}${FILE_WORD}\\s*(?:을|를|도)?${FILLER}\\s*(?<verb>만들|생성|작성)`, "i");

/** 만들어 달라는 말 — 뒤에 말이 붙어 뜻이 바뀌면 아니다("만들어줘서 고마워", "만들어 줄 수 있는 앱", "만들어 주세요라고") */
const GIVE = "(?:(?:줘(?:요|봐요?)?|주세요|주십시오|줄래요?|주실래요?|다오)(?![가-힣])(?!\\s*(?:라고|라는))|주시(?:겠|면|길|기)|(?:주실|줄)\\s*수\\s*있(?!는|던|을))";
const END = "[\\s.!~)\\]\"'”’]*$";
/** 동사 바로 뒤가 요청이다 */
const REQUEST_TAIL_RE = new RegExp(
  `^(?:(?:어|해|하여)\\s*(?:서\\s*)?(?:내\\s*|놔\\s*)?${GIVE}|(?:어라|해라|하라|하세요|하십시오|하시오)(?![가-힣])|\\s*(?:을|를)?\\s*(?:부탁(?!받|했|하신|하셨)|요청\\s*드))`,
);
/** 말끝이 짧은 요청("엑셀 파일 만들어", "PDF 파일 생성") — 사실을 적은 말과 모양이 같아 그것뿐인 메시지에서만 요청으로 본다 */
const SHORT_TAIL_RE = new RegExp(`^(?:어|해|자|하자)?${END}`);
/** 이어지는 요청("만들어서 보내줘", "저장하고 요약해줘") — 지난 일("저장해서 보냈는데")이면 아니다 */
const THEN_REQUEST_RE = new RegExp(
  `^(?:(?:어서|해서|하여)\\s+(?:[가-힣]+\\s+){0,2}?(?:보내|전달|제공|첨부|공유|올려|내려받|제출|건네)|하?고(?!\\s*(?:싶|있|나서|난|보니|서))|한\\s*(?:뒤|다음|후))`
  + `(?![^\\n]*(?:는데|[았었했렸]|더니|지만|니까))[^\\n]*(?:${GIVE}|하세요|하십시오|해라|부탁\\S*)[^\\n]{0,8}$`,
);
/** 산출물을 정하는 줄("최종 결과: pptx 파일 생성", "결과물은 pptx 파일로 저장한다") — 요청하는 말끝이 없어도 만들 것을 정한 말이다 */
const DELIVERABLE_LINE_RE = /^[-*•·\d.)\s]*(?:최종\s*|완성\s*)?(?:결과물?|산출물|출력물|제출물)\s*(?:은|는|:|：)/;
const SPEC_TAIL_RE = new RegExp(`^(?:한다|(?:어|해)야\\s*(?:한다|합니다|함|해|된다|됩니다|됨)|\\s*(?:할\\s*)?것|)${END}`);

/** 방법을 묻거나 안 되는 까닭을 묻는 문장 */
const HOW_TO_RE = /방법|어떻게|왜(?:\s|$)|오류|에러|차이/;
/** 파일이 아니라 코드를 달라거나("csv 로 저장하는 코드 작성해줘") 프로그램이 할 일을 적은 문장("버튼을 누르면 pdf 로 저장해줘") */
const CODE_TALK_RE = /(?:코드|함수|스크립트|쿼리|매크로|클래스|예제|수식)[^\n]{0,10}?(?:짜|작성|만들|알려|보여|설명|고쳐|수정)|누르면|클릭|버튼|(?:입력|업로드|실행|호출|접속|로그인)하면|사용자가/;
/** 메시지가 부탁한 것이 프로그램인가 — 그러면 파일 이야기는 그 프로그램의 요구사항이다 */
const PROGRAM_REQUEST_RE = /(?:코드|함수|스크립트|쿼리|매크로|클래스|프로그램|앱|어플|사이트|웹\s*페이지|홈페이지|기능|api|서버|봇|플러그인|라이브러리|모듈|컴포넌트|버튼|화면)\s*(?:을|를|도|하나|좀)?\s*(?:짜|작성|만들|구현|개발|추가|완성|고쳐|수정)/i;

const EN_FILE_ONLY = "xlsx|pdf|pptx|docx|excel|spreadsheet";
const EN_AMBIGUOUS = "csv|ppt|doc|word|powerpoint";
const EN_FILE_NOUN = "(?:\\s*\\(\\.?(?:xlsx|csv|pdf|pptx?|docx?)\\)|\\s+(?:files?|documents?|decks?|workbooks?|spreadsheets?|presentations?|slides))";
/** 파일이라고 말했으면 뒤에 무엇이 이어져도 되고, 형식 낱말뿐이면 그 낱말에서 끝나야 한다("write an Excel and Word comparison" 은 글이다) */
const EN_FORMAT = `(?:\\.?(?<![a-z0-9_-])(?:${EN_FILE_ONLY}|${EN_AMBIGUOUS})${EN_FILE_NOUN}(?=\\s*(?:$|[.,!?;:)]|(?:with|from|of|for|containing|based|using|that|and|named|called|in|where|by|please|about|showing|listing|so)\\b))`
  + `|\\.?(?<![a-z0-9_-])(?:${EN_FILE_ONLY})(?=\\s*(?:$|[.!?]|(?:with|from|of|for|containing|based|using|that|named|called|please|showing|listing)\\b)))`;
/** 부탁이 시작되는 자리 — 문장 처음, 쉼표 뒤, 또는 다른 부탁에 이어진 and·then("Read the image and create …"). 사실을 적은 문장의 and 는 아니다 */
const EN_LEAD = "(?:^[-*•\\d.)\\s]*|[,;:]\\s+|^(?:please\\s+)?(?:read|use|take|look|open|analy[sz]e|summari[sz]e|extract|translate|review|collect|combine|merge|organize|gather|clean|convert)\\b[^\\n?!]{0,160}?\\b(?:and|then)\\s+)"
  + "(?:(?:please|now|then|also|kindly)\\s+|(?:can|could|would|will)\\s+you\\s+|(?:i\\s+)?(?:want|need|would\\s+like)\\s+you\\s+to\\s+)*";
/** 만드는 동사와 형식 사이의 꾸밈말 — 전치사가 끼면 형식 낱말은 만들 것이 아니라 주제·재료다("a summary of the attached pdf") */
const EN_MODIFIERS = "(?:(?!(?:about|of|for|from|on|with|to|in|into|as|that|which|this|these|those|attached|existing|uploaded|using|and|or|by|via|between)\\b)[\\w:&-]+\\s+){0,6}?";
/** 글 속에서 남이 할 일("an email asking them to send it as a pdf file", "a comparison of saving as a PDF file") — 만들 것은 그 글이다 */
const EN_NO_INNER_TASK = "(?!\\b(?:asking|telling|saving|sending|exporting|converting|printing|to\\s+(?:save|send|submit|upload|export|convert|turn|print))\\b)";
const EN_ARTICLES = "(?:(?:an?|one|single|new|separate|editable)\\s+)";
const EN_REQUEST_RES: readonly RegExp[] = [
  new RegExp(`${EN_LEAD}(?:${EN_PRODUCE_VERBS})\\s+(?:me\\s+|us\\s+)?${EN_MODIFIERS}${EN_FORMAT}`, "i"),
  new RegExp(`${EN_LEAD}(?:${EN_PRODUCE_VERBS}|make)\\b(?:${EN_NO_INNER_TASK}(?:[^\\n.?!]|\\.(?=\\S))){0,100}?\\sas\\s+${EN_ARTICLES}{1,3}${EN_FORMAT}`, "i"),
  new RegExp(`${EN_LEAD}(?:convert|export|save|turn)\\b(?:[^\\n.?!]|\\.(?=\\S)){0,100}?\\s(?:as|to|into)\\s+${EN_ARTICLES}{0,3}${EN_FORMAT}`, "i"),
];
const EN_NOT_REQUEST_RE = /\b(?:how|why|what|which|when|if|does|did|code|scripts?|functions?|macros?|programs?|quer(?:y|ies)|apps?|applications?|websites?|buttons?|features?|api|class|library|users?|clicks?)\b/i;

/** 사용자가 부탁한 말이 아니라 다룰 자료인 부분을 뺀다 — 코드 블록·인용 줄·따옴표 속 문장, "번역해줘:" 뒤에 붙인 글 */
function ownWords(text: string): string {
  const t = text
    .replace(/```[\s\S]*?(?:```|$)/g, "\n")
    .replace(/^\s*>.*$/gm, "")
    .replace(/“[^”]*\s[^”]*”|‘[^’]*\s[^’]*’|「[^」]*」|『[^』]*』|"[^"\n]*\s[^"\n]*"|`[^`\n]*`|(?<=^|[\s(])'[^'\n]*\s[^'\n]*'/gm, " ");
  const handed = /(?:번역|교정|요약|검토|설명|다듬|고쳐|바꿔|평가|첨삭|translate|proofread|rewrite|summari[sz]e|review|explain|fix)[^\n:：]{0,25}[:：](?=\s)/i.exec(t);
  return handed ? t.slice(0, handed.index + handed[0].length) : t;
}

const sentencesOf = (text: string): string[] =>
  text.split(/\n|(?<=[.!?。])\s+/).map((s) => s.trim()).filter(Boolean);

function koreanSentenceRequestsFile(sentence: string, isWholeMessage: boolean): boolean {
  if (HOW_TO_RE.test(sentence) || CODE_TALK_RE.test(sentence)) return false;
  for (const format of sentence.matchAll(FORMAT_WORD_RE)) {
    if (EXISTING_FILE_BEFORE_RE.test(sentence.slice(Math.max(0, format.index - NEAR_CHARS), format.index))) continue;
    const at = format.index + format[0].length;
    const near = sentence.slice(at, at + NEAR_CHARS);
    const made = AS_FORMAT_RE.exec(near) ?? FORMAT_OBJECT_RE.exec(near);
    if (!made?.groups) continue;
    if (!format.groups?.fileOnly && !made.groups.file && made.groups.verb !== "저장") continue;
    const tail = sentence.slice(at + made[0].length);
    if (REQUEST_TAIL_RE.test(tail) || THEN_REQUEST_RE.test(tail)) return true;
    if (isWholeMessage && SHORT_TAIL_RE.test(tail)) return true;
    if (DELIVERABLE_LINE_RE.test(sentence) && SPEC_TAIL_RE.test(tail)) return true;
  }
  return false;
}

/**
 * 만들 것이 문서 파일임이 분명한 요청인가 — 맞으면 채팅 모델의 선택에 맡기지 않고 작업으로 보낸다.
 * 문장 단위로 보며 하나라도 요청이면 참이다. 발표자료 제작(채팅 스킬)·프로그램 제작은 거짓.
 */
export function isFileDeliverableRequest(text: string): boolean {
  if (detectPresentationChatIntent(text) || !TASK_DELEGATE_INTENT_PATTERNS.some((re) => re.test(text))) return false;
  const sentences = sentencesOf(ownWords(text));
  if (sentences.some((s) => PROGRAM_REQUEST_RE.test(s))) return false;
  return sentences.some(
    (s) => koreanSentenceRequestsFile(s, sentences.length === 1) || (!EN_NOT_REQUEST_RE.test(s) && EN_REQUEST_RES.some((re) => re.test(s))),
  );
}
