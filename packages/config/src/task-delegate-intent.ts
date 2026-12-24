/**
 * 백그라운드 작업 위임 의도 — 웹(첨부 자동 위임)과 서버(위임 도구 노출·위임 확정)가 같이 쓰는 판정.
 *
 * 두 단계다.
 *  1. `TASK_DELEGATE_INTENT_PATTERNS` — 넓은 의도. 걸리면 채팅 모델에게 위임 도구를 보인다(모델이 고른다).
 *  2. `isFileDeliverableRequest` — 그중 문서 파일(xlsx·csv·pdf·pptx·docx)을 만들어 달라는 요청. 모델의 선택에 맡기지 않고
 *     작업으로 보낸다. 되묻기·방법 질문·이미 있는 파일 이야기는 걸러 1단계에 남긴다(판정이 애매하면 늘 1단계 쪽).
 *
 * 2단계는 1단계의 산출물·동사 낱말을 그대로 쓴다 — 낱말을 더하려면 아래 상수만 고친다.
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

/** 형식 낱말 하나 — 영문은 낱말 경계를 본다("docker" 의 doc 을 문서로 읽지 않게). */
const FORMAT_WORD_RE = new RegExp(`(?<![a-z0-9])(?:${DOCUMENT_FORMATS})(?![a-z0-9])`, "gi");
/** 형식 낱말 앞의 말이 가리키는 것이 이미 있는 파일인가("첨부한 pdf", "이 엑셀") */
const EXISTING_FILE_BEFORE_RE = /(?:^|\s)(?:첨부(?:한|된|의)?|올린|보낸|업로드(?:한|된)|기존|원본|이|그|저|위|해당|방금)\s+$/;
/** 형식 낱말이 산출물이 아니라 재료로 쓰였나("csv 에 있는", "pdf 내용을", "엑셀로 된") */
const FORMAT_AS_SOURCE_RE = /^\s*(?:파일|문서)?\s*(?:에|의|안|속|내용|데이터|값|처럼|같은|(?:으로|로)\s*(?:된|받은|되어))/;
/** 산출물과 동사 사이에 재료를 다루는 말이 끼었나("csv 를 읽고 표를 만들", "pdf 를 요약해서 표를 만들") */
const SOURCE_WORK_BETWEEN_RE = /읽|열어|참고|분석|바탕|기반|토대|(?:을|를)\s.*(?:을|를)\s/;
const VERB_WINDOW_CHARS = 20;
const VERB_RE = new RegExp(PRODUCE_VERBS, "g");

const GIVE = "(?:줘|주세요|주십시오|주실|주시(?!지)|줄래|줄\\s*수|다오|달라(?!는|고))";
const END = "[\\s.!~)\\]\"'”’]*$";
/** 동사 바로 뒤가 만들어 달라는 말인가 — 말 자체로 요청이 끝난다 */
const DIRECT_REQUEST_RE = new RegExp(
  `^(?:(?:어|해|하여)\\s*(?:서\\s*)?(?:내\\s*|놔\\s*)?${GIVE}|어라|해라|하라(?!는|고)|하세요|하십시오|하시오|자${END}|하자${END}`
  + `|(?:어|해)(?:요)?${END}|\\s*(?:할\\s*)?것${END}|기${END}|하기${END}|\\s*(?:을|를)?\\s*(?:부탁|요청\\s*드)|${END})`,
);
/** 해야 할 일을 적은 지시문("…로 저장한다", "…로 만들어야 합니다") */
const DIRECTIVE_RE = new RegExp(`^(?:한다|(?:어|해)야\\s*(?:한다|합니다|함|해|된다|됩니다|됨))${END}`);
/** 프로그램이 하는 일을 적은 문장 — 지시문과 모양이 같다("이 코드가 pdf 를 생성한다") */
const PROGRAM_SUBJECT_RE = /(?:코드|함수|스크립트|프로그램|앱|서버|버튼|시스템|서비스|라이브러리|api)(?:이|가|은|는)\s/i;
/** 이어지는 말("만들어서 …", "저장하고 …") — 문장 끝이 요청이어야 한다 */
const CONNECTIVE_RE = /^(?:어서|해서|하여|고(?!\s*싶)|하고(?!\s*싶)|한\s*(?:뒤|다음|후)|도록|하도록)/;
const REQUEST_END_RE = new RegExp(
  `(?:${GIVE}[^\\n]{0,8}|해라|하라|하세요|하십시오|할\\s*것|부탁\\S*(?:\\s*\\S{1,4})?|바랍니다|바람|한다)[\\s.!?~)\\]"'”’]*$`,
);
/** 방법을 묻거나 안 되는 까닭을 묻는 문장 */
const HOW_TO_RE = /방법|어떻게|왜(?:\s|$)|오류|에러|차이/;
/** 파일이 아니라 코드를 달라는 문장("csv 로 저장하는 코드 작성해줘") */
const CODE_REQUEST_RE = /(?:코드|함수|스크립트|쿼리|매크로|클래스|예제|수식)[^\n]{0,10}?(?:짜|작성|만들|알려|보여|설명|고쳐|수정)/;

const EN_REQUEST_RE = new RegExp(
  `(?:^|[,;:]\\s*|\\b(?:please|and|then|(?:can|could|would|will)\\s+you(?:\\s+please)?|(?:want|need|like)\\s+you\\s+to|to)\\s+)`
  + `(?:${EN_PRODUCE_VERBS})\\s+(?:me\\s+)?[^\\n.?!]{0,40}?(?<![a-z0-9])(?:${EN_DOCUMENT_FORMATS})(?![a-z0-9])(?=\\s*(?:$|[.,!?()]|file|document|deck|presentation|report|with|from|of|for|that|containing|based|using|and\\b))`,
  "i",
);
const EN_HOW_TO_RE = /\b(?:how|why|what|which|when|does|did)\b|\b(?:code|script|function|macro|program|query)\b/i;

const sentencesOf = (text: string): string[] =>
  text.split(/\n|(?<=[.!?。])\s+/).map((s) => s.trim()).filter(Boolean);

function koreanSentenceRequestsFile(sentence: string): boolean {
  if (HOW_TO_RE.test(sentence) || CODE_REQUEST_RE.test(sentence)) return false;
  for (const format of sentence.matchAll(FORMAT_WORD_RE)) {
    const after = sentence.slice(format.index + format[0].length);
    if (EXISTING_FILE_BEFORE_RE.test(sentence.slice(0, format.index)) || FORMAT_AS_SOURCE_RE.test(after)) continue;
    for (const verb of after.matchAll(VERB_RE)) {
      if (verb.index > VERB_WINDOW_CHARS) break;
      if (SOURCE_WORK_BETWEEN_RE.test(after.slice(0, verb.index))) break;
      const tail = after.slice(verb.index + verb[0].length);
      if (DIRECT_REQUEST_RE.test(tail)) return true;
      if (DIRECTIVE_RE.test(tail) && !PROGRAM_SUBJECT_RE.test(sentence)) return true;
      if (CONNECTIVE_RE.test(tail) && REQUEST_END_RE.test(tail)) return true;
    }
  }
  return false;
}

/**
 * 문서 파일을 만들어 달라는 요청인가 — 맞으면 채팅 모델의 선택에 맡기지 않고 작업으로 보낸다.
 * 문장 단위로 보며 하나라도 요청이면 참이다. 발표자료 제작(채팅 스킬)은 거짓.
 */
export function isFileDeliverableRequest(text: string): boolean {
  if (!text.trim() || detectPresentationChatIntent(text)) return false;
  return sentencesOf(text).some(
    (s) => koreanSentenceRequestsFile(s) || (EN_REQUEST_RE.test(s) && !EN_HOW_TO_RE.test(s)),
  );
}
