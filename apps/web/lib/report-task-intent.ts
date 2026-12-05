/**
 * @module lib/report-task-intent
 * @description 채팅 → 에이전트 작업 자동 위임(P1 Phase 2) — 조사형 보고서 의도 감지.
 *
 * 첨부 없이 "X를 조사해서 보고서로 작성해줘" 류의 self-contained 조사+보고서 요청은
 * 스트리밍 채팅(도구 5턴 예산) 대신 에이전트 작업으로 위임한다 — 더 많은 조사 턴 +
 * 채팅 비블로킹. 백엔드가 goal 의 보고서 의도를 감지해 reportdata 계약을 주입하고,
 * 최종 답변을 고정 템플릿으로 렌더해 아티팩트 칩으로 인라인 표시한다.
 *
 * 위임하지 않는 경우:
 * - 조사 동사 없이 보고서만 요청("html 보고서로 만들어줘") — 채팅 P1 파이프라인이 처리
 * - 대화 맥락 참조("지금까지 내용을 보고서로") — 작업은 채팅 히스토리를 볼 수 없다
 * - 낱말이 조사·보고서의 뜻으로 쓰이지 않은 경우(2026-12-06 좁힘 — 종전엔 부분일치라 아래가 모두 위임됐다):
 *   "알아보기 쉽게"(알아보) · "조사하지 말고"(부정) · "research paper"(research ⊃ search, 명사 research) ·
 *   "찾아보고서 알려줘"(-아 보고서 = 찾아보고+서)
 *
 * 프론트 휴리스틱(L2 config) — 낱말·정규식은 아래 명명 상수로 외부화. file-task-intent 와 동일 패턴.
 * 서버의 보고서 판정(`REPORT_INTENT_PATTERNS` — 작업 goal 에 reportdata 계약을 넣을지)과는 별개 규칙이다.
 */

/** 영어 한정사 — 뒤의 research/search 가 이미 있는 자료를 가리키는 명사로 쓰였다는 신호("this research paper"). */
const EN_DETERMINERS = "this|that|these|those|my|your|our|his|her|their|its";

/** 영어 research/search 뒤에 오면 명사로 쓰인 것 — 조사하라는 말이 아니라 주제·자료("research paper", "search trends"). */
const EN_NOUN_FOLLOWERS = [
  "paper", "papers", "article", "articles", "study", "studies", "finding", "findings", "result", "results",
  "data", "notes", "team", "group", "proposal", "question", "questions", "topic", "field", "method", "methods",
  "methodology", "engine", "engines", "bar", "box", "history", "console", "query", "queries", "term", "terms",
  "ranking", "rankings", "traffic", "ads", "trend", "trends", "volume", "optimization", "function", "feature",
  "algorithm", "algorithms", "index", "intent", "api",
].join("|");

/** 영어 조사 동사 한 낱말을 명사 용법은 빼고 잡는 정규식(낱말 경계 — "research" 안의 "search" 는 잡지 않는다). */
function englishResearchWord(stem: string): RegExp {
  return new RegExp(
    String.raw`(?<!\b(?:${EN_DETERMINERS})\s+)\b${stem}\b(?!\s+(?:${EN_NOUN_FOLLOWERS})\b)`,
  );
}

/**
 * 보고서 산출물 명사(소문자 비교).
 * - 영어는 낱말 경계 — reporter·reporting 은 아니다.
 * - '보고서' 앞이 '아·어·해' 면 "찾아보고서·읽어보고서·검색해보고서"(-아/어 보고 + 서)라 명사가 아니다.
 *   붙여 쓴 "영어보고서·피해보고서" 는 놓친다(띄어 쓰면 잡는다).
 */
const REPORT_NOUN_PATTERNS: readonly RegExp[] = [
  /(?<![아어해])보고서/,
  /리포트/,
  /\breports?\b/,
];

/**
 * 조사·리서치 의도 동사(self-contained 조사 요청 신호, 소문자 비교).
 * - 알아보·찾아보는 "알아보기 쉽게·찾아보기 편하게"(읽기 쉬움), "한눈에 알아보는"(꾸밈말)이면 조사 뜻이 아니다.
 * - 영어는 낱말 경계 + 명사 용법 제외(`englishResearchWord`).
 */
const RESEARCH_VERB_PATTERNS: readonly RegExp[] = [
  /조사/,
  /리서치/,
  /(?:알아|찾아)보(?!기\s*(?:쉽|좋|편|어렵|힘들)|는)/,
  /검색해/,
  /찾아서/,
  englishResearchWord("research(?:es|ed|ing)?"),
  englishResearchWord("search(?:es|ed|ing)?"),
  /\binvestigat(?:e|es|ed|ing)\b/,
];

/** 부정을 볼 범위 — 조사 동사·보고서 명사의 앞뒤 이 글자 수 안. */
const NEGATION_WINDOW_CHARS = 40;

/**
 * 낱말 바로 뒤에 오면 그 낱말을 부정하는 말 — "조사하지 말고", "조사는 필요 없이", "검색해 보지 마",
 * "보고서 말고"(보고서가 아니라 다른 산출물).
 */
const NEGATION_AFTER_PATTERNS: readonly RegExp[] = [
  /^(?:은|는|도|을|를|까지(?:는|도)?)?\s*(?:(?:하|해\s*보|보)?지\s*(?:말|마|않)|(?:할\s*)?필요(?:는|가|도)?\s*없|없이|안\s*하|말고|빼고)/,
];

/**
 * 낱말 바로 앞에 오면 그 낱말을 부정하는 말 — "안 찾아보고", "don't research", "without searching",
 * "no need to search", "not a report". 영어는 사이에 낱말 셋까지(구두점이 끼면 끊긴다).
 */
const NEGATION_BEFORE_PATTERNS: readonly RegExp[] = [
  /(?:^|\s)안\s*$/,
  /\b(?:don[’']?t|do\s+not|doesn[’']?t|no\s+need\s+to|without|never|not|no|instead\s+of|rather\s+than|skip)\s+(?:[\w’'-]+\s+){0,3}$/,
];

/**
 * 대화 맥락 참조 — 작업이 채팅 히스토리를 볼 수 없으므로 위임 제외.
 * 영어는 한국어 낱말과 같은 뜻만("지금까지"=so far, "위 내용"=the above, "이 내용"=this content, "방금"=just now).
 */
const CONTEXT_REFERENCE_PATTERNS: readonly RegExp[] = [
  /지금까지|위 내용|이 내용|방금|아까|지금 내용|위의 내용/,
  /\b(?:so far|the above|this content|just now|this conversation|(?:the )?previous (?:answer|reply|response|message))\b/,
];

/** 전역 검색용 사본 — 낱말이 여러 번 나오면 부정되지 않은 것이 하나라도 있는지 본다. */
const toGlobal = (re: RegExp) => new RegExp(re.source, `${re.flags.replace("g", "")}g`);
const REPORT_NOUN_SCAN = REPORT_NOUN_PATTERNS.map(toGlobal);
const RESEARCH_VERB_SCAN = RESEARCH_VERB_PATTERNS.map(toGlobal);

/** 부정되지 않은 채로 한 번이라도 나오는가. */
function hasAffirmed(text: string, patterns: readonly RegExp[]): boolean {
  return patterns.some((re) => {
    for (const m of text.matchAll(re)) {
      const start = m.index ?? 0;
      const end = start + m[0].length;
      const before = text.slice(Math.max(0, start - NEGATION_WINDOW_CHARS), start);
      const after = text.slice(end, end + NEGATION_WINDOW_CHARS);
      const negated = NEGATION_BEFORE_PATTERNS.some((n) => n.test(before)) || NEGATION_AFTER_PATTERNS.some((n) => n.test(after));
      if (!negated) return true;
    }
    return false;
  });
}

/**
 * 메시지가 "조사해서 보고서 작성" 의도인지 판정.
 * 호출부에서 "첨부가 없는지"는 별도로 확인한다(이 함수는 텍스트 의도만).
 */
export function detectReportTaskIntent(text: string): boolean {
  const t = text.trim().toLowerCase();
  if (!t) return false;
  if (CONTEXT_REFERENCE_PATTERNS.some((re) => re.test(t))) return false;
  return hasAffirmed(t, REPORT_NOUN_SCAN) && hasAffirmed(t, RESEARCH_VERB_SCAN);
}
