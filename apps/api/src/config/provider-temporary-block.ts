/**
 * @module config/provider-temporary-block
 * @description provider 가 호출 제한을 넘긴 키를 잠시 막는 403 응답의 판정 (결정적 파싱 — LLM 판단 없음).
 *
 * 429 대신 `403 {error, message, violation_code, retry_after_sec}` 로 답하는 provider 가 있다(2026-11-03 본문 실측).
 * 기다리면 풀리므로 재시도 대상이지만, 키가 무효·폐기라는 403 은 같은 모양이어도 기다려서 풀리지 않는다.
 *
 * LiteLLM 게이트웨이 경유는 상류 error 가 객체일 때만 그 추가 필드를 `error.provider_specific_fields` 로 옮긴다 —
 * 상류가 직접 준 필드가 없으면 거기서 `retry_after_sec`·`violation_code` 를 읽는다(같은 값 검사·키 거절 우선).
 * HASA 처럼 상류 error 가 글자인 응답은 게이트웨이가 시간까지 버려 여기서도 일시 차단이 아니다(재시도 없음).
 */
import { isProviderKeyRejection } from './provider-key-rejection';

export interface TemporaryBlock {
    /** provider 가 적은 위반 코드 — 로그용(없으면 'unknown') */
    code: string;
    /** 다시 불러도 되는 때까지(ms) */
    retryAfterMs: number;
}

/** 로그에 남기는 위반 코드 문자 제한 — provider 문자열을 그대로 로그·헤더에 싣지 않는다 */
const CODE_MAX_CHARS = 64;

/**
 * 403 본문이 "잠시 뒤 풀리는 차단" 이면 그 내용, 아니면 null(키 거절·기다릴 시간을 모르는 403·403 아님).
 * 키 거절 판정은 본문 전체로 먼저 한다 — 게이트웨이가 옮긴 `violation_code` 가 키 무효여도 null 이다(재시도 0).
 */
export function parseTemporaryBlock(status: number | undefined, body: string): TemporaryBlock | null {
    if (status !== 403 || isProviderKeyRejection(status, body)) return null;
    let json: unknown;
    try { json = JSON.parse(body); } catch { return null; }
    const fields = blockFields(json);
    if (!fields) return null;
    const { retry_after_sec: secs, violation_code: code } = fields;
    if (typeof secs !== 'number' || !Number.isFinite(secs) || secs < 0) return null;
    const clean = typeof code === 'string' ? code.replace(/[^\w.-]/g, '').slice(0, CODE_MAX_CHARS) : '';
    return { code: clean || 'unknown', retryAfterMs: Math.ceil(secs * 1000) };
}

/** 대기 판정에 쓰는 필드 묶음 — 상류가 직접 준 본문이 먼저, 그 본문에 대기 시간이 없으면 게이트웨이가 옮겨 실은 필드 */
function blockFields(json: unknown): Record<string, unknown> | undefined {
    const o = asRecord(json);
    if (!o) return undefined;
    if (o.retry_after_sec !== undefined) return o;
    return asRecord(gatewayError(o)?.provider_specific_fields) ?? o;
}

/** 로그에 남길 403 필드 — 본문 전체는 남기지 않는다(무엇이 들었는지 provider 마다 다르다) */
const FORBIDDEN_LOG_FIELDS = ['violation_code', 'phase', 'strike_count', 'retry_after_sec', 'block_duration_label'] as const;
/** 게이트웨이가 옮겨 실은 필드에서는 상류 오류 코드도 남긴다 — LiteLLM 은 상류 error.code 가 HTTP 상태 숫자가 아닐 때만 옮긴다 */
const RELAYED_LOG_FIELDS = ['code', ...FORBIDDEN_LOG_FIELDS] as const;

const asRecord = (v: unknown): Record<string, unknown> | undefined =>
    v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : undefined;

const pickFields = (o: Record<string, unknown>, fields: readonly string[]): string[] => fields
    .filter((f) => typeof o[f] === 'string' || typeof o[f] === 'number')
    .map((f) => `${f}=${String(o[f]).slice(0, CODE_MAX_CHARS)}`);

/**
 * LiteLLM 게이트웨이가 만든 오류 본문의 error 객체 — `{error:{message:"litellm.…", provider_specific_fields?}}`.
 * 상류 본문의 error 가 객체일 때만 그 안의 추가 필드를 provider_specific_fields 로 옮기고, HASA 처럼 error 가 글자이면
 * message·violation_code 등을 모두 버린다(2026-12-13 LiteLLM 1.113.3·openai-python 3.68.0 격리 재현).
 * 옮긴 필드는 로그 사유(describeForbidden)와 일시 차단 대기 판정(parseTemporaryBlock) 둘 다에 쓴다.
 */
function gatewayError(o: Record<string, unknown>): Record<string, unknown> | undefined {
    const e = asRecord(o.error);
    return e && typeof e.message === 'string' && e.message.startsWith('litellm.') ? e : undefined;
}

/** 403 본문의 사유 요약(로그용). 본문에 있는 필드만 옮기고, 없으면 없다고 적는다(사유를 짐작해 채우지 않는다) */
export function describeForbidden(body: string): string {
    let json: unknown;
    try { json = JSON.parse(body); } catch { return '본문이 JSON 이 아님'; }
    const o = asRecord(json) ?? {};
    const own = pickFields(o, FORBIDDEN_LOG_FIELDS);
    if (own.length > 0) return own.join(' ');
    const gateway = gatewayError(o);
    if (!gateway) return '알려진 사유 필드 없음';
    const relayed = pickFields(asRecord(gateway.provider_specific_fields) ?? {}, RELAYED_LOG_FIELDS);
    return relayed.length > 0 ? `게이트웨이 전달 ${relayed.join(' ')}` : '게이트웨이 응답에 상류 사유 필드 없음';
}
