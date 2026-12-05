/**
 * WS 일일 채팅 한도 — checkChatRateLimit 은 안내 문구가 아니라 넘은 한도를 돌려준다(2026-12-05).
 * 문구는 WS 핸들러가 오류 안내 언어로 고른다(ws-chat-notice-language.test.ts). DB 는 빈 결과로 막는다.
 */
jest.mock('../data/models/unified-database', () => ({ getPool: () => ({ query: async () => ({ rows: [] }) }) }));
jest.mock('../data/user-manager', () => ({ isAdminRole: (r: string) => r === 'admin' }));

type Limiter = typeof import('../middlewares/chat-rate-limiter');

/** 한도는 모듈을 읽을 때 env 에서 정해진다 — 손님 한도를 주고 새로 읽는다 */
function loadWithGuestLimit(limit: number): Limiter {
    const saved = process.env.CHAT_DAILY_LIMIT_GUEST;
    process.env.CHAT_DAILY_LIMIT_GUEST = String(limit);
    let mod: Limiter | undefined;
    jest.isolateModules(() => { mod = require('../middlewares/chat-rate-limiter') as Limiter; });
    if (saved === undefined) delete process.env.CHAT_DAILY_LIMIT_GUEST;
    else process.env.CHAT_DAILY_LIMIT_GUEST = saved;
    return mod!;
}

it('한도 안에서는 null, 넘으면 { limit } — 문구를 돌려주지 않는다', async () => {
    const { checkChatRateLimit } = loadWithGuestLimit(2);
    const call = () => checkChatRateLimit(null, 'guest', undefined, '203.0.113.7');
    expect(await call()).toBeNull();
    expect(await call()).toBeNull();
    expect(await call()).toEqual({ limit: 2 });
    expect(await checkChatRateLimit(null, 'guest', undefined, '203.0.113.8')).toBeNull(); // 다른 손님은 따로 센다
});

it('관리자는 한도가 없다', async () => {
    const { checkChatRateLimit } = loadWithGuestLimit(1);
    for (let i = 0; i < 3; i++) expect(await checkChatRateLimit('admin-1', 'admin')).toBeNull();
});
