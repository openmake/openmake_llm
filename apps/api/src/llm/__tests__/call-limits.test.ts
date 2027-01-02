/**
 * 모델 호출의 상한 — 채우는 규칙, 되풀이 판정이 정당한 글을 자르지 않는 것, 그리고 상한을 지나지 않는 호출 길이 새로 생기지 않는 것.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { MODEL_CALL_LIMITS } from '../../config/runtime-limits-model-call';
import { createCallLimiter, repeatedTailPeriod, roughOutputTokens, withOutputCap } from '../call-limits';
import { deltaParts } from '../stream-delta';

describe('요청에 싣는 출력 상한', () => {
    const at = { external: false, contextTokens: 200_000, inputTokens: (): number => 1000 };
    it('기본값은 40,000 토큰과 20분이다', () => {
        expect([MODEL_CALL_LIMITS.MAX_OUTPUT_TOKENS, MODEL_CALL_LIMITS.MAX_MS]).toEqual([40_000, 1_200_000]);
    });
    it.each([
        ['비어 있으면 채운다', undefined, at, 40_000], ['다른 값은 둔다', { temperature: 0.2 }, at, 40_000],
        ['더 작은 값은 그대로', { num_predict: 500 }, at, 500], ['더 큰 값은 줄인다', { num_predict: 90_000 }, at, 40_000],
        ['외부도 더 큰 값은 줄인다', { num_predict: 90_000 }, { ...at, external: true }, 40_000],
        ['외부는 채우지 않는다', undefined, { ...at, external: true }, undefined],
        ['문맥을 모르면 채우지 않는다', undefined, { ...at, contextTokens: undefined }, undefined],
        ['문맥을 몰라도 더 큰 값은 줄인다', { num_predict: 90_000 }, { ...at, contextTokens: undefined }, 40_000],
        ['문맥에 남은 자리가 더 작으면 그만큼만', undefined, { ...at, inputTokens: (): number => 130_000 }, 200_000 - 1024 - 162_500],
        ['부른 쪽의 값도 남은 자리까지만', { num_predict: 38_000 }, { ...at, inputTokens: (): number => 130_000 }, 200_000 - 1024 - 162_500],
        ['남은 자리를 장담할 수 없을 만큼 길면 모델을 고를 때 남겨 둔 몫만', undefined, { ...at, inputTokens: (): number => 170_000 }, 16_384],
        ['남은 자리가 아주 작아도 그만큼', undefined, { ...at, inputTokens: (): number => 200_000 - 1024 - 1 }, 1],
        ['부른 쪽의 작은 값도 지우지 않고 남은 자리까지 줄인다', { num_predict: 2_000, temperature: 0.1 }, { external: false, contextTokens: 32_768, inputTokens: (): number => 30_000 }, 1_744],
        ['부른 쪽의 값이 그 자리에 들어가면 그대로', { num_predict: 500 }, { ...at, inputTokens: (): number => 196_000 }, 500],
        ['입력만으로 찼으면 부른 쪽의 값 그대로', { num_predict: 2_000 }, { ...at, inputTokens: (): number => 200_000 - 1024 }, 2_000],
        ['입력만으로 찼어도 공통 상한은 넘지 않는다', { num_predict: 90_000 }, { ...at, inputTokens: (): number => 300_000 }, 40_000],
        ['입력만으로 찼고 정하지 않았으면 채우지 않는다', undefined, { ...at, inputTokens: (): number => 300_000 }, undefined],
        ['그때도 더 작은 값은 그대로', { num_predict: 500 }, { ...at, inputTokens: (): number => 170_000 }, 500],
    ] as const)('%s', (_name, options, p, expected) => {
        const out = withOutputCap(options, p);
        expect(out?.num_predict).toBe(expected);
        expect(out?.temperature).toBe((options as { temperature?: number } | undefined)?.temperature);
    });
});

it('사용자가 먼저 중지했으면 그 뒤에 넘은 상한은 까닭이 아니다', () => {
    const stop = new AbortController();
    const limiter = createCallLimiter({ model: 'm', signal: stop.signal });
    stop.abort();
    for (let i = 0; i <= MODEL_CALL_LIMITS.MAX_OUTPUT_TOKENS; i++) limiter.note({ content: '가나' });
    limiter.dispose();
    expect([limiter.end(), limiter.signal.aborted]).toEqual([undefined, true]);
});

describe('받은 글의 출력 어림', () => {
    const text = '한글과 English 를 섞어 쓴 글입니다.\n    const a = 1;\n'.repeat(40);
    const count = (size: number): number => {
        const limiter = createCallLimiter({ model: 'm' });
        for (let i = 0; i < text.length; i += size) limiter.note({ content: text.slice(i, i + size) });
        limiter.dispose();
        return limiter.tokens();
    };
    it('조각을 어떻게 나눠 받아도 거의 같다', () => {
        expect(Math.abs(count(1) - count(text.length)) / count(text.length)).toBeLessThan(0.15);
        expect(count(50)).toBeGreaterThan(count(text.length) * 0.95);
    });
    it('한글 천 자는 600, 영문 천 자는 250 으로 본다', () => {
        expect([Math.round(roughOutputTokens('가'.repeat(1000))), roughOutputTokens('a'.repeat(1000))]).toEqual([600, 250]);
    });
    it('상한을 상류에 보냈으면 상류가 지키지 않을 때만 어림으로 끝낸다', () => {
        const { MAX_OUTPUT_TOKENS: max } = MODEL_CALL_LIMITS;
        const ends = (sentCap: number | undefined, tokens: number): string | undefined => {
            const limiter = createCallLimiter({ model: 'm', sentCap });
            limiter.note({ content: Array.from({ length: tokens }, (_, i) => String(i)).join('').slice(0, tokens * 4) });
            limiter.dispose();
            return limiter.end();
        };
        expect([ends(undefined, max * 1.1), ends(max, max * 1.1), ends(max, max * 1.6)]).toEqual(['length', undefined, 'length']);
        expect([ends(2_000, 2_900), ends(2_000, 4_500)]).toEqual([undefined, 'length']); // 부른 쪽이 정한 작은 값을 기준으로 본다
    });
    it('거둔 뒤에는 끝내지 않는다 — 다른 까닭이 먼저다', () => {
        const limiter = createCallLimiter({ model: 'm' });
        limiter.dispose();
        limiter.note({ content: 'a'.repeat(1_000_000) });
        expect([limiter.end(), limiter.signal.aborted]).toEqual([undefined, false]);
    });
    it('글이 온 통로를 나눈다', () => {
        expect(deltaParts({ reasoning_content: '생각', content: '글', tool_calls: [{ function: { name: 't', arguments: '{' } }] })).toEqual({ reasoning: '생각', content: '글', tool: 't{' });
    });
});

describe('되풀이 판정', () => {
    const { REPETITION_CHARS: SPAN, REPETITION_MAX_PERIOD_CHARS: PERIOD } = MODEL_CALL_LIMITS;
    const feed = (text: string): string | undefined => {
        const limiter = createCallLimiter({ model: 'm' });
        for (let i = 0; i < text.length && !limiter.end(); i += 7) limiter.note({ content: text.slice(i, i + 7) });
        limiter.dispose();
        return limiter.end();
    };
    const paragraph = '이 단락은 같은 말을 되풀이합니다. 몇 번을 써도 똑같습니다.\n';
    it.each([
        ['한 글자', 'ㅋ'.repeat(SPAN * 2)], ['한 단락', paragraph.repeat(1500)],
        ['앞에 정상인 글이 있고 긴 토막', '정상인 글입니다. '.repeat(3) + Array.from({ length: 200 }, (_, i) => `줄 ${i}: 값\n`).join('').repeat(25)],
    ])('%s의 되풀이는 끝낸다', (_name, text) => { expect(feed(text)).toBe('repetition'); });

    it.each([
        ['번호가 늘어나는 표', Array.from({ length: 3000 }, (_, i) => `| ${i} | 서울 | 완료 | 0 |`).join('\n')],
        ['값이 다른 JSON 배열', JSON.stringify(Array.from({ length: 2000 }, (_, i) => ({ id: i, name: '이름', done: false })))],
        ['같은 줄이 많은 파일', `${'<tr><td>0</td><td>0</td></tr>\n'.repeat(600)}</table>`],
        ['한 파일을 두 번 쓴 글', Array.from({ length: 900 }, (_, i) => `const v${i} = ${i * 7};`).join('\n').repeat(2)],
        ['되풀이가 끝나고 이어진 글', `${paragraph.repeat(500)}여기부터는 다른 글입니다.`],
    ])('%s은 자르지 않는다', (_name, text) => { expect(feed(text)).toBeUndefined(); });

    it('통로마다 따로 본다 — 추론과 본문에 같은 글이 번갈아 와도 이어 붙여 보지 않는다', () => {
        const limiter = createCallLimiter({ model: 'm' });
        for (let i = 0; i < SPAN * 1.5; i += paragraph.length * 2) { limiter.note({ reasoning: paragraph }); limiter.note({ content: paragraph }); }
        expect(limiter.end()).toBeUndefined();
        for (let i = 0; i < SPAN; i += paragraph.length) limiter.note({ tool: paragraph });
        limiter.dispose();
        expect(limiter.end()).toBe('repetition');
    });

    it('토막이 정한 길이보다 길면 되풀이로 보지 않는다', () => {
        const unit = Array.from({ length: PERIOD }, (_, i) => String.fromCharCode(0xac00 + (i * 31) % 9000)).join('');
        expect(repeatedTailPeriod(unit.repeat(6), SPAN, PERIOD)).toBe(PERIOD);
        expect(repeatedTailPeriod(unit.repeat(6), SPAN, PERIOD - 1)).toBeNull();
    });
});

/**
 * 모델을 부르는 곳은 아래가 전부다. 새 파일이 여기 걸리면: LLMClient.chat 을 쓰거나, createCallLimiter 로 상한을 걸거나,
 * 출력 길이를 요청에 적고(한 번에 받는 짧은 호출) 그 까닭과 함께 더한다.
 */
describe('상한 없이 나가는 길이 없다', () => {
    const SRC = join(__dirname, '..', '..');
    const CALLS = /(chat\.completions|responses|messages)\.(create|stream)\(|fetch\([^\n]*\/v1\/(chat\/completions|responses)/;
    const LIMITED = ['providers/chatgpt-oauth/provider.ts', 'providers/openai-compat-provider.ts'];
    const THROUGH_CLIENT = ['llm/stream-parser.ts'];
    const SHORT = ['config/local-models-ping.ts', 'providers/credential-ping.ts'];
    const files = (readdirSync(SRC, { recursive: true }) as string[])
        .filter((f) => f.endsWith('.ts') && !/(^|\/)(__tests__|evaluation)\//.test(f) && !f.endsWith('.test.ts'));
    const read = (f: string): string => readFileSync(join(SRC, f), 'utf8').replace(/\/\*[\s\S]*?\*\/|^\s*\/\/.*$/gm, '');

    it('상류를 직접 부르는 파일은 정해져 있다', () => {
        expect(files.filter((f) => CALLS.test(read(f))).map((f) => relative('.', f)).sort()).toEqual([...LIMITED, ...THROUGH_CLIENT, ...SHORT].sort());
    });
    it.each(LIMITED)('%s 는 받는 동안 상한을 건다', (f) => {
        expect(read(f)).toMatch(/createCallLimiter\(/);
        expect(read(f)).toMatch(/limiter\.note\(/);
    });
    it('파서를 부르는 곳은 상한을 채우는 LLMClient 뿐이다', () => {
        expect(files.filter((f) => f !== 'llm/stream-parser.ts' && /\b(streamChat|nonStreamChat)\b[^;]*from '[^']*stream-parser'/.test(read(f)))).toEqual(['llm/client.ts']);
        expect(read('llm/client.ts')).toMatch(/withOutputCap\(/);
        expect(read('llm/client.ts')).toMatch(/createCallLimiter\(/);
    });
    /**
     * 시간 상한만 걸리는 길 — 출력 길이를 적지 않는 곳이다. 문맥을 아는 내부 모델이면 LLMClient 가 상한을 채우고, 흘려 받으면 받으면서 센다.
     * 외부 모델이나 문맥을 모르는 모델(입력만으로 문맥이 찼을 때도)에 한 번에 받으면 길이는 상류의 한도에 맡기고 시간만 본다.
     */
    it('시간 상한만 걸릴 수 있는 길은 정해져 있다', () => {
        const count = (f: string, what: RegExp): number => (read(f).match(what) ?? []).length;
        expect(files.filter((f) => count(f, /\b(\w*[cC]lient|llm)\.chat\(/g) > count(f, /num_predict/g)).sort()).toEqual([
            'addons/deep-research/chat-with-timeout.ts',
            'addons/deep-research/report-generator.ts',
            'addons/discussion/strategy.ts',
            'addons/skill-runtime/skill-creator.ts',
            'agents/git-ingest/catalog-translator.ts',
            'agents/git-ingest/skill-rewriter.ts',
            'scripts/label-tail-shadow.ts',
            'services/agent-task/goal-judge.ts',
            'services/agent-task/subagent.ts',
            'services/chat-service/memory-extraction.ts',
            'services/code-review/reviewer.ts',
            'services/plan-mode/planner.ts',
            'services/replay/replay-runner.ts',
            'services/security-review/analyzer.ts',
        ]);
    });
    it('기능 호출(callJson)로 대화 모델을 부르는 곳은 출력 길이와 제한 시간을 적어 보낸다', () => {
        const callers = files.filter((f) => /\bcallJson\b/.test(read(f)) && /\bmessages: /.test(read(f)));
        expect(callers.length).toBeGreaterThan(2);
        expect(callers.filter((f) => !/max_tokens: /.test(read(f)) || !/timeoutMs: /.test(read(f)))).toEqual([]);
    });
    it.each(SHORT)('%s 는 출력 길이를 적어 보낸다', (f) => { expect(read(f)).toMatch(/max_tokens: /); });
});

it('살펴보는 길이를 줄이면 토막의 길이도 함께 준다 — 처음과 끝만 같은 글은 되풀이가 아니다', () => {
    MODEL_CALL_LIMITS.REPETITION_CHARS = 1_000;
    const run = (text: string) => { const limiter = createCallLimiter({ model: 'm' }); limiter.note({ content: text }); limiter.dispose(); return limiter.end(); };
    const edge = '같은 머리글과 꼬리글 '.repeat(8).slice(0, 64);
    const middle = Array.from({ length: 300 }, (_, i) => `${i}번 `).join('').slice(0, 1_000 - 128);
    expect(run(edge + middle + edge)).toBeUndefined();
    expect(run('되풀이되는 토막 하나 '.repeat(100).slice(0, 1_000))).toBe('repetition');
});

describe('환경 변수로 정한 되풀이 길이', () => {
    const load = (value: string): number => {
        const before = process.env.LLM_CALL_REPETITION_CHARS;
        process.env.LLM_CALL_REPETITION_CHARS = value;
        try {
            let chars = -1;
            jest.isolateModules(() => { chars = (require('../../config/runtime-limits-model-call') as typeof import('../../config/runtime-limits-model-call')).MODEL_CALL_LIMITS.REPETITION_CHARS; });
            return chars;
        } finally { if (before === undefined) delete process.env.LLM_CALL_REPETITION_CHARS; else process.env.LLM_CALL_REPETITION_CHARS = before; }
    };
    it.each([['0', 0], ['10', 1000], ['5000', 5000], ['-3', 24_000], ['글', 24_000]])('%s → %i', (value, expected) => { expect(load(value)).toBe(expected); });
});
