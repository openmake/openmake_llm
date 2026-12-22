/**
 * 서버 승인 대기 한 건을 터미널에서 어떻게 받을지 — 판정·표시 글·입력 해석 (순수 함수, I/O 없음).
 *
 * 승인 대기(REST `/api/agent-tasks/approvals/pending`)에는 도구 실행 승인과 **질문**이 섞여 온다. 질문은 사람의 답을
 * 기다리는 항목이라 y/n(승인·거절)로 받으면 뜻이 바뀐다 — 서버는 글 없는 승인을 질문마다 다르게 읽는다:
 *   - ask_human(일반): "사용자가 승인했습니다(계속 진행)" — 답 없이 모델이 제 가정으로 진행한다.
 *   - model_switch: '로컬 모델로 계속'(local_once). 번호·이름을 치면 종전 CLI 는 거절로 보내 작업이 멈췄다.
 *   - mcp_elicit: 빈 답으로 수락(필수 항목이 있으면 거절).
 *   - ask_human + `answerMode:'approval'`: 승인 = 승인, 글 답 = 거절 — 여기만 y/n 이 맞다.
 *   - ask_human + `handoff:'browser'`: 승인하면 질문이 닫혀 웹의 '완료하고 돌려주기'가 만료로 끝난다.
 * 그래서 질문은 종류마다 답을 받는 방식을 따로 둔다 — 웹 `components/approvals/task-approvals.tsx`·iOS
 * `AgentTaskQuestionAnswer.swift` 와 같은 판단이다(넘겨받기는 iOS 처럼 안내와 거절만).
 */
import { structuredQuestions, type StructuredQuestion } from './ask-human';
import { visibleLine } from './visible';

/** 질문형 승인 도구 — 서버 `config/tool-policy.ts` `HITL_ALWAYS_WAIT_TOOLS` 와 같은 집합(시험이 원본과 대조한다). */
export const HITL_QUESTION_TOOLS: ReadonlySet<string> = new Set(['ask_human', 'mcp_elicit', 'model_switch']);
/** 역할 모델 전환 질문 — 서버 `config/role-model-fallback.ts` `MODEL_SWITCH_QUESTION_TOOL`. */
export const MODEL_SWITCH_QUESTION_TOOL = 'model_switch';
const ASK_HUMAN_TOOL = 'ask_human';
const ELICIT_TOOL = 'mcp_elicit';
/** 승인·거절로 답하는 질문의 표지 — 서버 `APPROVAL_ANSWER_MODE`(browser-unresolved-gate.ts). */
export const APPROVAL_ANSWER_MODE = 'approval';
/** 브라우저 넘겨받기 질문의 표지 — 서버·웹 `isBrowserHandoffQuestion`. */
export const BROWSER_HANDOFF = 'browser';

/**
 * 답을 받는 방식.
 * tool: 도구 실행 승인(y/n) · choices: 정해진 선택지(번호) · approval: 승인·거절형 질문(y/n) · browserHandoff: 웹에서만 답할 수
 * 있는 질문(안내 + 거절) · structured: 질문 여러 개·선택지(번호 또는 글) · elicit: 외부 MCP 서버 입력 요청(글) · text: 글.
 */
export type PendingAnswerKind = 'tool' | 'choices' | 'approval' | 'browserHandoff' | 'structured' | 'elicit' | 'text';

/** label 은 보이는 꼴이다 — 화면에 찍고, 이름으로 답하면 이것과 견준다. 보내는 답은 원문 id. */
export interface AnswerChoice { id: string; label: string }

/** 역할 모델 전환 선택지 이름 — 웹 `messages/ko.json` `modelSwitch.choices`·iOS·서버 `MODEL_SWITCH_CHOICE_LABELS` 와 같은 말(시험이 대조). */
export const MODEL_SWITCH_CHOICE_LABELS: Readonly<Record<string, string>> = {
    local_once: '로컬 모델로 계속',
    local_always: '이 역할은 앞으로도 로컬로',
    retry: '다시 시도',
    abort: '작업 중단',
};

/** 글 답 질문에서 거절로 읽는 입력 — 글 답("n"·"아니요")과 겹치지 않게 빗금으로 시작한다. */
export const REJECT_INPUTS: readonly string[] = ['/거절', '/reject'];

export const TEXT = {
    toolHead: '승인 필요',
    questionHead: '답 필요',
    toolChoices: 'y=승인 / n=거부',
    approvalChoices: 'y=승인 / n=거절',
    handoffChoices: 'n=거절 / Enter=웹에서 이어 하기',
    textHint: '답변 입력 (/거절=거절)',
    rejectHint: '거절하려면 /거절 을 입력하세요.',
    choiceHint: (n: number) => `번호(1-${n}) 또는 선택지 이름`,
    needChoice: (n: number) => `1-${n} 사이의 번호나 선택지 이름으로 고르세요.`,
    needAnswer: '답을 입력하세요. 거절하려면 /거절 을 입력하세요.',
    // 웹 넘겨받기 버튼 이름(`agentTasks.takeover.openBrowser`·`complete`)을 그대로 써서 웹에서 무엇을 누를지 알린다 — iOS 안내와 같은 말.
    handoffNotice: '이 질문은 웹에서 이어 주세요. 웹 작업 화면의 ‘브라우저 열기’로 에이전트가 쓰던 브라우저를 넘겨받아 마친 뒤 ‘완료하고 돌려주기’로 답해요. 터미널에서는 거절만 할 수 있어요.',
    handoffLeft: '웹에서 답하기를 기다립니다.',
    elicitHint: (server: string, fields: string) => `${server} 서버의 입력 요청 · 항목: ${fields}`,
    elicitJsonHint: (example: string) => `항목이 둘 이상이면 JSON 으로 답하세요: ${example}`,
} as const;

type Args = Record<string, unknown> | null | undefined;
const asArgs = (args: unknown): Args => (args && typeof args === 'object' ? args as Record<string, unknown> : null);

/** 질문 인자의 선택지 — id 는 서버가 준 순서 그대로(서버가 상한에 닿으면 '다시 시도'를 뺀다). 이름은 표 → 서버 이름 → id. */
export function answerChoices(toolName: string, args?: unknown): AnswerChoice[] {
    const a = asArgs(args);
    const raw = Array.isArray(a?.answerChoices) ? a.answerChoices : [];
    const labels = a?.answerChoiceLabels && typeof a.answerChoiceLabels === 'object' ? a.answerChoiceLabels as Record<string, unknown> : {};
    return raw.filter((c): c is string => typeof c === 'string' && c.length > 0).map((id) => {
        const known = toolName === MODEL_SWITCH_QUESTION_TOOL ? MODEL_SWITCH_CHOICE_LABELS[id] : undefined;
        const sent = typeof labels[id] === 'string' && labels[id] ? labels[id] as string : undefined;
        return { id, label: visibleLine(known ?? sent ?? id) };
    });
}

/**
 * 답을 받는 방식. 순서: 도구 승인 → 정해진 선택지 → (ask_human 만) 넘겨받기 → 승인·거절 → 구조화 → 글.
 * 넘겨받기를 승인·거절보다 앞에 둔다 — 넘겨받기 질문을 승인하면 질문이 닫혀 웹에서 마친 일을 돌려줄 수 없다(iOS 와 같은 순서).
 */
export function pendingAnswerKind(toolName: string, args?: unknown): PendingAnswerKind {
    if (!HITL_QUESTION_TOOLS.has(toolName)) return 'tool';
    if (answerChoices(toolName, args).length > 0) return 'choices';
    if (toolName === ELICIT_TOOL) return 'elicit';
    if (toolName !== ASK_HUMAN_TOOL) return 'text';
    const a = asArgs(args);
    if (a?.handoff === BROWSER_HANDOFF) return 'browserHandoff';
    if (a?.answerMode === APPROVAL_ANSWER_MODE) return 'approval';
    return structuredQuestions(toolName, args) ? 'structured' : 'text';
}

/** 구조화 질문(번호 목록) — `structured` 일 때만 값이 있다. */
export function structuredOf(toolName: string, args?: unknown): { intro: string; questions: StructuredQuestion[] } | null {
    return pendingAnswerKind(toolName, args) === 'structured' ? structuredQuestions(toolName, args) : null;
}

/**
 * 선택지 질문의 줄글에서 서버가 붙인 번호 목록과 그 뒤를 떼어 낸 앞부분 — 목록은 CLI 가 선택지 이름으로 다시 그린다.
 * 목록이 없으면(다른 꼴의 질문) 줄글 전체.
 */
export function choiceQuestionIntro(question: string): string {
    const lines = question.split('\n');
    const at = lines.findIndex((l) => /^\s*1\s*[).]\s/.test(l));
    return (at > 0 ? lines.slice(0, at) : lines).join('\n').trim();
}

/** 선택지 목록 — `  1) 이름`. */
export function renderChoices(choices: readonly AnswerChoice[]): string {
    return choices.map((c, i) => `  ${i + 1}) ${c.label}`).join('\n');
}

const norm = (s: string): string => s.trim().toLowerCase();

/** 입력 한 줄 → 선택지 id. 번호(`2`·`2)`·`2.`·`2번` — 서버 FIXED_CHOICE_NUMBER_PATTERN 과 같은 꼴)·id·이름을 받는다. 빈 입력은 다시 묻는다(동의 없이 고르지 않는다). */
export function interpretChoice(choices: readonly AnswerChoice[], input: string): { ok: true; id: string } | { ok: false; message: string } {
    const t = norm(input);
    const miss = { ok: false as const, message: TEXT.needChoice(choices.length) };
    if (!t) return miss;
    const num = /^(\d+)\s*(?:\)|\.|번)?$/.exec(t);
    if (num) {
        const picked = choices[Number(num[1]) - 1];
        return picked && Number(num[1]) >= 1 ? { ok: true, id: picked.id } : miss;
    }
    const hit = choices.find((c) => norm(c.id) === t || norm(c.label) === t);
    return hit ? { ok: true, id: hit.id } : miss;
}

/** 거절 입력인가. */
export function isRejectInput(input: string): boolean {
    return REJECT_INPUTS.includes(norm(input));
}

/** 글 답 질문의 입력 한 줄 → 답 글 · 거절 · 다시 묻기(빈 입력 — 빈 답은 서버가 받지 않고, 승인으로 바꾸면 답 없이 진행된다). */
export function interpretTextAnswer(input: string): { kind: 'answer'; text: string } | { kind: 'reject' } | { kind: 'retry'; message: string } {
    if (isRejectInput(input)) return { kind: 'reject' };
    const text = input.trim();
    return text ? { kind: 'answer', text } : { kind: 'retry', message: TEXT.needAnswer };
}

/** y/n 입력 → 결정. y·yes 만 승인, 그 밖은 거절(종전 도구 승인과 같은 fail-safe). */
export function interpretYesNo(input: string): 'approve' | 'reject' {
    const t = norm(input);
    return t === 'y' || t === 'yes' ? 'approve' : 'reject';
}

/** 넘겨받기 질문의 입력 → 거절(n·no·/거절) 또는 그대로 둠(그 밖 — 웹에서 답한다). 실수로 친 y 가 질문을 닫지 않게 승인은 없다. */
export function interpretHandoff(input: string): 'reject' | 'leave' {
    const t = norm(input);
    return t === 'n' || t === 'no' || isRejectInput(t) ? 'reject' : 'leave';
}

interface ElicitSchemaLike { properties?: Record<string, { type?: string }>; required?: string[] }

/**
 * mcp_elicit 답변 안내 — 서버 이름·항목(필수는 *)·항목이 둘 이상이면 JSON 예시. 웹 `elicitationHint` 와 같은 글.
 * 항목 이름은 외부 MCP 서버가 정한 글이라 보이는 꼴 한 줄로 찍는다.
 */
export function elicitHint(args?: unknown): string {
    const a = asArgs(args);
    const schema = (a?.requestedSchema ?? {}) as ElicitSchemaLike;
    const keys = Object.keys(schema.properties ?? {});
    const required = new Set(schema.required ?? []);
    const fields = keys.map((k) => (required.has(k) ? `${k}*` : k)).join(', ') || '-';
    const head = TEXT.elicitHint(typeof a?.server === 'string' ? a.server : '', fields);
    if (keys.length <= 1) return visibleLine(head);
    const example = Object.fromEntries(keys.map((k) => [k, schema.properties?.[k]?.type === 'string' || !schema.properties?.[k]?.type ? '…' : 0]));
    return visibleLine(`${head} · ${TEXT.elicitJsonHint(JSON.stringify(example))}`);
}
