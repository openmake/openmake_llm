/**
 * 백그라운드 작업 위임 의도 — 서버의 위임 도구 노출·위임 확정이 쓰는 판정(발표자료 판정은 웹의 첨부 자동 위임도 쓴다).
 *
 * 두 단계다.
 *  1. `TASK_DELEGATE_INTENT_PATTERNS` — 넓은 의도. 걸리면 채팅 모델에게 위임 도구를 보인다(모델이 고른다).
 *  2. `isFileDeliverableRequest`(file-deliverable-request.ts) — 그중 사용자가 문서 파일을 만들라고 분명히 명령한 요청. 모델의 선택에
 *     맡기지 않고 작업으로 보낸다. 1단계에 걸린 말만 본다(부분집합) — 확정한 턴에는 위임 도구가 늘 노출돼 있다.
 */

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
export const EN_MODIFIERS = "(?:(?!(?:about|of|for|from|on|with|to|in|into|as|that|which|who|this|these|those|attached|existing|uploaded|using|and|or|by|via|between)\\b)[\\w&-]+(?::\\d+)?\\s+){0,6}?";

/** 위임 의도 — 위임 도구(delegate_agent_task) 노출 조건. '보고서' 는 채팅 보고서 흐름과 겹쳐 일부러 뺐다. */
export const TASK_DELEGATE_INTENT_PATTERNS: readonly RegExp[] = [
  /백그라운드|에이전트\s*작업/i,
  new RegExp(`(${GENERAL_DELIVERABLES}|${DOCUMENT_FORMATS})[^\\n]{0,20}?(${PRODUCE_VERBS})`, "i"),
  new RegExp(`(?:워드|파워포인트)\\s*(?:파일|문서)[^\\n]{0,20}?(?:${PRODUCE_VERBS})`, "i"),
  // "엑셀로 뽑아줘", "워드 파일로 내보내줘" — 이 두 동사는 다른 뜻으로도 흔해 "<형식>로" 뒤에서만 본다
  new RegExp(`(?:(?:${DOCUMENT_FORMATS})\\s*(?:파일\\s*)?|(?:워드|파워포인트)\\s*(?:파일|문서)\\s*)(?:으로|로)[^\\n]{0,20}?(?:내보내|뽑)`, "i"),
  /코드를?\s*(실행|돌려|구동)|스크립트를?\s*(실행|돌려|구동)/i,
  /장시간|(시간이?\s*)?오래\s*걸(리|려)|시간\s*오래/i,
  new RegExp(
    `in\\s+the\\s+background|as\\s+an?\\s+agent\\s+task|(${EN_PRODUCE_VERBS})\\s+(a\\s+)?[^\\n]{0,15}?(file|script|${EN_DOCUMENT_FORMATS})`,
    "i",
  ),
  // "make a one-page landscape Word document", "prepare a spreadsheet" — 동사와 형식 사이에 꾸밈말만 있다(확정 판정과 같은 모양)
  new RegExp(`\\b(?:${EN_FILE_VERBS}|give)\\s+(?:(?:me|us)\\s+)?${EN_MODIFIERS}\\.?(?:${EN_DOCUMENT_FORMATS}|word\\s+(?:files?|documents?|docs?))(?![a-z0-9])`, "i"),
  // "make me a summary of this as an Excel file" — 사이에 다른 말이 끼면 문서 파일이라고 말했을 때만
  new RegExp(`\\b(?:make|prepare|produce|give\\s+(?:me|us))\\s+[^\\n.?!]{0,60}?(?:(?:${EN_DOCUMENT_FORMATS}|word)\\s+(?:files?|docs?|documents?|decks?|workbooks?|spreadsheets?|presentations?)|xlsx|pptx|docx|pdf\\s+(?:of|from|with|version|resume|cv|invoice|report|letter|handout|flyer|brochure|certificate|worksheet|schedule|checklist|booklet))(?![a-z0-9])`, "i"),
  // "… as a PowerPoint deck", "… to a .xlsx file", "… save it as agenda.docx" — 산출물 낱말이 문장 뒤에 온다
  new RegExp(
    `\\b(?:${EN_PRODUCE_VERBS}|make|give\\s+(?:me|us)|convert|export|save|turn|put)\\b[^\\n?!]{0,120}?\\s(?:as|to|into)\\s+(?:[a-z]+\\s+){0,3}?(?:[\\w-]*\\.)?(?:${EN_DOCUMENT_FORMATS}|word\\s+(?:file|document|doc))(?![a-z0-9])`,
    "i",
  ),
];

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
