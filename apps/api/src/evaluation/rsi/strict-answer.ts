/**
 * 정답 문자열 판정 — 값이 값으로서 들어 있는지 본다. PURE.
 *
 * 글자가 들어 있는지만 보면 두 가지가 새어 나간다.
 *  · `RESULT=9` 를 찾는데 `RESULT=90` 이라고 답한 것 — 값의 앞뒤에 숫자가 이어지면 다른 값이다
 *  · `RESULT=9 또는 RESULT=11` 처럼 여러 답을 늘어놓은 것 — 하나가 맞았을 뿐 답한 것이 아니다
 *
 * 쌍 평가에서만 쓴다. 야간 평가와 프롬프트 비교의 채점기(agent-task-dataset)는 그대로 둔다 — 그쪽 점수의 추이가 끊기지 않게.
 *
 * @module evaluation/rsi/strict-answer
 */
import type { GoldenCase } from '../types';

export interface ExpectedAnswer {
    /** 모두 있어야 한다 */
    includes?: readonly string[];
    /** 하나는 있어야 한다 — 같은 값을 적는 여러 방법(이틀·2일) */
    includesAny?: readonly string[];
}

/** `RESULT=값` 처럼 정해 준 형식 */
const KEYED = /^([A-Z][A-Z_]*)=(.+)$/;
/** 형식 설명을 옮겨 적은 자리(`RESULT=<합계>`, `RESULT={x}`) — 답으로 세지 않는다 */
const PLACEHOLDER = /^[<{$%]/;
const TRAILING_MARKS = /[.,;:!?)\]}>"'`*]+$/;

/** 견줄 때의 모양 — 응답 채점기와 같은 정규화(둥근 작은따옴표, 대소문자) */
const norm = (s: string): string => s.replace(/[‘’]/g, "'").toLowerCase();

/** PURE: 값 뒤에 붙어도 값이 달라지지 않는 것 — 아무것도 없거나 한글 조사·단위·괄호 */
const isSameValue = (token: string, value: string): boolean => token.startsWith(value) && /^(?:$|[\p{Script=Hangul}(])/u.test(token.slice(value.length));

/** PURE: 정답이 값으로서 들어 있는가. 숫자로 시작하거나 끝나는 값은 앞뒤에 숫자가 이어지지 않아야 한다 */
export function containsValue(text: string, expected: string): boolean {
    const [haystack, needle] = [norm(text), norm(expected)];
    if (!needle) return false;
    for (let at = haystack.indexOf(needle); at >= 0; at = haystack.indexOf(needle, at + 1)) {
        const [before, after] = [haystack.slice(0, at), haystack.slice(at + needle.length)];
        if (/^\d/.test(needle) && /\d[.,]?$/.test(before)) continue;
        if (/\d$/.test(needle) && /^[.,]?\d/.test(after)) continue;
        return true;
    }
    return false;
}

/** PURE: 정해 준 형식으로 적은 답이 있고, 모두 그 값인가 */
function saysOnly(text: string, key: string, value: string): boolean {
    const wanted = norm(value);
    const said = [...norm(text).matchAll(new RegExp(`${key}[ \\t]*=[ \\t]*([^\\s\`*"']+)`, 'gi'))].map((m) => m[1]).filter((t) => !PLACEHOLDER.test(t));
    return said.length > 0 && said.every((t) => isSameValue(t, wanted) || t.replace(TRAILING_MARKS, '') === wanted);
}

export function judgeStrictAnswer(expected: ExpectedAnswer, answer: string | null | undefined): boolean {
    const text = answer ?? '';
    const holds = (s: string): boolean => {
        const keyed = KEYED.exec(s);
        return keyed ? saysOnly(text, keyed[1], keyed[2]) : containsValue(text, s);
    };
    const { includes = [], includesAny = [] } = expected;
    return includes.length + includesAny.length > 0 && includes.every(holds) && (!includesAny.length || includesAny.some(holds));
}

/** PURE: 응답 케이스의 정답 문자열이 값으로서 들어 있는가 — 정답 문자열이 없는 케이스는 볼 것이 없다 */
export function hasExpectedValues(c: Pick<GoldenCase, 'mustContain' | 'mustContainAny'>, answer: string): boolean {
    if (!c.mustContain?.length && !c.mustContainAny?.length) return true;
    return judgeStrictAnswer({ includes: c.mustContain, includesAny: c.mustContainAny }, answer);
}
