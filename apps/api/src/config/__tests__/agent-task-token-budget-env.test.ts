/**
 * 작업 토큰 예산의 환경 변수 — 숫자가 아니면 기본값, 범위 밖이면 가까운 끝을 쓰고 알린다. 상한이 조용히 없어지지 않게.
 */
const ENV = { CACHED_TOKEN_WEIGHT: 'AGENT_TASK_CACHED_TOKEN_WEIGHT', ACTUAL_TOKEN_CEILING_RATIO: 'AGENT_TASK_ACTUAL_TOKEN_CEILING_RATIO', DELIVER_FIRST_RATIO: 'AGENT_TASK_DELIVER_FIRST_RATIO' } as const;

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
    ['DELIVER_FIRST_RATIO', 0.55, [['0', 0, false], ['0.4', 0.4, false], ['0.65', 0.65, false], ['0.66', 0.65, true], ['0.7', 0.65, true], ['0.9', 0.65, true], ['1.5', 0.65, true]]],
])('%s', (key, fallback, cases) => {
    it.each<Case>([
        [undefined, fallback, false], ['', fallback, false], ...cases,
        ...['NaN', '많이', '-0.1', '1e9', 'Infinity', '0.2abc'].map((raw): Case => [raw, fallback, true]),
    ])('%s → %s', (raw, expected, told) => {
        expect(read(key, raw)).toBe(expected);
        expect(warn.mock.calls.filter(([m]) => String(m).includes(ENV[key]))).toHaveLength(told ? 1 : 0);
    });
});

describe('산출 안내 비율은 마무리 비율을 따라간다', () => {
    const SOFT = 'AGENT_TASK_TOKEN_SOFT_RATIO';
    afterEach(() => { delete process.env[SOFT]; });
    // [마무리 비율, 적은 값, 쓰는 값, 알리는가] — 적지 않은 기본값이 내려가는 것은 알리지 않는다
    it.each<[string, string | undefined, number, boolean]>([
        ['0.5', undefined, 0.45, false], ['0.5', '0.5', 0.45, true], ['0.5', '0.3', 0.3, false],
        ['0.85', undefined, 0.55, false], ['0.85', '0.8', 0.8, false], ['2', '0.95', 0.9, true], ['0.03', undefined, 0, false],
    ])('마무리 %s, 안내 %s → %s', (soft, raw, expected, told) => {
        process.env[SOFT] = soft;
        expect(read('DELIVER_FIRST_RATIO', raw)).toBe(expected);
        expect(warn.mock.calls.filter(([m]) => String(m).includes(ENV.DELIVER_FIRST_RATIO))).toHaveLength(told ? 1 : 0);
    });
});
