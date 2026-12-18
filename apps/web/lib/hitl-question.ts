/**
 * 질문형 승인(HITL) 판별·표시 보조 — 도구 승인이 아니라 사람의 답을 기다리는 항목.
 *
 * 백엔드 `config/tool-policy.ts` 의 `HITL_ALWAYS_WAIT_TOOLS` 와 짝이다. `mcp_elicit`(F13.10)는 외부 MCP 서버가
 * 도구 실행 중 요청한 입력으로, 인자에 `server`·`question`·`requestedSchema` 가 실린다.
 * `model_switch` 는 배정한 외부 역할 모델을 못 쓰게 됐을 때 로컬로 바꿀지 묻는 질문(백엔드 `config/role-model-fallback.ts`).
 */
export const MODEL_SWITCH_QUESTION_TOOL = "model_switch";
export const HITL_QUESTION_TOOLS: ReadonlySet<string> = new Set(["ask_human", "mcp_elicit", MODEL_SWITCH_QUESTION_TOOL]);

/** 역할 모델 전환 질문의 선택지 id — 답변 글로 그대로 보낸다(백엔드 `MODEL_SWITCH_CHOICES`). */
export const MODEL_SWITCH_CHOICES = ["local_once", "local_always", "retry", "abort"] as const;
export type ModelSwitchChoice = (typeof MODEL_SWITCH_CHOICES)[number];

export interface ModelSwitchQuestion {
  role: string;
  fromModel: string;
  toModel: string;
  /** provider 오류 코드 또는 NO_RESPONSE */
  reason: string;
  /** 이번 질문의 선택지 — 질문 상한에 닿으면 retry 가 빠진다 */
  choices: ModelSwitchChoice[];
}

/** 역할 모델 전환 질문이면 카드에 그릴 구조 — 아니거나 모양이 다르면 null(일반 질문으로 그린다). */
export function modelSwitchQuestion(toolName: string, args?: Record<string, unknown>): ModelSwitchQuestion | null {
  if (toolName !== MODEL_SWITCH_QUESTION_TOOL || !args) return null;
  const str = (v: unknown) => (typeof v === "string" ? v : "");
  const raw = Array.isArray(args.answerChoices) ? args.answerChoices : [];
  const choices = MODEL_SWITCH_CHOICES.filter((c) => raw.includes(c));
  if (choices.length === 0) return null;
  return { role: str(args.role), fromModel: str(args.fromModel), toModel: str(args.toModel), reason: str(args.reason), choices };
}

/** 키·구독·모델 접근 문제로 묶는 사유 — 사용자가 할 일이 같다(설정 확인). */
const MODEL_SWITCH_ACCESS_REASONS = new Set(["INVALID_API_KEY", "API_KEY_DISABLED", "MISSING_API_KEY", "SUBSCRIPTION_REQUIRED", "MODEL_ACCESS_RESTRICTED", "MODEL_NOT_FOUND"]);
const MODEL_SWITCH_OWN_REASONS = new Set(["INSUFFICIENT_CREDIT", "QUOTA_EXCEEDED", "NO_RESPONSE"]);

/** 사유 → 번역 키(modelSwitch.reasons.*). 모르는 코드는 other(코드를 함께 보인다). */
export function modelSwitchReasonKey(reason: string): string {
  if (MODEL_SWITCH_OWN_REASONS.has(reason)) return reason;
  return MODEL_SWITCH_ACCESS_REASONS.has(reason) ? "access" : "other";
}

export function isQuestionApproval(toolName: string): boolean {
  return HITL_QUESTION_TOOLS.has(toolName);
}

/**
 * 브라우저 넘겨받기를 요청한 질문인가 — 에이전트가 `ask_human` 에 `handoff:'browser'` 를 실었다(공유 샌드박스 브라우저 1단계).
 * 서버는 샌드박스 브라우저를 쓸 수 있는 작업에서만 이 인자를 남긴다. 질문 카드가 "브라우저 열기"를 보인다.
 */
export function isBrowserHandoffQuestion(toolName: string, args?: Record<string, unknown>): boolean {
  return toolName === "ask_human" && args?.handoff === "browser";
}

/**
 * 글이 아니라 승인·거절로 답하는 질문인가 — 서버가 `ask_human` 에 `answerMode:'approval'` 을 실었다
 * (결과를 알 수 없는 브라우저 쓰기를 다시 해도 되는지 묻는 확인, 백엔드 `browser-unresolved-gate.ts`).
 * 글 답은 거절로 처리되므로 입력란 대신 승인 버튼을 보인다. 질문형이라 자동 승인 대상은 아니다.
 */
export function isApprovalQuestion(toolName: string, args?: Record<string, unknown>): boolean {
  return toolName === "ask_human" && args?.answerMode === "approval";
}

interface ElicitSchemaLike {
  properties?: Record<string, { type?: string }>;
  required?: string[];
}

/** mcp_elicit 답변 안내 — 서버 이름, 항목 목록(필수는 *), 항목이 둘 이상이면 JSON 예시. 다른 승인은 null. */
export function elicitationHint(
  toolName: string,
  args?: Record<string, unknown>,
): { server: string; fields: string; jsonExample: string | null } | null {
  if (toolName !== "mcp_elicit" || !args) return null;
  const schema = (args.requestedSchema ?? {}) as ElicitSchemaLike;
  const keys = Object.keys(schema.properties ?? {});
  const required = new Set(schema.required ?? []);
  const example = Object.fromEntries(
    keys.map((k) => [k, schema.properties?.[k]?.type === "string" || !schema.properties?.[k]?.type ? "…" : 0]),
  );
  return {
    server: typeof args.server === "string" ? args.server : "",
    fields: keys.map((k) => (required.has(k) ? `${k}*` : k)).join(", "),
    jsonExample: keys.length > 1 ? JSON.stringify(example) : null,
  };
}

/** 구조화 질문 한 건 — 백엔드 `services/task-sandbox/ask-human.ts` 의 AskHumanQuestion 과 짝이다. */
export interface StructuredQuestion {
  question: string;
  options?: string[];
  /** options 중 하나. */
  recommended?: string;
}

/**
 * ask_human 인자의 `questions`(질문 여러 개·선택지·권장안)를 읽는다. 없거나 모양이 다르면 null —
 * 호출부는 종전처럼 `question` 문자열을 보여 준다(서버가 같은 내용을 줄글로 넣어 둔다).
 */
export function structuredQuestions(
  toolName: string,
  args?: Record<string, unknown>,
): { intro: string; questions: StructuredQuestion[] } | null {
  if (toolName !== "ask_human" || !args || !Array.isArray(args.questions)) return null;
  const questions: StructuredQuestion[] = [];
  for (const raw of args.questions) {
    const r = raw as { question?: unknown; options?: unknown; recommended?: unknown } | null;
    if (!r || typeof r.question !== "string" || !r.question) return null;
    const options = Array.isArray(r.options) ? r.options.filter((o): o is string => typeof o === "string" && o.length > 0) : [];
    questions.push({
      question: r.question,
      ...(options.length > 0 ? { options } : {}),
      ...(typeof r.recommended === "string" && options.includes(r.recommended) ? { recommended: r.recommended } : {}),
    });
  }
  if (questions.length === 0) return null;
  return { intro: typeof args.intro === "string" ? args.intro : "", questions };
}

/** 질문별로 고른 답(질문 순번 → 답)을 답변 글 하나로 엮는다 — 답변 채널은 글 하나다. 질문이 하나면 답 그대로. */
export function composeStructuredAnswer(
  questions: readonly StructuredQuestion[],
  picks: Readonly<Record<number, string>>,
): string {
  if (questions.length === 1) return picks[0] ?? "";
  return questions
    .map((_, i) => (picks[i] ? `${i + 1}) ${picks[i]}` : ""))
    .filter((s) => s.length > 0)
    .join("; ");
}
