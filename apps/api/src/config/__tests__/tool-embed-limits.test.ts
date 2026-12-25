/**
 * 도구 임베딩 채우기의 한도는 환경값이 이상해도 사라지지 않는다 — NaN 이 들어가면 동시 수는 영영 기다리고 캐시는 끝없이 는다.
 */
const EMBED_LIMIT_DEFAULTS = {
    DYNAMIC_TOOLS_EMBED_CACHE_MAX_TOOLS: 4000,
    DYNAMIC_TOOLS_EMBED_BATCH_TIMEOUT_MS: 30_000,
    DYNAMIC_TOOLS_EMBED_FILL_CONCURRENCY: 2,
    DYNAMIC_TOOLS_EMBED_FILL_DAILY_CALLS: 40,
    DYNAMIC_TOOLS_EMBED_FILL_GAP_MS: 1000,
} as const;
type Key = keyof typeof EMBED_LIMIT_DEFAULTS;

/** 새 키를 모두 raw 로 두고 설정을 다시 읽는다 */
function load(raw: string | undefined): Record<Key, number> {
    const before = { ...process.env };
    for (const key of Object.keys(EMBED_LIMIT_DEFAULTS)) {
        if (raw === undefined) delete process.env[`AGENT_TASK_${key}`]; else process.env[`AGENT_TASK_${key}`] = raw;
    }
    try {
        let limits!: Record<Key, number>;
        jest.isolateModules(() => { limits = (require('../runtime-limits') as { AGENT_TASK_LIMITS: Record<Key, number> }).AGENT_TASK_LIMITS; });
        return Object.fromEntries((Object.keys(EMBED_LIMIT_DEFAULTS) as Key[]).map((k) => [k, limits[k]])) as Record<Key, number>;
    } finally {
        process.env = before;
    }
}

it.each([undefined, '', ' ', 'abc', '10개', '0', '0.5', '-3', 'Infinity', 'NaN'])('%p 이면 기본값', (raw) => {
    expect(load(raw)).toEqual(EMBED_LIMIT_DEFAULTS);
});

it('1 이상의 수는 그대로(소수는 내림) 쓴다', () => {
    expect(new Set(Object.values(load('7')))).toEqual(new Set([7]));
    expect(new Set(Object.values(load('7.9')))).toEqual(new Set([7]));
});
