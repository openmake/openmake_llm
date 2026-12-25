/**
 * 작업 토큰 예산의 환경 변수 — 숫자가 아니면 기본값, 범위 밖이면 가까운 끝을 쓰고 알린다. 상한이 조용히 없어지지 않게.
 */
const ENV = { CACHED_TOKEN_WEIGHT: 'AGENT_TASK_CACHED_TOKEN_WEIGHT', ACTUAL_TOKEN_CEILING_RATIO: 'AGENT_TASK_ACTUAL_TOKEN_CEILING_RATIO', DELIVER_FIRST_RATIO: 'AGENT_TASK_DELIVER_FIRST_RATIO', DELIVER_FIRST_TOKEN_RATIO: 'AGENT_TASK_DELIVER_FIRST_RATIO' } as const;

function read(key: keyof typeof ENV, value: string | undefined): number {
    const saved = process.env[ENV[key]];
    if (value === undefined) delete process.env[ENV[key]]; else process.env[ENV[key]] = value;
    try {
        let got = NaN;
        jest.isolateModules(() => { got = (jest.requireActual('../runtime-limits-agent-task') as { AGENT_TASK_LIMITS: Record<string, number> }).AGENT_TASK_LIMITS[key]; });
        return got;
    } finally {
        if (saved === undefined) delete process.env[ENV[key]]; else process.env[ENV[key]] = saved;
    }
}

let warn: jest.SpyInstance;
beforeEach(() => { warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined); });
afterEach(() => warn.mockRestore());

/** [적은 값, 쓰는 값, 알리는가] */
type Case = [string | undefined, number, boolean];

describe.each<[keyof typeof ENV, number, Case[]]>([
    ['CACHED_TOKEN_WEIGHT', 0.1, [['0', 0, false], ['0.25', 0.25, false], ['.5', 0.5, false], ['1', 1, false], ['1.5', 1, true]]],
    ['ACTUAL_TOKEN_CEILING_RATIO', 3, [['1', 1, false], ['5', 5, false], ['10', 10, false], ['0', 1, true], ['0.5', 1, true], ['11', 10, true], ['3x', 3, true]]],
    ['DELIVER_FIRST_RATIO', 0.55, [['0', 0, false], ['0.4', 0.4, false], ['0.65', 0.65, false], ['0.9', 0.9, false], ['1.5', 0.9, true]]],
])('%s', (key, fallback, cases) => {
    it.each<Case>([
        [undefined, fallback, false], ['', fallback, false], ...cases,
        ...['NaN', '많이', '-0.1', '1e9', 'Infinity', '0.2abc'].map((raw): Case => [raw, fallback, true]),
    ])('%s → %s', (raw, expected, told) => {
        expect(read(key, raw)).toBe(expected);
        expect(warn.mock.calls.filter(([m]) => String(m).includes(ENV[key]))).toHaveLength(told ? 1 : 0);
    });
});

describe('산출 안내 비율은 토큰 쪽만 마무리 비율 아래로 묶는다', () => {
    const SOFT = 'AGENT_TASK_TOKEN_SOFT_RATIO';
    afterEach(() => { delete process.env[SOFT]; });
    // [마무리 비율, 적은 값, 턴·시간에 쓰는 값, 토큰에 쓰는 값, 알리는 글]
    it.each<[string | undefined, string | undefined, number, number, string | null]>([
        [undefined, undefined, 0.55, 0.55, null], [undefined, '0.65', 0.65, 0.65, null], [undefined, '0.8', 0.8, 0.65, '토큰이 0.65 에 닿으면'],
        ['0.5', undefined, 0.55, 0.45, '토큰이 0.45 에 닿으면'], ['0.5', '0.3', 0.3, 0.3, null], ['0.85', '0.8', 0.8, 0.8, null], ['2', '0.9', 0.9, 0.9, null],
        ['0.05', undefined, 0.55, 0, '닿아서는 나가지 않습니다'], ['0.03', '0', 0, 0, null],
    ])('마무리 %s, 안내 %s → 턴·시간 %s, 토큰 %s', (soft, raw, ratio, tokenRatio, told) => {
        if (soft !== undefined) process.env[SOFT] = soft;
        expect(read('DELIVER_FIRST_RATIO', raw)).toBe(ratio);
        warn.mockClear();
        expect(read('DELIVER_FIRST_TOKEN_RATIO', raw)).toBe(tokenRatio);
        const warned = warn.mock.calls.map(([m]) => String(m)).filter((m) => m.includes(SOFT));
        expect(warned).toEqual(told ? [expect.stringContaining(told)] : []);
        if (told) expect(warned[0]).toContain(`턴·시간은 ${ratio} 그대로`);
    });
});

describe('기본 턴 수에서 턴 기준 안내가 나갈 자리가 없으면 알린다', () => {
    const TURNS = 'AGENT_TASK_DEFAULT_MAX_TURNS';
    afterEach(() => { delete process.env[TURNS]; });
    // 턴 N 의 마지막은 마무리 턴이라 비율은 (N − 2) / N 까지다
    it.each<[string | undefined, string | undefined, boolean]>([
        [undefined, undefined, false], [undefined, '0.9', false], ['20', '0.9', false], ['19', '0.9', true], ['10', '0.8', false], ['10', '0.85', true],
        ['5', undefined, false], ['4', undefined, true], ['1', undefined, true], ['1', '0', false],
    ])('턴 %s, 비율 %s → %s', (turns, ratio, told) => {
        if (turns !== undefined) process.env[TURNS] = turns;
        read('DELIVER_FIRST_RATIO', ratio);
        expect(warn.mock.calls.filter(([m]) => String(m).includes(TURNS))).toHaveLength(told ? 1 : 0);
    });
});

describe('턴 수를 주지 않은 작업의 턴 수는 절대 상한을 넘지 않는다', () => {
    const [CEILING, DEFAULT, LARGE] = ['AGENT_TASK_MAX_TURNS_CEILING', 'AGENT_TASK_DEFAULT_MAX_TURNS', 'AGENT_TASK_LARGE_INPUT_MAX_TURNS'];
    afterEach(() => { for (const key of [CEILING, DEFAULT, LARGE]) delete process.env[key]; });
    // [상한, 기본, 대형 첨부, 쓰는 값(상한·기본·대형 첨부), 알리는 변수]
    it.each<[string | undefined, string | undefined, string | undefined, number[], string[]]>([
        [undefined, undefined, undefined, [32, 32, 20], []], ['50', '40', '45', [50, 40, 45], []], [undefined, '40', undefined, [32, 32, 20], [DEFAULT]],
        [undefined, undefined, '64', [32, 32, 32], [LARGE]], ['12', undefined, undefined, [12, 12, 12], []], ['12', '40', '10', [12, 12, 10], [DEFAULT]],
        // 1 이상의 정수가 아니면 기본값이다 — 음수 상한이면 작업이 한 턴도 돌지 못한다
        ['-5', '-1', '0', [32, 32, 20], [CEILING, DEFAULT, LARGE]], ['12x', '1.5', ' 10 ', [32, 32, 10], [CEILING, DEFAULT]],
    ])('상한 %s, 기본 %s, 대형 첨부 %s → %j', (ceiling, byDefault, large, expected, told) => {
        Object.entries({ [CEILING]: ceiling, [DEFAULT]: byDefault, [LARGE]: large }).forEach(([key, value]) => { if (value !== undefined) process.env[key] = value; });
        let limits: Record<string, number> = {};
        jest.isolateModules(() => { limits = (jest.requireActual('../runtime-limits-agent-task') as { AGENT_TASK_LIMITS: Record<string, number> }).AGENT_TASK_LIMITS; });
        expect([limits.MAX_TURNS_CEILING, limits.DEFAULT_MAX_TURNS, limits.LARGE_INPUT_MAX_TURNS]).toEqual(expected);
        expect([CEILING, DEFAULT, LARGE].filter((key) => warn.mock.calls.some(([m]) => String(m).startsWith(`[Config] ${key}=`)))).toEqual(told);
    });
});
