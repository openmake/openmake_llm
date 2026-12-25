/**
 * 작업 토큰 예산의 환경 변수 — 잘못된 값(음수·NaN·범위 밖)은 기본값으로 읽는다. 상한이 조용히 없어지거나 예산이 늘지 않게.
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

describe.each<[keyof typeof ENV, number, [string, number][]]>([
    ['CACHED_TOKEN_WEIGHT', 0.1, [['0', 0], ['0.25', 0.25], ['1', 1], ['1.5', 0.1], ['-0.1', 0.1]]],
    ['ACTUAL_TOKEN_CEILING_RATIO', 3, [['0', 3], ['0.5', 3], ['1', 1], ['5', 5], ['-2', 3], ['Infinity', 3]]],
    ['DELIVER_FIRST_RATIO', 0.55, [['0', 0], ['0.4', 0.4], ['1', 0.55], ['1.5', 0.55], ['-0.1', 0.55]]],
])('%s', (key, fallback, cases) => {
    it.each<[string | undefined, number]>([[undefined, fallback], ['', fallback], ['NaN', fallback], ['많이', fallback], ...cases])('%s → %s', (value, expected) => {
        expect(read(key, value)).toBe(expected);
    });
});
