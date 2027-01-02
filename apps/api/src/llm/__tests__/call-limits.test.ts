/**
 * 모델 호출의 상한 — 채우는 규칙, 되풀이 판정이 정당한 글을 자르지 않는 것, 그리고 상한을 지나지 않는 호출 길이 새로 생기지 않는 것.
 */
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';
import { MODEL_CALL_LIMITS } from '../../config/runtime-limits-model-call';
import { createCallLimiter, repeatedTailPeriod, withOutputCap } from '../call-limits';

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
        ['문맥에 자리가 모자라면 채우지 않는다', undefined, { ...at, inputTokens: (): number => 130_000 }, undefined],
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
    for (let i = 0; i <= MODEL_CALL_LIMITS.MAX_OUTPUT_TOKENS; i++) limiter.note('a');
    limiter.dispose();
    expect([limiter.end(), limiter.signal.aborted]).toEqual([undefined, true]);
});

describe('되풀이 판정', () => {
    const { REPETITION_CHARS: SPAN, REPETITION_MAX_PERIOD_CHARS: PERIOD } = MODEL_CALL_LIMITS;
    const feed = (text: string): string | undefined => {
        const limiter = createCallLimiter({ model: 'm' });
        for (let i = 0; i < text.length && !limiter.end(); i += 7) limiter.note(text.slice(i, i + 7));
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
    it('기능 호출(callJson)로 대화 모델을 부르는 곳은 출력 길이와 제한 시간을 적어 보낸다', () => {
        const callers = files.filter((f) => /\bcallJson\b/.test(read(f)) && /\bmessages: /.test(read(f)));
        expect(callers.length).toBeGreaterThan(2);
        expect(callers.filter((f) => !/max_tokens: /.test(read(f)) || !/timeoutMs: /.test(read(f)))).toEqual([]);
    });
    it.each(SHORT)('%s 는 출력 길이를 적어 보낸다', (f) => { expect(read(f)).toMatch(/max_tokens: /); });
});
