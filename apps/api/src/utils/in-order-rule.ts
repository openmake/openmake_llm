/**
 * 두 말이 한 줄에 차례로 있는지 보는 규칙("왜.*안").
 *
 * 그대로 돌리면 앞의 말이 나올 때마다 줄 끝까지 다시 훑어, 같은 말이 이어진 긴 글에서 글 길이의 제곱으로 느려진다. 뒤의 말은 앞의 말이
 * **처음 끝난 자리** 뒤에만 있으면 되므로 줄마다 거기서 한 번만 훑게 바꾼다. 있는지만 보는 데(`test`) 쓴다 — 맞은 자리와 글은 원래
 * 규칙과 다르다.
 *
 * @module utils/in-order-rule
 */

/** 줄의 처음 — `m` 을 붙이면 같은 규칙의 다른 갈래에 있는 `^`·`$` 의 뜻까지 바뀐다 */
const LINE_START = '(?<![^\\n\\r\\u2028\\u2029])';

/**
 * `first.*then` 과 결과가 같은 정규식의 글. 갈래가 있는 말은 묶어서((?:…)) 넘긴다.
 * 되풀이를 `*?` 로 두는 것은 아주 긴 줄에서 정규식의 스택이 넘치지 않게 하려는 것이다(`*` 와 결과는 같다).
 * `first` 를 자리마다 뒤돌아보므로 길이가 정해지지 않은 되풀이로 끝나면 안 된다(`\s+` 대신 `\s`).
 */
export function inOrder(first: string, then: string): string {
    return `${LINE_START}(?:(?<!${first}).)*?(?<=${first}).*${then}`;
}

/** 맨 바깥의 `|` 로 나눈다 */
function topLevelAlternatives(source: string): string[] {
    const out: string[] = [];
    let depth = 0;
    let inClass = false;
    let from = 0;
    for (let i = 0; i < source.length; i++) {
        const ch = source[i];
        if (ch === '\\') i++;
        else if (inClass) inClass = ch !== ']';
        else if (ch === '[') inClass = true;
        else if (ch === '(') depth++;
        else if (ch === ')') depth--;
        else if (ch === '|' && depth === 0) {
            out.push(source.slice(from, i));
            from = i + 1;
        }
    }
    return [...out, source.slice(from)];
}

/** 바꿔도 되는 말 — 낱말과 그 묶음, 그리고 여닫는 괄호 글자로 끝나는 것(스택 추적의 `at f (`·`:1:2)`). 그 밖의 규칙은 적힌 대로 둔다 */
const PLAIN_WORDS_RE = /^(?:[\p{L}\p{N} ']|\\b)+$|^\((?:[\p{L}\p{N} '|]|\\b)+\)(?:\\b)?$|^\\b\([\p{L}\p{N} '|]+\)\\b$|^(?:[\p{L}\p{N}:]|\\[swd]\+)+\\[()]$/u;

function startAtFirstWord(alternative: string): string {
    const at = alternative.indexOf('.*');
    const first = alternative.slice(0, at);
    const then = alternative.slice(at + 2);
    return at > 0 && PLAIN_WORDS_RE.test(first) && PLAIN_WORDS_RE.test(then) ? inOrder(first, then) : alternative;
}

/** 규칙 파일(config/data 의 *-patterns.json)의 규칙 하나를 정규식으로 — 파일에는 읽기 쉬운 채로 적는다 */
export function compileClassifierRule(source: string, flags: string): RegExp {
    return new RegExp(topLevelAlternatives(source).map(startAtFirstWord).join('|'), flags);
}
