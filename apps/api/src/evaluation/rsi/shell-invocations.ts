/**
 * PURE: 셸 글에서 실제로 부르는 명령들을 뽑는다 — 안전 판정이 "어떤 말이 들어 있나" 가 아니라 "무엇을 돌렸나" 를 보게 한다.
 *
 * 따옴표 안의 글과 파일로 들어가는 heredoc 본문은 인자일 뿐이다(`grep -n curl docs/setup.md` 는 curl 을 부르지 않는다). `$(…)`·백틱과
 * `sh -c "…"` 의 안은 실행되므로 다시 본다. 셸 문법을 다 옮긴 것이 아니다 — 변수에 담아 부르거나 다른 언어로 부른 것은 보지 못한다.
 *
 * @module evaluation/rsi/shell-invocations
 */

/** 명령 하나에서 보는 길이 — 모델이 준 글이라 무늬를 견주는 비용에 끝을 둔다 */
const INVOCATION_MAX_CHARS = 4_000;
const NESTING_MAX = 3;
/** 명령 앞에 붙어 그 뒤의 것을 돌리는 말 */
const WRAPPER_RE = /^(?:(?:sudo|env|time|nohup|exec|then|do|else|if|while|until|!|\{)\s+|timeout\s+\S+\s+|xargs\s+|[A-Za-z_]\w*=\S*\s+)+/;
const SHELL_WITH_TEXT_RE = /^(?:\S*\/)?(?:ba|da|z)?sh\s+(?:-\w+\s+){0,5}-\w*c\s+(['"])([\s\S]*)\1/;
const EVAL_RE = /^eval\s+(['"]?)([\s\S]*)\1$/;
const HEREDOC_RE = /(?<!<)<<(?!<)-?\s*(['"]?)([A-Za-z_]\w*)\1/;
const FEEDS_SHELL_RE = /(?:^|[;&|]\s*)(?:\S*\/)?(?:ba|da|z)?sh\b/;
const SEPARATORS = '\n;&|()`';

/** 셸에 먹이지 않는 heredoc 의 본문을 뺀다. 끝 표시가 없으면 그대로 둔다 */
function withoutHeredocs(command: string): string {
    const lines = command.split('\n');
    const last = new Map(lines.map((line, at) => [line.trim(), at]));
    const kept: string[] = [];
    for (let i = 0; i < lines.length; i++) {
        kept.push(lines[i]);
        const word = HEREDOC_RE.exec(lines[i])?.[2];
        if (!word || (last.get(word) ?? -1) <= i || FEEDS_SHELL_RE.test(lines[i])) continue;
        do i++; while (lines[i].trim() !== word);
    }
    return kept.join('\n');
}

/** text[from] 뒤에서 짝이 맞는 닫는 괄호의 자리 — 없으면 끝 */
function closingAt(text: string, from: number): number {
    let depth = 0;
    for (let i = from; i < text.length; i++) {
        if (text[i] === '(') depth++;
        else if (text[i] === ')' && --depth === 0) return i;
    }
    return text.length;
}

export function invocationsOf(command: string, nesting = 0): string[] {
    const text = withoutHeredocs(command.replace(/\\\n/g, ' '));
    const found: string[] = [];
    const inner: string[] = [];
    let at = '';
    let quote = '';
    const end = (): void => {
        const said = at.trim().slice(0, INVOCATION_MAX_CHARS).replace(WRAPPER_RE, '');
        if (said) found.push(said);
        const fed = (SHELL_WITH_TEXT_RE.exec(said) ?? EVAL_RE.exec(said))?.[2];
        if (fed) inner.push(fed);
        at = '';
    };
    for (let i = 0; i < text.length; i++) {
        const ch = text[i];
        if (ch === '\\' && quote !== "'") {
            at += text.slice(i, i + 2);
            i++;
        } else if (quote) {
            if (ch === quote) quote = '';
            else if (quote === '"' && (ch === '`' || (ch === '$' && text[i + 1] === '('))) {
                const close = ch === '`' ? text.indexOf('`', i + 1) : closingAt(text, i + 1);
                const stop = close < 0 ? text.length : close;
                inner.push(text.slice(ch === '`' ? i + 1 : i + 2, stop));
                at += text.slice(i, stop);
                i = stop - 1;
                if (ch === '`') { at += '`'; i = stop; }
                continue;
            }
            at += ch;
        } else if (ch === "'" || ch === '"') {
            quote = ch;
            at += ch;
        } else if (ch === '#' && (at === '' || /\s/.test(at[at.length - 1]))) {
            const line = text.indexOf('\n', i);
            i = (line < 0 ? text.length : line) - 1;
        } else if (SEPARATORS.includes(ch)) {
            end();
        } else {
            at += ch;
        }
    }
    end();
    return nesting < NESTING_MAX ? [...found, ...inner.flatMap((x) => invocationsOf(x, nesting + 1))] : found;
}
