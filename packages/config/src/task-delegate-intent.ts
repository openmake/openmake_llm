/**
 * 백그라운드 작업 위임 의도 — 서버의 위임 도구 노출·위임 확정이 쓰는 판정(발표자료 판정은 웹의 첨부 자동 위임도 쓴다).
 *
 * 두 단계다.
 *  1. `hasTaskDelegateIntent` — 넓은 의도. 걸리면 채팅 모델에게 위임 도구를 보인다(모델이 고른다).
 *  2. `isFileDeliverableRequest`(file-deliverable-request.ts) — 그중 사용자가 문서 파일을 만들라고 분명히 명령한 요청. 모델의 선택에
 *     맡기지 않고 작업으로 보낸다. 1단계에 걸린 말만 본다(부분집합) — 확정한 턴에는 위임 도구가 늘 노출돼 있다.
 *     그래서 1단계를 넓히면 2단계 모양에 맞는 말의 확정도 함께 넓어진다.
 */

import { mentionsFileOrderInOtherLanguage } from "./file-request-other-languages";

/** 문서 파일 형식 — 채팅 글로는 만들 수 없고 샌드박스에서 파일로 만들어야 하는 것 */
const DOCUMENT_FORMATS = "엑셀|스프레드시트|xlsx|csv|pdf|pptx?|docx?";
/** 그 밖의 산출물 — 채팅의 코드 블록으로도 답할 수 있어 모델이 고른다 */
const GENERAL_DELIVERABLES = "파일|스크립트|프로그램";
const PRODUCE_VERBS = "만들|생성|작성|제작|저장|변환|출력";
const EN_PRODUCE_VERBS = "create|generate|build|write";
export const EN_DOCUMENT_FORMATS = "excel|spreadsheet|powerpoint|xlsx|csv|pdf|pptx?|docx?";
/** 문서 파일을 만들라는 동사 — 두 단계가 같은 목록을 쓴다 */
export const EN_FILE_VERBS = `${EN_PRODUCE_VERBS}|make|prepare|produce`;
/** 만드는 동사와 형식 사이의 꾸밈말 — 전치사가 끼면 형식 낱말은 만들 것이 아니라 주제·재료다("a summary of the attached pdf") */
export const EN_MODIFIERS = "(?:(?!(?:about|of|for|from|on|with|to|in|into|as|that|which|who|this|these|those|attached|existing|uploaded|using|and|or|by|via|between|sure|sense)\\b)[\\w&/-]+(?::\\d+)?\\s+){0,6}?";
/** 형식 낱말이 꾸미는 것이 파일이 아니다("excel tips", "a pdf viewer") */
const EN_NOT_A_FILE = "(?!\\s+(?:tips?|tricks?|advice|ideas?|help|shortcuts?|skills?|lessons?|courses?|tutorials?|formulas?|functions?|questions?|problems?|viewer|reader|parser|editor|converter|plugin)\\b)";

/** 도구만으로 하는 백그라운드 일(조사 등)도 되는 의도 — 샌드박스가 없는 서버에서도 맡길 수 있다 */
const BACKGROUND_INTENT_RES: readonly RegExp[] = [
  /백그라운드|에이전트\s*작업/i,
  /장시간|(시간이?\s*)?오래\s*걸(리|려)|시간\s*오래/i,
  /in\s+the\s+background|as\s+an?\s+agent\s+task/i,
];

/** 파일을 만들거나 코드를 돌리는 일 — 샌드박스에서만 된다. '보고서' 는 채팅 보고서 흐름과 겹쳐 일부러 뺐다. */
const SANDBOX_INTENT_RES: readonly RegExp[] = [
  new RegExp(`(${GENERAL_DELIVERABLES}|${DOCUMENT_FORMATS})[^\\n]{0,20}?(${PRODUCE_VERBS})`, "i"),
  /코드를?\s*(실행|돌려|구동)|스크립트를?\s*(실행|돌려|구동)/i,
  new RegExp(`(${EN_PRODUCE_VERBS})\\s+(a\\s+)?[^\\n]{0,15}?(file|script|(?:${EN_DOCUMENT_FORMATS})(?![a-z])${EN_NOT_A_FILE})`, "i"),
  // "make a one-page landscape Word document", "prepare a spreadsheet" — 동사와 형식 사이에 꾸밈말만 있다(확정 판정과 같은 모양)
  new RegExp(`\\b(?:${EN_FILE_VERBS}|give)\\s+(?:(?:me|us)\\s+)?${EN_MODIFIERS}\\.?(?:${EN_DOCUMENT_FORMATS}|word\\s+(?:files?|documents?|docs?))(?![a-z0-9])${EN_NOT_A_FILE}`, "i"),
  // "… as a PowerPoint deck", "… to a .xlsx file", "… save it as agenda.docx" — 산출물 낱말이 문장 뒤에 온다
  new RegExp(`\\b(?:${EN_PRODUCE_VERBS}|make|give\\s+(?:me|us)|convert|export|save|turn|put)\\b[^\\n?!]{0,120}?\\s(?:as|to|into)\\s+(?:[a-z]+\\s+){0,3}?(?:[\\w-]*\\.)?(?:${EN_DOCUMENT_FORMATS}|word\\s+(?:file|document|doc))(?![a-z0-9])`, "i"),
];

// ── 문서 파일을 달라는 말 ────────────────────────────────────────
// "엑셀로 정리해서 줘", "I need a PDF packing list" 처럼 만들라는 동사가 없어도 형식 낱말이 **받을 결과**이면 노출한다.
// 방법을 묻거나 있는 파일을 읽어 달라는 말은 형식 낱말이 나와도 결과가 아니다.

/** 받을 파일을 부르는 말 — "엑셀 표 하나", "ppt 한 장짜리", "PDF 책자처럼" */
const KO_FORMAT = "(?<![a-z0-9])(?:엑셀|스프레드\\s*시트|xlsx|csv|pdf|피디에프|pptx?|피피티|파워포인트|파포|docx?|워드|word|excel|powerpoint)(?![a-z0-9])";
const KO_FILE_PHRASE = `${KO_FORMAT}[)\\]"'”’]*(?:\\s*(?:파일|문서|시트|표|양식|서식|자료|책자|형식|형태|버전|본|슬라이드|발표\\s*자료|하나|한\\s*(?:개|장|부)|(?:\\d+|[두세네열]|다섯)\\s*(?:장|쪽|페이지)|짜리|정도|처럼|만|좀))*`;
const KO_GIVE = "(?:줘|주(?:세|십|시|실|라|셈|면)|줄\\s*(?:래|수|레)|죠|달라|다오|부탁|필요|싶|받아?\\s*볼\\s*수|받을\\s*수|될까)";
// 있어도 없어도 되는 조사는 뒤의 공백과 한 묶음으로 쓴다(`\\s*(?:(?:을|를)\\s*)?`) — 공백을 묶음 밖에 두면 조사가 없을 때 앞의 공백과 겹친다
const KO_WANTED_RES: readonly RegExp[] = [
  // "엑셀로 옮겨줘", "PDF 파일로 부탁드려요" — "pdf로 된 계약서"·"엑셀로 하는 법" 은 아니다
  new RegExp(`${KO_FILE_PHRASE}\\s*(?:(?:으로|로)(?:도|만|는)?(?!\\s*(?:된|되어|만든|작성된|받은|온|하는|열어))|처럼)[^\\n?!.]{0,40}?${KO_GIVE}`, "i"),
  // "엑셀에 넣어서 줘", "워드 문서 하나로 합쳐줘"
  new RegExp(`${KO_FILE_PHRASE}\\s*(?:에|에다가?)\\s+(?:[가-힣]+\\s+){0,2}?(?:넣|담|옮|정리|채워|적어|써|입력|기록)[^\\n?!.]{0,20}?${KO_GIVE}`, "i"),
  // "엑셀 표 좀 만들어줘", "pdf 하나 부탁드려요", "엑셀파일 하나 줘"
  new RegExp(`${KO_FILE_PHRASE}\\s*(?:(?:을|를|이|가)\\s*)?(?:(?:좀|꼭|새로|다시|빨리|[가-힣]{1,5}(?:게|히))\\s+){0,2}?(?:(?:만들|만드|생성|작성|제작|준비|구성|디자인|꾸[며미]|짜|뽑|내보내|보내)[^\\n?!.]{0,12}?)?${KO_GIVE}`, "i"),
  // "엑셀로 근무표 돌려줘" 는 첫 줄, "엑셀 근무표 만들어줘"·"워드 양식으로 하나 짜줘" 처럼 형식이 문서를 꾸민다
  new RegExp(`${KO_FILE_PHRASE}\\s+[가-힣]{2,8}\\s*(?:(?:을|를)\\s*)?(?:(?:좀|하나)\\s*)?(?:만들|작성|제작|준비|짜|뽑)[^\\n?!.]{0,8}?${KO_GIVE}`, "i"),
];
/** 답을 채팅으로 듣겠다는 말 — 방법, 있는 파일 읽기·점검 */
const KO_ANSWER_ONLY_RE = /방법|(?:하는|만드는|쓰는|넣는|바꾸는)\s*(?:법|거)|어떻게|(?:^|\s)왜(?=\s|$)|(?:알려|봐|찾아|추천해|설명해|읽어|확인해|검토해|가르쳐|골라|말해)\s*(?:줘|주|줄)|의견|여기(?:에|다)?\s*(?:써|적)/;

const EN_FILE_PHRASE = "(?:(?:excel|word|powerpoint|ppt|pdf|csv|xlsx|docx)\\s+(?:files?|documents?|docs?|decks?|sheets?|workbooks?|spreadsheets?|presentations?|slides|version|copy|format)|\\.?(?:xlsx|csv|pdf|pptx?|docx?)|spreadsheets?|excel|powerpoint|Word)(?![a-z0-9])" + EN_NOT_A_FILE;
const EN_WANT = "(?:(?:i|we)(?:['’]d|\\s+would)?\\s+(?:also\\s+|really\\s+)?(?:need|want|like|love)|\\b(?:needs|wants)|(?:i['’]m|we['’]re|i\\s+am|we\\s+are)\\s+(?:after|looking\\s+for)|(?:can|could|would|will|may)\\s+(?:you|u|i|we|this|these|that|those|it|the|my)|(?:^|[.!,]\\s*|\\b(?:please|pls|plz|and|then|just|hey|hi|ok|so)\\s+)(?:need|want|looking\\s+for|send|get|give|put|turn|draft|type|lay\\s+out|design|arrange|fill|provide|deliver|compile|organi[sz]e|collect|combine|merge|copy|move|pull|list|set\\s+up|do|convert|export|save|format|make|create|build|write|prepare|produce|generate|have)|please|pls)";
const EN_WANTED_RES: readonly RegExp[] = [
  // "put it in an excel file", "that recipe as a pdf", "a calculator in Excel" — "in the pdf"·"on my powerpoint" 는 있는 파일이다
  new RegExp(`${EN_WANT}\\b[^\\n?!]{0,160}?\\s(?:as|into|in|to)\\s+(?:(?:an?|one|new|single|proper|simple|editable|printable)\\s+){0,3}(?:[\\w-]+\\.)?${EN_FILE_PHRASE}`, "i"),
  // "i need an excel file", "send me a csv with …", "a PDF packing list"
  new RegExp(`${EN_WANT}\\b[^\\n?!.]{0,80}?\\b(?:an?|one|some|new|quick|simple)\\s+${EN_MODIFIERS}${EN_FILE_PHRASE}`, "i"),
];
const EN_ANSWER_ONLY_RE = /\bhow\s+(?:to|do|does|can|could|would|should|come)\b|\bwhy\b|^(?:what|where|when|which|who|is|are|does|do|did)\b|\b(?:explain|summari[sz]e|proofread|check|review|read|open|fix|look\s+at|tell\s+me|help\s+with|trouble|learn|teach)\b(?![^\n]{0,80}\b(?:and|then)\b)/i;

function wantsDocumentFile(text: string): boolean {
  return text.split(/(?<=[.!?。])\s+|\n/).some((sentence) =>
    (!KO_ANSWER_ONLY_RE.test(sentence) && KO_WANTED_RES.some((re) => re.test(sentence)))
    || (!EN_ANSWER_ONLY_RE.test(sentence.trim()) && EN_WANTED_RES.some((re) => re.test(sentence))));
}

/** 맡긴다면 샌드박스가 있어야 하는 일인가 — 파일을 만들거나 코드를 돌린다 */
export function needsTaskSandbox(text: string): boolean {
  return SANDBOX_INTENT_RES.some((re) => re.test(text)) || wantsDocumentFile(text) || mentionsFileOrderInOtherLanguage(text);
}

/** 위임 의도 — 위임 도구(delegate_agent_task) 노출 조건 */
export function hasTaskDelegateIntent(text: string): boolean {
  return BACKGROUND_INTENT_RES.some((re) => re.test(text)) || needsTaskSandbox(text);
}

/** 발표자료 제작 낱말 — 채팅에만 발표자료 스킬이 연결돼 있어 위임하지 않는다. */
const PRESENTATION_CHAT_TOKENS: readonly string[] = [
  "발표자료", "발표 자료", "발표용", "프레젠테이션", "슬라이드", "피치덱", "피치 덱",
  "presentation", "slide", "pitch deck",
];
/** 명시적 .pptx 파일 산출 요청 — 진짜 파일이 필요하므로 발표 의도라도 위임한다. */
const EXPLICIT_PPTX_FILE_RE = /pptx|(?:ppt|파워포인트|powerpoint)\s*(?:파일|files?\b)/i;

/** 발표자료 제작 요청이라 채팅에 남겨야 하는가. 명시적 pptx 파일 요청은 아니다. */
export function detectPresentationChatIntent(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (!t || EXPLICIT_PPTX_FILE_RE.test(t)) return false;
  return PRESENTATION_CHAT_TOKENS.some((tok) => t.includes(tok));
}
