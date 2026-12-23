/**
 * SQL LIKE/ILIKE 에 사용자가 쓴 검색어를 넣을 때의 이스케이프 — `%`·`_`·`\` 를 글자 그대로 찾게 한다.
 * 이스케이프하지 않으면 `%` 한 글자가 모든 행에 맞고, `%a%a%a…` 꼴은 긴 본문에서 역추적이 불어난다.
 *
 * 쓰는 쪽은 `LIKE $n ${LIKE_ESCAPE}` 로 이스케이프 문자를 함께 적는다.
 *
 * @module utils/sql-like
 */

/** 패턴의 이스케이프 문자를 명시하는 절 — escapeLike 와 짝이다 */
export const LIKE_ESCAPE = "ESCAPE '\\'";

/** PURE: 검색어의 LIKE 메타문자를 이스케이프한다 */
export function escapeLike(value: string): string {
    return value.replace(/[\\%_]/g, (c) => `\\${c}`);
}

/** PURE: 검색어를 포함하는 행을 찾는 패턴(`%검색어%`) */
export function containsPattern(value: string): string {
    return `%${escapeLike(value)}%`;
}
