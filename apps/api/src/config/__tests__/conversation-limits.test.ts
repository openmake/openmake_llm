/** 대화 조회 한도 — 환경값이 수가 아니어도 NaN 이 조회의 LIMIT 으로 가지 않는다 */
const limitsWith = (raw: string | undefined): Record<string, number> => {
    const before = { ...process.env };
    for (const key of ['SESSION_LIST_MAX', 'SESSION_LIST_DEFAULT', 'MESSAGES_MAX', 'MAX_PINNED_PER_USER']) {
        if (raw === undefined) delete process.env[`CONVERSATION_${key}`]; else process.env[`CONVERSATION_${key}`] = raw;
    }
    try {
        let limits!: Record<string, number>;
        jest.isolateModules(() => { limits = require('../runtime-limits').CONVERSATION_LIMITS; });
        return { ...limits };
    } finally {
        process.env = before;
    }
};
const LIST_DEFAULTS = { SESSION_LIST_MAX: 200, SESSION_LIST_DEFAULT: 50, MESSAGES_MAX: 1000, MAX_PINNED_PER_USER: 10 };

it.each([undefined, '', ' ', 'abc', '-3', 'NaN', 'Infinity'])('%p 이면 기본값', (raw) => {
    const limits = limitsWith(raw);
    expect(limits).toMatchObject(LIST_DEFAULTS);
    expect(Object.values(limits).every(Number.isInteger)).toBe(true);
});

it.each([['120', 120], ['0', 0]])('%s 은 그대로 쓴다(0 은 끄는 값)', (raw, value) => {
    expect(limitsWith(raw)).toMatchObject({ SESSION_LIST_MAX: value, MAX_PINNED_PER_USER: value });
});
