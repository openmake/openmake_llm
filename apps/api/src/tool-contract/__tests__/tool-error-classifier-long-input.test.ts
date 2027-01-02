/**
 * 도구 오류 분류·인자 검사가 긴 글에서 선형으로 도는지 (검토 결함 2026-12-19)
 *
 * 분류(classifyToolError)와 인자 검사(detectDangerousArg)는 이벤트 루프에서 돈다 — 되추적하는 정규식이 하나라도 있으면
 * 긴 글 하나가 API 전체를 멈춘다. 첫 구현의 식별자 조각 정규식 `[\w-]*(…)[\w-]*` 는 `a-` 20만 자에 32초,
 * 종전부터 있던 `/출력이 .*잘렸/` 은 `출력이 ` 를 되풀이한 20만 자에 약 6초였다.
 *
 * 규칙마다 상한을 끈 채로 20만 자 글(긴 낱말·`a_`·`a-`·`aB` 되풀이·긴 JSON 등)을 대어 수십 ms 안인지 본다.
 * 제곱이면 20만 자에서 초 단위라 여유를 두어도 갈린다.
 */
import { CATEGORY_RULES, classifyToolError, identifierFragmentMask } from '../tool-error-classifier';
import { DANGEROUS_ARG_RULES, detectDangerousArg, detectDangerousArgsDeep } from '../tool-execution-guard';
import { TOOL_ERROR_CLASSIFY_LIMITS } from '../../config/runtime-limits';
import { TOOL_CIRCUIT_OPEN_MARK, TOOL_POLICY_DENIAL_MARKS } from '../../prompts/tool-denial-notices';
import { TOOL_ARG_BLOCK_HEADS } from '../../prompts/tool-arg-block-notices';
import { SSRF_BLOCKED_PREFIX } from '../../config/security';

const LONG = 200_000;
/** 한 번 대는 데 허용하는 시간 — 선형은 20만 자에 수 ms, 제곱은 초 단위 */
const BUDGET_MS = 50;

const repeatTo = (unit: string, n = LONG): string => unit.repeat(Math.ceil(n / unit.length)).slice(0, n);

const LONG_INPUTS: ReadonlyArray<readonly [string, string]> = [
    ['긴 낱말 하나', 'a'.repeat(LONG)],
    ['a_ 되풀이', repeatTo('a_')],
    ['a- 되풀이', repeatTo('a-')],
    ['aB 되풀이', repeatTo('aB')],
    ['aBc 되풀이', repeatTo('aBc')],
    ['timeout_ 되풀이', repeatTo('timeout_')],
    ['aTimeout 되풀이', repeatTo('aTimeout')],
    ['timeoutMs 되풀이', repeatTo('timeoutMs')],
    ['--timeout 되풀이', repeatTo('--timeout ')],
    ['Forbidden_ 되풀이', repeatTo('Forbidden_')],
    ['xUnauthorized 되풀이', repeatTo('xUnauthorized')],
    ['time + 공백', `time${' '.repeat(LONG)}`],
    ['공백', ' '.repeat(LONG)],
    ['숫자', '1'.repeat(LONG)],
    ['"code": " 되풀이', repeatTo('"code": "')],
    ['닫히지 않은 zod code', `"code": "invalid_${'a'.repeat(LONG)}`],
    ['출력이 되풀이(한 줄)', repeatTo('출력이 ')],
    ['권한 되풀이', repeatTo('권한 ')],
    ['base64 꼴', repeatTo('QUJD+/9z')],
    ['긴 JSON', repeatTo(JSON.stringify({ code: 'invalid_type', path: ['timeout_ms'], message: 'Required', nested: { requestTimeout: 1 } }))],
    // 실행 전 거절·인자 차단 표지(부분 문자열 검색) — 끝 한 글자가 빠진 꼴을 되풀이해 거의 맞는 자리가 가장 많게
    ...[...Object.values(TOOL_POLICY_DENIAL_MARKS), TOOL_CIRCUIT_OPEN_MARK, ...Object.values(TOOL_ARG_BLOCK_HEADS), SSRF_BLOCKED_PREFIX]
        .map((mark) => [`표지 앞부분 되풀이 — ${mark}`, repeatTo(mark.slice(0, -1))] as const),
];

/** 가장 빠른 한 번(최대 3번) — 크게 넘으면 바로 돌려준다 */
function elapsedMs(run: () => unknown): number {
    let best = Infinity;
    for (let i = 0; i < 3; i++) {
        const t = performance.now();
        run();
        best = Math.min(best, performance.now() - t);
        if (best <= BUDGET_MS || best > BUDGET_MS * 10) break;
    }
    return best;
}

describe('분류 규칙 — 상한 없이 20만 자', () => {
    it.each(LONG_INPUTS)('%s', (_label, text) => {
        const slow = CATEGORY_RULES
            .map((rule, i) => ({ rule: `#${i} ${rule.category}`, ms: elapsedMs(() => rule.pattern.test(rule.mask ? rule.mask(text) : text)) }))
            .filter((r) => r.ms > BUDGET_MS);
        expect(slow).toEqual([]);
    });
});

describe('도구 인자 검사 — 20만 자 값·키', () => {
    it.each(LONG_INPUTS)('%s', (_label, text) => {
        const slow: string[] = [];
        for (const rule of DANGEROUS_ARG_RULES) {
            if (elapsedMs(() => rule.keyRe.test(text)) > BUDGET_MS) slow.push(`${rule.label} key`);
            rule.patterns.forEach((p, i) => { if (elapsedMs(() => p.test(text)) > BUDGET_MS) slow.push(`${rule.label} #${i}`); });
        }
        for (const key of ['command', 'query', 'url', 'path']) {
            if (elapsedMs(() => detectDangerousArg(key, text)) > BUDGET_MS) slow.push(`detectDangerousArg(${key})`);
        }
        if (elapsedMs(() => detectDangerousArgsDeep({ opts: { command: text, nested: [text] } })) > BUDGET_MS) slow.push('deep');
        expect(slow).toEqual([]);
    });
});

describe('분류 전체 — 상한을 끄고(환경변수로 아주 크게) 대도 선형', () => {
    it.each(LONG_INPUTS)('%s', (_label, text) => {
        jest.isolateModules(() => {
            const saved = process.env.TOOL_ERROR_CLASSIFY_HEAD_CHARS;
            process.env.TOOL_ERROR_CLASSIFY_HEAD_CHARS = String(10 * LONG);
            try {
                const { classifyToolError, formatToolError } = require('../tool-error-classifier') as typeof import('../tool-error-classifier');
                expect(elapsedMs(() => classifyToolError(text))).toBeLessThanOrEqual(BUDGET_MS);
                expect(elapsedMs(() => formatToolError(text))).toBeLessThanOrEqual(BUDGET_MS);
            } finally {
                if (saved === undefined) delete process.env.TOOL_ERROR_CLASSIFY_HEAD_CHARS;
                else process.env.TOOL_ERROR_CLASSIFY_HEAD_CHARS = saved;
            }
        });
    });
});

describe('분류가 보는 글 길이 상한 (TOOL_ERROR_CLASSIFY_LIMITS)', () => {
    // 상한은 테스트 시점 값으로 글을 만든다(환경변수로 바꿔도 시험이 맞게)
    const { HEAD_CHARS, TAIL_CHARS } = TOOL_ERROR_CLASSIFY_LIMITS;

    it('기본값은 앞 8000자·뒤 2000자', () => {
        jest.isolateModules(() => {
            const saved = { h: process.env.TOOL_ERROR_CLASSIFY_HEAD_CHARS, t: process.env.TOOL_ERROR_CLASSIFY_TAIL_CHARS };
            delete process.env.TOOL_ERROR_CLASSIFY_HEAD_CHARS;
            delete process.env.TOOL_ERROR_CLASSIFY_TAIL_CHARS;
            try {
                const limits = (require('../../config/runtime-limits-tools') as typeof import('../../config/runtime-limits-tools')).TOOL_ERROR_CLASSIFY_LIMITS;
                expect(limits).toEqual({ HEAD_CHARS: 8000, TAIL_CHARS: 2000 });
            } finally {
                if (saved.h !== undefined) process.env.TOOL_ERROR_CLASSIFY_HEAD_CHARS = saved.h;
                if (saved.t !== undefined) process.env.TOOL_ERROR_CLASSIFY_TAIL_CHARS = saved.t;
            }
        });
    });

    it.each([['0'], ['-5'], ['abc'], ['']])('환경변수 %p 는 기본값', (raw) => {
        jest.isolateModules(() => {
            const saved = process.env.TOOL_ERROR_CLASSIFY_HEAD_CHARS;
            process.env.TOOL_ERROR_CLASSIFY_HEAD_CHARS = raw;
            try {
                const limits = (require('../../config/runtime-limits-tools') as typeof import('../../config/runtime-limits-tools')).TOOL_ERROR_CLASSIFY_LIMITS;
                expect(limits.HEAD_CHARS).toBe(8000);
            } finally {
                if (saved === undefined) delete process.env.TOOL_ERROR_CLASSIFY_HEAD_CHARS;
                else process.env.TOOL_ERROR_CLASSIFY_HEAD_CHARS = saved;
            }
        });
    });

    it('1MB 글도 기본 상한에서 수십 ms 안', () => {
        const huge = `${'Error: '}${repeatTo('a-', 1_000_000)}`;
        expect(elapsedMs(() => classifyToolError(huge))).toBeLessThanOrEqual(BUDGET_MS);
    });

    it('앞머리의 오류 문장은 뒤가 아무리 길어도 그대로 읽힌다', () => {
        expect(classifyToolError(`MCP error -32001: Request timed out\n${repeatTo('QUJD+/9z', 1_000_000)}`).category).toBe('timeout');
        expect(classifyToolError(`Input validation error: Invalid arguments for tool x: [{"path":["timeout_ms"]}]\n${'a '.repeat(500_000)}`).category)
            .toBe('invalid_args');
    });

    it('끝 줄의 오류 문장도 읽힌다', () => {
        expect(classifyToolError(`${'출력 '.repeat(500_000)}\nError: connect ECONNREFUSED 127.0.0.1:443`).category).toBe('provider');
    });

    it('앞·뒤 상한 사이에만 있는 낱말은 보지 않는다(상한의 뜻)', () => {
        const text = `${' '.repeat(HEAD_CHARS + 10)} 403 Forbidden ${' '.repeat(TAIL_CHARS + 10)}`;
        expect(classifyToolError(text).category).toBe('execution');
    });

    it('잘린 자리에 걸친 토큰은 버린다 — 앞 조각 끝', () => {
        // 앞 조각이 `… 403` 으로 끝나면 \b403\b 로 읽힌다 — 원래는 `4031` 이라 권한 오류가 아니다
        const text = `${' '.repeat(HEAD_CHARS - 3)}4031${' '.repeat(TAIL_CHARS + 100)}`;
        expect(text.slice(0, HEAD_CHARS).endsWith(' 403')).toBe(true);
        expect(classifyToolError(text).category).toBe('execution');
    });

    it('잘린 자리에 걸친 토큰은 버린다 — 뒤 조각 시작', () => {
        const text = `${' '.repeat(HEAD_CHARS + 100)}1403${' '.repeat(TAIL_CHARS - 3)}`;
        expect(text.slice(-TAIL_CHARS).startsWith('403 ')).toBe(true);
        expect(classifyToolError(text).category).toBe('execution');
    });

    it('상한보다 짧은 글은 통째로 본다', () => {
        const text = `${' '.repeat(HEAD_CHARS)} 403 ${' '.repeat(TAIL_CHARS - 10)}`;
        expect(text.length).toBeLessThanOrEqual(HEAD_CHARS + TAIL_CHARS);
        expect(classifyToolError(text).category).toBe('permission');
    });
});

describe('선형 구현이 종전 판정과 같다', () => {
    it('`출력이 … 잘렸`(같은 줄) — 종전 정규식과 모든 조합에서 같다', () => {
        const OLD = /출력이 .*잘렸|초과하여 잘렸|truncated|출력 크기/i;
        const rule = CATEGORY_RULES.find((r) => r.category === 'output_truncated');
        if (!rule) throw new Error('output_truncated 규칙 없음');
        const bits = ['출력이 ', '잘렸', '\n', '\r', '\u2028', '\u2029', 'x', ' ', '출력이', '잘', '렸'];
        const differ: string[] = [];
        const walk = (s: string, depth: number): void => {
            if (depth === 0) {
                if (OLD.test(s) !== rule.pattern.test(s)) differ.push(JSON.stringify(s));
                return;
            }
            for (const b of bits) walk(s + b, depth - 1);
        };
        walk('', 4);
        expect(differ).toEqual([]);
    });

    it('식별자 토큰은 통째로 가린다 — 남은 조각이 다른 낱말이 되지 않는다', () => {
        const mask = identifierFragmentMask(['timeout']);
        expect(mask('timeout_ms 초과')).toBe('_ 초과');
        expect(mask('limit: --request-timeout=5 ok')).toBe('limit: _=5 ok');
        expect(mask('Request timeout')).toBe('Request timeout');
    });

    it('밑줄 뒤 lowerCamel 도 식별자다(첫 구현은 놓쳤다)', () => {
        const timeoutRule = CATEGORY_RULES.find((r) => r.category === 'timeout' && r.mask);
        if (!timeoutRule?.mask) throw new Error('timeout 규칙 mask 없음');
        expect(timeoutRule.pattern.test(timeoutRule.mask('"path": ["max_requestTimeout"]'))).toBe(false);
    });

    it('오류 클래스 이름은 가리지 않는다', () => {
        const mask = identifierFragmentMask(['timeout']);
        for (const s of ['TimeoutError', 'asyncio.TimeoutError', 'httpx.ReadTimeout', 'SocketTimeoutException']) expect(mask(s)).toBe(s);
    });
});
