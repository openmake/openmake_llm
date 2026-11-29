/**
 * provider 오류 원문 → 화면용 사유 한 줄.
 *
 * @module providers/provider-error-summary
 */
import {
    GATEWAY_ERROR_NOISE_PATTERNS,
    PROVIDER_ERROR_REASON_MAX_CHARS,
    PROVIDER_ERROR_WORD_BACKTRACK_CHARS,
} from '../config/provider-error-display';
import { redactSecrets } from '../utils/redact';

/** 게이트웨이 표시를 걷고 자격증명을 가린 뒤 상한까지 싣는다. 잘리면 낱말 경계에서 끊고 `…` 로 알린다 */
export function summarizeProviderError(message: string): string {
    // 자르기 전에 가린다 — 먼저 자르면 잘린 자격증명이 패턴에 안 걸린다
    const redacted = redactSecrets(message);
    const stripped = GATEWAY_ERROR_NOISE_PATTERNS.reduce((text, pattern) => text.replace(pattern, ''), redacted);
    const reason = (stripped.trim() ? stripped : redacted).replace(/\s+/g, ' ').trim();

    const chars = Array.from(reason);
    if (chars.length <= PROVIDER_ERROR_REASON_MAX_CHARS) return reason;
    const head = chars.slice(0, PROVIDER_ERROR_REASON_MAX_CHARS).join('');
    const space = head.lastIndexOf(' ');
    const cut = space >= head.length - PROVIDER_ERROR_WORD_BACKTRACK_CHARS ? head.slice(0, space) : head;
    return `${cut}…`;
}
