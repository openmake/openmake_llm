/**
 * 차례 규칙(utils/in-order-rule) — 결과는 규칙 파일에 적힌 정규식과 같고, 같은 말이 이어진 긴 글에서도 느려지지 않는다.
 */
import { classifyAnswerIntent } from '../chat/answer-planner';
import { detectPromptType } from '../chat/prompt-templates';
import { classifyQuery } from '../chat/query-classifier';
import { MEDIA_DURATION_PATTERN } from '../config/capabilities';
import { TAIL_GATE_PATTERNS } from '../config/routing-config';
import { compileClassifierRule, inOrder } from '../utils/in-order-rule';
import { slowerThanLinear } from './utils/linear-time';
import answerIntent from '../config/data/answer-intent-patterns.json';
import promptType from '../config/data/prompt-type-patterns.json';
import query from '../config/data/query-patterns.json';

interface Rule { source: string; flags: string }

function rulesIn(node: unknown): Rule[] {
    if (!node || typeof node !== 'object') return [];
    const own = 'source' in node && typeof node.source === 'string' ? [{ source: node.source, flags: 'flags' in node ? String(node.flags) : '' }] : [];
    return [...own, ...Object.values(node).flatMap(rulesIn)];
}
const RULES = [answerIntent, promptType, query].flatMap(rulesIn);
const ORDERED = RULES.filter((r) => r.source.includes('.*'));
/** 규칙에 적힌 낱말 — 이것을 섞어 글을 만들면 규칙의 갈래마다 맞는 글과 아슬아슬하게 어긋나는 글이 나온다 */
const wordsOf = (r: Rule): string[] => r.source.replace(/\\b|\.\?/g, '').split(/[^\p{L}\p{N} ']+/u).filter(Boolean);

/** 씨앗이 같으면 늘 같은 글을 만든다 */
function* textsFrom(words: readonly string[], count: number): Generator<string> {
    let seed = 7;
    const next = (n: number): number => (seed = (seed * 48271) % 2147483647) % n;
    for (let i = 0; i < count; i++) yield Array.from({ length: 1 + next(8) }, () => words[next(words.length)]).join(['', ' '][next(2)]);
}

function expectSameVerdicts(original: RegExp, compiled: RegExp, words: readonly string[]): void {
    let matched = 0;
    for (const text of textsFrom([...words, ...words, '\n', '\r', '\u2028', '다', 'x', '.'], 3000)) {
        if (original.test(text)) matched++;
        if (original.test(text) !== compiled.test(text)) throw new Error(`다르다: ${JSON.stringify(text)}`);
    }
    expect(matched).toBeGreaterThan(50); // 맞는 글이 없으면 견준 것이 없다
}

it('차례로 나오는지 보는 규칙은 모두 첫 낱말에서 한 번만 시작하게 바뀐다', () => {
    expect(ORDERED.length).toBeGreaterThan(15);
    // 바뀐 갈래에만 뒤돌아보기가 있다 — `.*` 마다 하나씩이어야 한다
    const count = (text: string, part: string): number => text.split(part).length - 1;
    expect(ORDERED.filter((r) => count(compileClassifierRule(r.source, r.flags).source, '(?<=') !== count(r.source, '.*'))).toEqual([]);
});

it.each(ORDERED)('결과가 원래 규칙과 같다 — $source', (rule) => {
    const [original, compiled] = [new RegExp(rule.source, rule.flags), compileClassifierRule(rule.source, rule.flags)];
    expectSameVerdicts(original, compiled, rule.source.includes('\\w') ? ['at f (', 'at\nf (', ':1:2)', ':1:', '2)', 'at ('] : wordsOf(rule));
});

it.each([
    ['multi_constraint', /(하되|한\s?채|유지하(면서|되)|동시에|반드시).*(그리고|또한|,|하고)|조건.*(모두|전부)/, ['하되', '한 채', '한\n채', '유지하면서', '반드시', '그리고', ',', '조건', '전부']],
    ['decomposable', /비교|분석|조사|정리해|장단점|트레이드오프|영향|원인|왜\s.*(는|한)가|각각|종합/, ['왜', '왜 ', '왜\n', '는가', '한가', '가']],
    ['decomposable_multi', /(그리고|또한|더불어|,).*(하되|하고|반면|대신)/, ['그리고', ',', '하되', '반면', '대신']],
] as const)('작업 성격을 가리는 규칙 %s 의 결과도 풀어 쓴 정규식과 같다', (name, original, words) => {
    expectSameVerdicts(original, TAIL_GATE_PATTERNS[name], words);
});

it('앞의 말이 줄을 넘어 끝나면 그 줄에서부터 본다', () => {
    const rule = new RegExp(inOrder('왜\\s', '는가'));
    for (const [text, expected] of [['왜 이 왜\n되는가', true], ['왜 이\n되는가', false], ['왜\n이\n되는가', false], ['는가 왜 ', false]] as const) expect([text, rule.test(text)]).toEqual([text, expected]);
});

it('줄을 넘거나 길이가 정해지지 않은 규칙, 괄호 안의 갈래는 그대로 둔다', () => {
    for (const source of ['왜\\s.*안', '[^a].*b', '(가|나.*다)', 'a+.*b', '(?:가)?.*나', '가.*나.*다', '\\.*가', '.*가']) {
        expect(compileClassifierRule(source, 'i').source).toBe(source);
    }
    expect(compileClassifierRule('^가|왜.*안|나$', '').test('다\n가\n나\n다')).toBe(false); // 다른 갈래의 ^·$ 는 글의 처음과 끝이다
});

it('같은 말이 이어진 긴 글도 글 길이에 비례해 분류한다', () => {
    const classify = (text: string): void => {
        classifyAnswerIntent(text);
        detectPromptType(text);
        classifyQuery(text);
        Array.from(text.matchAll(MEDIA_DURATION_PATTERN));
    };
    classify('왜 안 되나요'); // 정규식을 처음 쓰는 시간은 재지 않는다
    const units = [...new Set(ORDERED.flatMap(wordsOf)), 'at a (', 'at a (b:1', '1', '1 ', ' '];
    expect(units.map((unit) => slowerThanLinear(classify, unit, 60_000)).filter(Boolean)).toEqual([]);
});

it('유형을 좁히는 규칙은 그 유형의 글이 길어도 글 길이에 비례해 돈다', () => {
    // 1차 유형이 맞아야 도는 규칙이라 낱말만 이어서는 닿지 않을 수 있다 — 유형마다 규칙을 바로 부른다
    for (const rules of Object.values(query.refinements)) for (const rule of rules) {
        const re = compileClassifierRule(rule.source, rule.flags);
        expect(wordsOf(rule).map((word) => slowerThanLinear((text) => re.test(text), `${word} `, 100_000)).filter(Boolean)).toEqual([]);
    }
});

it('유형을 좁히는 규칙이 유형을 정한다', () => {
    for (const [text, type] of [['이 코드 좀 리뷰해줘 function a() {}', 'code-agent'], ['이 함수의 버그를 찾아줘 function a() {}', 'code-agent'], ['파이썬 함수 작성해줘 코드', 'code-gen'], ['원인과 결과를 분석해줘', 'reasoning'], ['매출 데이터를 분석해줘', 'analysis']] as const) {
        expect([text, classifyQuery(text).type]).toEqual([text, type]);
    }
});

it('천만 자가 넘는 한 줄에서도 스택이 넘치지 않는다', () => {
    // 한 글자가 1바이트인 영문으로 둔다(한글이면 시험이 쓰는 메모리가 두 배다)
    const rule = new RegExp(inOrder('ab', 'cd'));
    expect(rule.test(`${'a x'.repeat(4_000_000)}ab cd`)).toBe(true);
});

it.each(['하되', '조건', '왜 ', '왜\n', '그리고', ','])('작업 성격을 가리는 규칙은 %j 이(가) 길게 이어져도 글 길이에 비례해 돈다', (unit) => {
    for (const gate of [TAIL_GATE_PATTERNS.multi_constraint, TAIL_GATE_PATTERNS.decomposable, TAIL_GATE_PATTERNS.decomposable_multi]) {
        gate.test('왜 그런가'); // 정규식을 처음 쓰는 시간은 재지 않는다
        expect(slowerThanLinear((text) => gate.test(text), unit, 100_000)).toBeNull();
    }
});

it('오류의 호출 위치(at 함수 (파일:줄:칸))는 여전히 코드 질문으로 본다', () => {
    const stack = `at handler (${'dir/'.repeat(40)}app.js:10:5)`;
    expect(classifyQuery(stack).type).toMatch(/^code/);
    expect(classifyQuery('at handler (app.js)').matchedPatterns).not.toEqual(classifyQuery(stack).matchedPatterns);
});
