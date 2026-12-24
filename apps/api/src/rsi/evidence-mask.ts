/**
 * RSI 증거의 마스킹 — 저장하기 전에 개인정보·비밀 값·주소를 지운다. PURE.
 *
 * 규칙은 새로 만들지 않고 이미 쓰는 것을 겹친다: 공유용 정화(utils/redact — 자격증명·경로·이메일), 절차 스킬의 비밀 스캔(값 패턴과
 * 비밀 입력란 이름), 반출 민감도 판정(config/data-sensitivity — 주민번호·카드번호·개인키·대외비 표시). 여기서 더하는 것은 URL 의
 * 사용자 정보·질의와 휴대전화 번호뿐이다.
 *
 * @module rsi/evidence-mask
 */
import { classifySensitivity } from '../config/data-sensitivity';
import { PROCEDURAL_SECRET_FIELD_RE, PROCEDURAL_SECRET_VALUE_RES } from '../config/procedural-skill';
import { RSI_EVIDENCE } from '../config/rsi';
import { redactText } from '../utils/redact';

const REDACTED = '<redacted>';
const SECRET_VALUE_RES = PROCEDURAL_SECRET_VALUE_RES.map((re) => new RegExp(re.source, 'gi'));
const URL_USERINFO_RE = /\b(https?:\/\/)[^\s/@]+@/gi;
const URL_QUERY_RE = /\b(https?:\/\/[^\s?#"'<>]+)[?#][^\s"'<>]*/gi;
const PHONE_RE = /(?<!\d)01[016789][- .]?\d{3,4}[- .]?\d{4}(?!\d)/g;

/** 글 하나를 마스킹하고 길이를 자른다. 민감한 값이 남아 있으면 통째로 지운다. */
export function maskEvidenceText(input: string, maxChars: number = RSI_EVIDENCE.TEXT_MAX_CHARS): string {
    // 널 문자와 짝 없는 서로게이트는 JSONB 가 거부한다 — 한 이벤트 때문에 묶음 전체가 실패하지 않게 먼저 없앤다
    let out = Buffer.from(input.slice(0, RSI_EVIDENCE.TEXT_SCAN_CHARS), 'utf8').toString('utf8').replaceAll('\u0000', '');
    // 주소를 먼저 지운다 — `user:pass@host` 의 뒤쪽이 이메일로 잡히면 앞쪽(사용자 이름)이 남는다
    out = out.replace(URL_USERINFO_RE, '$1').replace(URL_QUERY_RE, `$1?${REDACTED}`);
    out = redactText(out);
    for (const re of SECRET_VALUE_RES) out = out.replace(re, REDACTED);
    out = out.replace(PHONE_RE, '<phone>');
    if (classifySensitivity([out]).level !== 'normal') return '<redacted:sensitive>';
    return Array.from(out).slice(0, maxChars).join('');
}

function maskValue(value: unknown, depth: number): unknown {
    if (typeof value === 'string') return maskEvidenceText(value);
    if (typeof value === 'boolean' || value === null) return value;
    if (typeof value === 'number') return Number.isFinite(value) ? value : null;
    if (typeof value !== 'object' || depth >= RSI_EVIDENCE.MAX_DEPTH) return undefined;
    if (Array.isArray(value)) return value.slice(0, RSI_EVIDENCE.MAX_ENTRIES).map((v) => maskValue(v, depth + 1) ?? null);
    return maskObject(value as Record<string, unknown>, depth + 1);
}

function maskObject(value: Record<string, unknown>, depth: number): Record<string, unknown> {
    const entries = Object.entries(value).slice(0, RSI_EVIDENCE.MAX_ENTRIES).map(([key, v]) => {
        // 비밀 입력란 이름이면 값을 보지 않고 지운다. 숫자·참거짓은 횟수(token_count 등)라 남긴다
        const secret = PROCEDURAL_SECRET_FIELD_RE.test(key) && v !== null && typeof v !== 'number' && typeof v !== 'boolean';
        return [maskEvidenceText(key), secret ? REDACTED : maskValue(v, depth)] as const;
    });
    return Object.fromEntries(entries.filter(([, v]) => v !== undefined));
}

/** payload 전체를 마스킹한다. 크기 상한을 넘으면 세는 데 쓰는 값(OVERSIZED_KEPT_KEYS)과 넘쳤다는 표시만 남긴다. */
export function maskEvidencePayload(payload: Record<string, unknown> | undefined): Record<string, unknown> {
    const masked = maskObject(payload ?? {}, 0);
    const bytes = Buffer.byteLength(JSON.stringify(masked), 'utf8');
    if (bytes <= RSI_EVIDENCE.PAYLOAD_MAX_BYTES) return masked;
    return { ...Object.fromEntries(Object.entries(masked).filter(([key]) => RSI_EVIDENCE.OVERSIZED_KEPT_KEYS.includes(key))), oversized: true, bytes };
}
