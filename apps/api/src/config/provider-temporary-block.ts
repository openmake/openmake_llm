/**
 * @module config/provider-temporary-block
 * @description provider 가 호출 제한을 넘긴 키를 잠시 막는 403 응답의 판정 (결정적 파싱 — LLM 판단 없음).
 *
 * 429 대신 `403 {error, message, violation_code, retry_after_sec}` 로 답하는 provider 가 있다(2026-11-03 본문 실측).
 * 기다리면 풀리므로 재시도 대상이지만, 키가 무효·폐기라는 403 은 같은 모양이어도 기다려서 풀리지 않는다.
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

/** 403 본문이 "잠시 뒤 풀리는 차단" 이면 그 내용, 아니면 null(키 거절·기다릴 시간을 모르는 403·403 아님) */
export function parseTemporaryBlock(status: number | undefined, body: string): TemporaryBlock | null {
    if (status !== 403 || isProviderKeyRejection(status, body)) return null;
    let json: unknown;
    try { json = JSON.parse(body); } catch { return null; }
    if (!json || typeof json !== 'object') return null;
    const { retry_after_sec: secs, violation_code: code } = json as { retry_after_sec?: unknown; violation_code?: unknown };
    if (typeof secs !== 'number' || !Number.isFinite(secs) || secs < 0) return null;
    const clean = typeof code === 'string' ? code.replace(/[^\w.-]/g, '').slice(0, CODE_MAX_CHARS) : '';
    return { code: clean || 'unknown', retryAfterMs: Math.ceil(secs * 1000) };
}

/** 로그에 남길 403 필드 — 본문 전체는 남기지 않는다(무엇이 들었는지 provider 마다 다르다) */
const FORBIDDEN_LOG_FIELDS = ['violation_code', 'phase', 'strike_count', 'retry_after_sec', 'block_duration_label'] as const;

/** 403 본문의 사유 요약(로그용). 아는 필드가 없으면 그렇게 적는다 */
export function describeForbidden(body: string): string {
    let json: unknown;
    try { json = JSON.parse(body); } catch { return '본문이 JSON 이 아님'; }
    const o = (json && typeof json === 'object' ? json : {}) as Record<string, unknown>;
    const parts = FORBIDDEN_LOG_FIELDS
        .filter((f) => typeof o[f] === 'string' || typeof o[f] === 'number')
        .map((f) => `${f}=${String(o[f]).slice(0, CODE_MAX_CHARS)}`);
    return parts.length > 0 ? parts.join(' ') : '알려진 사유 필드 없음';
}
