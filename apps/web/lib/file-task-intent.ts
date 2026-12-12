/**
 * @module lib/file-task-intent
 * @description 채팅 → 에이전트 작업 자동 위임(Option B) 의 의도 감지.
 *
 * 일반 채팅에서 파일을 첨부하고 "가공/편집/생성/정밀분석" 을 요청하면, 스트리밍 채팅
 * 대신 에이전트 작업(샌드박스 python — openpyxl/python-docx/reportlab)으로 자동 위임한다.
 * 순수 읽기/요약("이 파일 뭐야", "요약해줘")은 위임하지 않고 기존 채팅 추출 경로를 유지.
 *
 * 프론트 휴리스틱(L2 config) — 키워드는 아래 상수로 외부화. 백엔드/LLM 재분류 없이 즉시 판정.
 */

/**
 * 파일 가공·생성·정밀분석 의도를 나타내는 동사·명사 토큰(부분일치, 소문자 비교).
 * 순수 읽기 동사(요약/설명/뭐야/읽어)는 의도적으로 제외 — 그건 채팅이 더 빠르다.
 */
const FILE_TASK_INTENT_TOKENS: readonly string[] = [
  // 편집·변환·가공 (한국어)
  "편집", "수정", "고쳐", "바꿔", "변경", "변환", "합쳐", "병합", "나눠", "분할",
  "계산", "합계", "평균", "집계", "피벗", "정렬", "필터", "추출", "채워", "정리",
  "작성", "생성", "만들", "저장", "다운로드", "내려받", "분석", "파일로",
  // English
  "edit", "modify", "convert", "merge", "split", "calculat", "average", "pivot",
  "sort", "filter", "extract", "generate", "create", "make", "save", "download",
  "export", "analyze", "analyse",
];

/**
 * 출력 형식 낱말 — 산출 형식으로 쓰일 때만("엑셀로", "xlsx 파일로", "to/as/into pdf") 가공 의도로 본다.
 * 대상으로만 쓰이면("이 엑셀 파일 뭐야", 파일 이름 "sample-audit.csv") 읽기다(하네스 C1, 운영 1.173.6 재현).
 */
const FILE_TASK_FORMAT_WORDS: readonly string[] = [
  "엑셀", "xlsx", "워드", "docx", "pptx", "ppt", "pdf", "csv", "시트", "spreadsheet",
];
const FORMAT_ALT = FILE_TASK_FORMAT_WORDS.join("|");
const FILE_TASK_OUTPUT_FORMAT_RE = new RegExp(
  `(?:${FORMAT_ALT})\\s*(?:파일\\s*)?(?:으로|로)|\\b(?:to|as|into)\\s+(?:an?\\s+)?(?:${FORMAT_ALT})\\b`,
  "i",
);

/**
 * 부정 표현 — 지운 뒤에 판정한다("변경 금지", "수정하지 말고", "바꾸지 마", "don't modify", "without changing").
 * 지운 뒤에도 가공 요청이 남으면("원본은 수정하지 말고 정렬해서 저장") 위임한다.
 */
const FILE_TASK_NEGATION_PATTERNS: readonly RegExp[] = [
  /(?:편집|수정|변경|가공|변환|저장)\s*(?:은|는|을|를|도)?\s*(?:하지\s*(?:마|말|않)|금지|않|없이|불가|말고)/g,
  /(?:바꾸|고치|건드리|만지|손대)지\s*(?:마|말|않)/g,
  /\b(?:don'?t|do\s+not|never|no\s+need\s+to)\s+(?:edit|modify|change|alter|convert|save)\w*/gi,
  /\bwithout\s+(?:edit|modify|chang|alter|convert)\w*/gi,
];

/** 문장에서 첨부 이름(확장자 포함)과 부정 표현을 지운다 — 판정 전 정규화. */
function stripNonIntent(text: string, attachedNames: readonly string[]): string {
  let t = text.toLowerCase();
  for (const name of attachedNames) {
    const n = name.trim().toLowerCase();
    if (n) t = t.split(n).join(" ");
  }
  for (const re of FILE_TASK_NEGATION_PATTERNS) t = t.replace(re, " ");
  return t;
}

/**
 * 메시지가 "첨부 파일을 가공/생성" 하려는 의도인지 판정.
 * 호출부에서 "파일이 실제로 첨부됐는지" 는 별도로 확인한다(이 함수는 텍스트 의도만).
 * attachedNames — 첨부 파일 이름. 이름 속 형식 낱말("….csv")이 가공 의도로 읽히지 않게 지운다.
 */
export function detectFileTaskIntent(text: string, attachedNames: readonly string[] = []): boolean {
  const t = stripNonIntent(text.trim(), attachedNames).trim();
  if (!t) return false;
  if (FILE_TASK_INTENT_TOKENS.some((tok) => t.includes(tok))) return true;
  return FILE_TASK_OUTPUT_FORMAT_RE.test(t);
}

/**
 * 발표자료(프레젠테이션) 제작 의도를 나타내는 토큰 — 매칭 시 자동 위임하지 않고
 * 채팅에 남긴다. 채팅 경로에만 presentation-designer 스킬(open-design MCP 도구
 * required 바인딩)이 배선되어 있어, 위임하면 디자인 워크플로우를 잃는다.
 */
const PRESENTATION_CHAT_TOKENS: readonly string[] = [
  "발표자료", "발표 자료", "발표용", "프레젠테이션", "슬라이드", "피치덱", "피치 덱",
  "presentation", "slide", "pitch deck",
];

/**
 * 명시적 .pptx 파일 산출 요청 — 진짜 파일이 필요하므로 발표 의도라도 에이전트
 * 작업(샌드박스 python-pptx)으로 위임을 유지한다. ("pptx", "ppt 파일(로)")
 */
const EXPLICIT_PPTX_FILE_RE = /pptx|ppt\s*파일/i;

/**
 * 발표자료 제작 요청이라 채팅에 남겨야 하는지 판정.
 * 명시적 pptx 파일 요청은 예외 — 위임 유지(true 아님).
 */
export function detectPresentationChatIntent(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (!t || EXPLICIT_PPTX_FILE_RE.test(t)) return false;
  return PRESENTATION_CHAT_TOKENS.some((tok) => t.includes(tok));
}
