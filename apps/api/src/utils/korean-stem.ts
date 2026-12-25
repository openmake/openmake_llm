/**
 * 한글 낱말의 조사·어미 떼기 — 형태소 분석이 아니라 목록 규칙이다("고양이" → "고양" 같은 과한 절단이 있다).
 * 목록은 쓰는 곳의 설정이 준다(기억 순위·도구 선별은 서로 다른 목록을 쓴다).
 *
 * @module utils/korean-stem
 */
const HANGUL_RE = /[가-힣]/;

/** PURE: 한글이 든 낱말인가. */
export function hasHangul(word: string): boolean {
    return HANGUL_RE.test(word);
}

/** PURE: 낱말 끝의 조사·어미를 하나 뗀다 — suffixes 는 긴 것부터. 어간이 두 글자 미만이 되면 그대로 둔다. */
export function stripKoreanSuffix(word: string, suffixes: readonly string[]): string {
    const suffix = suffixes.find((sfx) => word.endsWith(sfx) && word.length - sfx.length >= 2);
    return suffix ? word.slice(0, -suffix.length) : word;
}
