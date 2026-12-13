/**
 * 외부 provider 도구 판정 — 채팅·Agent Task 가 같은 함수로 "이 모델이 이 전송 방식의 도구 요청을 받는가" 를 판정한다(하네스 P1).
 *
 * 판정은 실제로 보낸 요청(Attempt)과 공급자가 돌려준 근거만 쓴다. 모델 이름·공급자 이름으로 추론하지 않는다.
 * - unsupported: 외부 요청 + 도구 1개 이상 + 자동 선택(auto/implicit-auto) + HTTP 400 + 공급자 오류 필드가 알려진 "자동 도구 선택 미지원" 문구와 일치
 * - supported: 보낸 도구 중 하나를 필수 인자까지 갖춰 실제로 불렀다
 * - unknown: 그 밖 전부(일반 400·인증·한도·5xx·시간 초과·취소·본문만 온 200·깨진 인자). 미지원으로 저장하지 않는다
 *
 * 전환 실행·응답 기록은 각 경로의 기존 처리기가 맡는다 — 이 모듈은 판정과 내부 분류 표식만 준다.
 *
 * @module llm/external-tool-policy
 */
import { createHmac, randomBytes } from 'node:crypto';
import { modelFailure } from './execution-policy';

/** 공통 호출 규약 이름 — 외부 채팅 어댑터와 LLMClient 가 같은 `/chat/completions` 를 쓴다(판정 범위의 경로 버전) */
export const CHAT_COMPLETIONS_PATH = 'chat.completions';

const keySalt = randomBytes(32);

/** 키 지문 — 버전이 있으면 버전, 없으면 프로세스 전용 HMAC(원문·HMAC 은 기록하지 않는다). 둘 다 없으면 null(식별 불가). */
export function keyRefOf(src: { keyVersion?: string | number | null; key?: string | null }): string | null {
    if (src.keyVersion !== undefined && src.keyVersion !== null && String(src.keyVersion) !== '') return `v:${String(src.keyVersion)}`;
    if (src.key) return `h:${createHmac('sha256', keySalt).update(src.key).digest('hex')}`;
    return null;
}

export type ToolEvidence = 'supported' | 'unsupported' | 'unknown';
export type ToolRequirement = 'none' | 'optional' | 'required';
/** 실제 전송된 도구 선택 방식 — implicit-auto 는 도구를 보내고 tool_choice 를 생략한 요청(호환 API 기본값이 auto) */
export type ToolChoiceMode = 'auto' | 'implicit-auto' | 'none' | 'required' | 'named';
export type ToolRoute = 'normal' | 'text-only' | 'local' | 'blocked';

export interface ToolAttempt {
    external: boolean;
    toolCount: number;
    choice: ToolChoiceMode;
    requirement: ToolRequirement;
}

/** PURE: 요청에 실린 tools 개수와 tool_choice 값 → 실제 전송 방식. 도구가 없으면 tool_choice 가 있어도 none(어댑터가 함께 생략한다). */
export function wireToolChoice(toolCount: number, toolChoice: unknown): ToolChoiceMode {
    if (toolCount <= 0) return 'none';
    if (toolChoice === undefined || toolChoice === null) return 'implicit-auto';
    if (toolChoice === 'auto' || toolChoice === 'none' || toolChoice === 'required') return toolChoice;
    return 'named';
}

/**
 * 공급자가 "자동 도구 선택을 켜지 않았다" 고 밝힌 오류 문구(재현 fixture 가 있는 것만).
 * vLLM 계열 서버가 `--enable-auto-tool-choice` 없이 auto 요청을 받으면 400 으로 돌려준다(2026-12-13 실측).
 * 새 문구는 재현 fixture 를 함께 추가할 때만 넣는다.
 */
const AUTO_TOOL_CHOICE_UNSUPPORTED_SIGNATURES: readonly string[] = [
    '"auto" tool choice requires --enable-auto-tool-choice and --tool-call-parser',
];

/** 공백과 인용부호만 정규화한다 — 대소문자·문구는 그대로 비교한다. */
function normalizeSignature(s: string): string {
    return s.replace(/["'`‘’“”]/g, '').replace(/\s+/g, ' ').trim();
}
const SIGNATURES = AUTO_TOOL_CHOICE_UNSUPPORTED_SIGNATURES.map(normalizeSignature);

/**
 * 공급자 오류 필드의 메시지들 — SDK 오류의 `.error`(공급자 본문의 error 객체 또는 문자열)를 원인 사슬(cause)을 따라 모은다.
 * `err.message` 는 보지 않는다(앱이 덧붙인 문구·프롬프트 조각이 섞일 수 있다).
 */
export function providerErrorMessages(err: unknown): string[] {
    const out: string[] = [];
    let cur: unknown = err;
    for (let depth = 0; depth < 4 && cur && typeof cur === 'object'; depth++) {
        const field = (cur as { error?: unknown }).error;
        if (typeof field === 'string') out.push(field);
        else if (field && typeof field === 'object' && typeof (field as { message?: unknown }).message === 'string') {
            out.push((field as { message: string }).message);
        }
        cur = (cur as { cause?: unknown }).cause;
    }
    return out;
}

/** PURE: 오류가 "이 전송 방식의 도구 요청 미지원" 의 명시적 증거인가. 아니면 unknown — 실패에서 supported 는 나오지 않는다. */
export function classifyToolFailure(err: unknown, sent: ToolAttempt): ToolEvidence {
    if (!sent.external || sent.toolCount < 1) return 'unknown';
    if (sent.choice !== 'auto' && sent.choice !== 'implicit-auto') return 'unknown';
    if (modelFailure(err).status !== 400) return 'unknown';
    const matched = providerErrorMessages(err).some((m) => {
        const n = normalizeSignature(m);
        return SIGNATURES.some((sig) => n.includes(sig));
    });
    return matched ? 'unsupported' : 'unknown';
}

interface ToolSpec { function: { name: string; parameters?: unknown } }
interface ObservedCall { name: string; args: unknown }

function requiredKeys(spec: ToolSpec | undefined): string[] {
    const req = (spec?.function.parameters as { required?: unknown } | undefined)?.required;
    return Array.isArray(req) ? req.filter((k): k is string => typeof k === 'string') : [];
}

/**
 * PURE: 정상 응답이 지원의 증거인가 — 보낸 도구 중 하나를 객체 인자(필수 키 포함)로 불렀을 때만 supported.
 * 본문만 온 200·모르는 도구 이름·깨진 인자(어댑터가 파싱 실패를 `{}` 로 강등한 경우 포함)는 unknown.
 */
export function classifyToolSuccess(calls: readonly ObservedCall[] | undefined, sent: ToolAttempt, tools: readonly ToolSpec[]): ToolEvidence {
    if (!sent.external || sent.toolCount < 1 || !calls?.length) return 'unknown';
    const byName = new Map(tools.map((t) => [t.function.name, t]));
    const valid = calls.some((c) => {
        const spec = byName.get(c.name);
        if (!spec || !c.args || typeof c.args !== 'object' || Array.isArray(c.args)) return false;
        return requiredKeys(spec).every((k) => Object.prototype.hasOwnProperty.call(c.args, k));
    });
    return valid ? 'supported' : 'unknown';
}

/**
 * PURE: 판정 → 이번 요청의 경로. 미지원이 확인되지 않았으면 언제나 normal(기존 요청 그대로).
 * 선택적 도구는 도구 없이(text-only), 필수 도구는 허용된 내부 모델(local) 또는 명시적 중단(blocked).
 */
export function decideToolRoute(req: ToolRequirement, evidence: ToolEvidence, allowLocal: boolean): ToolRoute {
    if (evidence !== 'unsupported' || req === 'none') return 'normal';
    if (req === 'optional') return 'text-only';
    return allowLocal ? 'local' : 'blocked';
}

/** 빈 응답 판정에 쓰는 응답 요약 — 경로마다 필드 이름이 달라 호출자가 맞춰 넘긴다. */
export interface StopShape {
    /** 상류가 준 종료 사유. 모르면 null/undefined — 그때는 확정하지 않는다 */
    finishReason?: string | null;
    content?: string | null;
    toolCallCount?: number;
    thinking?: string | null;
    /** 어댑터가 버린 도구 조각(파싱 실패한 텍스트 도구 호출·깨진 인자)이 있었다 */
    droppedToolFragment?: boolean;
    aborted?: boolean;
}

/**
 * PURE: 정상 종료(stop)인데 본문·도구 호출·추론이 모두 없는 응답인가. 길이 제한·거절·추론만·조각 유실·중단·
 * 종료 사유 미상은 false — 그 경우는 기존 처리(재질문·안내문)로 둔다.
 */
export function isConfirmedEmptyStop(r: StopShape): boolean {
    if (r.aborted || r.droppedToolFragment) return false;
    if (r.finishReason !== 'stop') return false;
    if ((r.toolCallCount ?? 0) > 0) return false;
    if ((r.content ?? '').trim()) return false;
    return !(r.thinking ?? '').trim();
}

/* ── 내부 분류 표식 ──────────────────────────────────────────────
 * 채팅 폴백(external-fallback)·Agent 강등(role-client)이 "도구 판정 때문에 내부로 보낼 오류" 를 일반 400 과 구분하는 표식.
 * 원래 오류 객체를 그대로 두고(메시지·status·code 유지) 열거되지 않는 속성만 붙인다.
 */
/** forced_tool_missing: 첫 턴 강제 도구 대신 본문·다른 도구로 끝난 턴(빈 턴은 empty_tool_turn 규칙) — enforce 에서만 전환·중단 */
export type ToolRouteReason = 'tool_unsupported' | 'empty_tool_turn' | 'forced_tool_missing';
const ROUTE_TAG = Symbol.for('openmake.externalToolRoute');
interface RouteTag { route: 'local' | 'blocked'; reason: ToolRouteReason }

export function tagToolRoute<T>(err: T, route: 'local' | 'blocked', reason: ToolRouteReason): T {
    if (err && typeof err === 'object') {
        Object.defineProperty(err, ROUTE_TAG, { value: { route, reason } satisfies RouteTag, enumerable: false, configurable: true });
    }
    return err;
}

export function toolRouteOf(err: unknown): RouteTag | null {
    if (!err || typeof err !== 'object') return null;
    const tag = (err as Record<symbol, unknown>)[ROUTE_TAG];
    return tag && typeof tag === 'object' ? tag as RouteTag : null;
}

/**
 * 요청을 보내기 전에 내린 결정(필수 도구 + 미지원 확인) 또는 빈 stop 을 오류로 올릴 때 쓴다 — 코드는 provider 오류 표와 같은
 * NOT_SUPPORTED(사용자 안내 문구가 있다). 만들 때 경로 표식을 함께 붙인다 — 모델 사용 불가 기록에서 빠진다.
 */
export class ExternalToolRouteError extends Error {
    readonly code = 'NOT_SUPPORTED';
    /** preSend: 외부로 아무것도 보내기 전에 정했다(확인된 미지원) — 외부 호출 사용량 기록 대상이 아니다 */
    constructor(public readonly reason: ToolRouteReason, message: string, route: 'local' | 'blocked', public readonly preSend = false) {
        super(message);
        this.name = 'ExternalToolRouteError';
        tagToolRoute(this, route, reason);
    }
}
