/**
 * 토큰 무효화 판정(보안 점검 A2) — users.tokens_valid_after(마이그레이션 194) 이전에 발급된 토큰인지.
 *
 * 열이 NULL(기본값)이면 검사하지 않는다 — 기존 토큰 영향 없음. 열이 있는데 iat 가 없거나 값이 시각으로 읽히지 않으면
 * 기준을 알 수 없으므로 거부(fail-closed).
 * 비교는 초 단위다 — iat 는 초로 내림이라, ms 로 비교하면 무효화와 같은 초에 새로 발급한 토큰(비밀번호 변경 뒤 이 기기
 * 재발급, 직후 재로그인)까지 거부한다. 같은 초에 무효화 직전 발급된 토큰이 통과하는 최대 1초 창은 iat 정밀도의 trade-off.
 * 남이 심은 자격증명을 폐기하는 경로는 이 창도 닫는다 — 무효화 시각을 다음 초 경계로 올린다(data/user-email-verification.ts).
 * 발급하는 쪽은 계정을 읽기 전에 tokenIssueTime 을 잡아 iat 로 쓴다 — 읽은 뒤 무효화되면 새 토큰도 그 전 발급으로 거부된다.
 * 호출부: auth/middleware.ts(optionalAuth·requireAuth), controllers/auth.controller.ts(refresh).
 * 갱신: data/user-manager.ts changePassword·updateUser(password, 같은 UPDATE), data/user-manager-token-invalidation.ts
 *       invalidateTokensBefore·updateUsersInvalidatingTokens(부팅 승격).
 *
 * @module auth/token-invalidation
 */

/** 새 토큰의 iat(epoch seconds) — 계정을 읽기 **전에** 부른다. 발급 직전에 잡으면 그 사이의 무효화를 비켜 간다(보안 점검 G-3) */
export function tokenIssueTime(): number {
    return Math.floor(Date.now() / 1000);
}

/** 두 번 읽은 무효화 시각이 같은가 — 그 사이 비밀번호 변경·폐기가 없었는지 본다 */
export function isSameInvalidation(a: string | Date | null | undefined, b: string | Date | null | undefined): boolean {
    const ms = (v: string | Date | null | undefined): number | null => (v == null ? null : new Date(v).getTime());
    return Object.is(ms(a), ms(b));
}

/**
 * @param iatSec JWT iat(epoch seconds)
 * @param tokensValidAfter users.tokens_valid_after — ISO 문자열 또는 Date(pg TIMESTAMPTZ)
 * @returns true 면 거부(무효화 시각이 속한 초보다 이전 발급)
 */
export function isIssuedBeforeInvalidation(iatSec: number | undefined, tokensValidAfter: string | Date | null | undefined): boolean {
    if (tokensValidAfter == null) return false;
    if (iatSec === undefined) return true;
    const validAfterMs = tokensValidAfter instanceof Date ? tokensValidAfter.getTime() : Date.parse(tokensValidAfter);
    if (Number.isNaN(validAfterMs)) return true;
    return iatSec < Math.floor(validAfterMs / 1000);
}
