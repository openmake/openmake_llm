/**
 * 원격 화면 중계의 방 — 자리, 나르기, 상한, 남는 것(가짜 시계, 소켓 없음)
 */
const mockLog = { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() };
jest.mock('../../utils/logger', () => ({ createLogger: () => mockLog }));

import { createHash } from 'crypto';
import { REMOTE_RELAY as LIMITS, RELAY_CLOSE } from '../../config/remote-relay';
import { Rooms, type Desk, type Link, type Wire } from '../rooms';

const ROOM = Buffer.alloc(16, 7);
const OTHER_ROOM = Buffer.alloc(16, 8);
const HERE = Buffer.from([1, 0x81, 0, 0, 0, 1, 1]);
const AWAY = Buffer.from([1, 0x81, 0, 0, 0, 1, 0]);

function pack(kind: number, body: Buffer = Buffer.alloc(0)): Buffer {
    const head = Buffer.from([1, kind, 0, 0, 0, 0]);
    head.writeUInt32BE(body.length, 2);
    return Buffer.concat([head, body]);
}
const join = (room: Buffer = ROOM) => pack(0x80, room);

class FakeWire implements Wire {
    sent: Buffer[] = [];
    /** 닫힌 번호. 'cut' 은 알리지 않고 끊은 것 */
    ended: (number | 'cut')[] = [];
    pings = 0;
    waiting = 0;
    send(frame: Buffer): void { this.sent.push(frame); }
    close(code: number): void { this.ended.push(code); }
    cut(): void { this.ended.push('cut'); }
    ping(): void { this.pings++; }
    pending(): number { return this.waiting; }
}

let rooms: Rooms;
const desk = (userId = 'u1', apiKeyId = 'k1', expiresAtMs: number | null = null): Desk => ({ userId, apiKeyId, expiresAtMs });

function enter(who: Desk | null, room: Buffer | null = ROOM): { wire: FakeWire; link: Link; say: (data: Buffer, binary?: boolean) => void } {
    const wire = new FakeWire();
    const link = rooms.add(wire, who);
    const say = (data: Buffer, binary = true) => rooms.receive(link, data, binary);
    if (room) say(join(room));
    return { wire, link, say };
}
/** PC 와 폰을 앉히고 붙는 동안 온 것을 비운다 */
function pair() {
    const pc = enter(desk());
    const phone = enter(null);
    pc.wire.sent = [];
    phone.wire.sent = [];
    return { pc, phone };
}
const nothingLeft = { links: 0, rooms: 0, users: 0, addresses: 0, networks: 0, ticking: false };

beforeEach(() => {
    jest.useFakeTimers();
    jest.clearAllMocks();
    rooms = new Rooms();
});
afterEach(() => {
    rooms.endAll();
    expect(rooms.size()).toEqual(nothingLeft);
    expect(jest.getTimerCount()).toBe(0);
    jest.useRealTimers();
});

describe('자리', () => {
    it('폰이 앉으면 둘 다 상대가 있음을 안다', () => {
        const pc = enter(desk());
        expect(pc.wire.sent).toEqual([]);
        const phone = enter(null);
        expect(pc.wire.sent).toEqual([HERE]);
        expect(phone.wire.sent).toEqual([HERE]);
    });

    it('닫기로 한 연결은 다시 앉지 못한다', () => {
        const { pc, phone } = pair();
        phone.say(pack(0x05));
        phone.say(join());
        expect(phone.wire.ended).toEqual([RELAY_CLOSE.BAD_FRAME]);
        expect(pc.wire.sent).toEqual([AWAY]);
        expect(rooms.size().links).toBe(1);
    });

    it('없는 방과 끝난 방에 같은 답을 준다', () => {
        const never = enter(null, OTHER_ROOM);
        const pc = enter(desk());
        const wrong = enter(null, OTHER_ROOM);
        rooms.left(pc.link);
        const ended = enter(null);
        for (const { wire } of [never, wrong, ended]) {
            expect(wire.ended).toEqual([RELAY_CLOSE.NO_ROOM]);
            expect(wire.sent).toEqual([]);
        }
    });

    it('새 폰이 앉으면 앞 폰을 닫고, PC 는 떠남과 앉음을 차례로 안다', () => {
        const { pc, phone } = pair();
        const next = enter(null);
        expect(phone.wire.ended).toEqual([RELAY_CLOSE.SEAT_LOST]);
        expect(pc.wire.sent).toEqual([AWAY, HERE]);
        // 앞 폰의 늦은 글과 닫힘은 새 폰의 자리에 닿지 않는다
        phone.say(pack(0x01));
        rooms.left(phone.link);
        expect(pc.wire.sent).toEqual([AWAY, HERE]);
        pc.say(pack(0x02));
        expect(next.wire.sent).toEqual([HERE, pack(0x02)]);
    });

    it('폰이 떠나면 PC 는 남고, PC 가 떠나면 방과 폰이 끝난다', () => {
        const { pc, phone } = pair();
        rooms.left(phone.link);
        expect(pc.wire.sent).toEqual([AWAY]);
        expect(pc.wire.ended).toEqual([]);
        const next = enter(null);
        next.wire.sent = [];
        rooms.left(pc.link);
        expect(next.wire.sent).toEqual([AWAY]);
        expect(next.wire.ended).toEqual([RELAY_CLOSE.NO_ROOM]);
        expect(rooms.size()).toMatchObject({ links: 0, rooms: 0, users: 0 });
    });

    it('다른 계정이 쓰는 방에는 PC 로 붙지 못하고, 그 방은 그대로다', () => {
        const { pc, phone } = pair();
        const other = enter(desk('u2', 'k2'));
        expect(other.wire.ended).toEqual([RELAY_CLOSE.ROOM_TAKEN]);
        phone.say(pack(0x01));
        expect(pc.wire.sent).toEqual([pack(0x01)]);
    });

    it('거절된 PC 가 쓰던 자기 방도 그대로다', () => {
        const own = enter(desk('u2', 'k2'), OTHER_ROOM);
        pair();
        enter(desk('u2', 'k2'));
        expect(own.wire.ended).toEqual([]);
        expect(rooms.size().rooms).toBe(2);
    });

    it.each([['같은 방', ROOM], ['다른 방', OTHER_ROOM]])('같은 사용자의 PC 가 %s으로 다시 붙으면 앞의 방을 닫는다', (_name, room) => {
        const { pc, phone } = pair();
        const again = enter(desk(), room);
        expect(pc.wire.ended).toEqual([RELAY_CLOSE.SEAT_LOST]);
        expect(phone.wire.ended).toEqual([RELAY_CLOSE.NO_ROOM]);
        expect(again.wire.ended).toEqual([]);
        rooms.left(pc.link); // 앞 소켓의 늦은 닫힘
        expect(rooms.size()).toMatchObject({ links: 1, rooms: 1, users: 1 });
        enter(null, room);
        expect(again.wire.sent).toEqual([HERE]);
    });

    it('PC 만 폰 자리를 비울 수 있다', () => {
        const { pc, phone } = pair();
        pc.say(pack(0x82));
        expect(phone.wire.ended).toEqual([RELAY_CLOSE.SEAT_LOST]);
        expect(pc.wire.sent).toEqual([AWAY]);
        pc.say(pack(0x82)); // 빈 자리를 비우는 것은 아무 일도 아니다
        expect(pc.wire.ended).toEqual([]);
        const next = enter(null);
        next.say(pack(0x82));
        expect(next.wire.ended).toEqual([RELAY_CLOSE.BAD_FRAME]);
    });
});

describe('나르기', () => {
    it('끝에서 끝으로 가는 종류를 그대로, 받은 차례대로 넘긴다', () => {
        const { pc, phone } = pair();
        const frames = [0x01, 0x02, 0x03, 0x04, 0x10].map((kind, i) => pack(kind, Buffer.from([i, 0xff])));
        for (const f of frames) { phone.say(f); pc.say(f); }
        expect(pc.wire.sent).toEqual(frames);
        expect(phone.wire.sent).toEqual(frames);
    });

    it('상대가 없으면 쌓지 않고 버린다', () => {
        const pc = enter(desk());
        pc.say(pack(0x02));
        expect(pc.wire.sent).toEqual([AWAY]);
        expect(enter(null).wire.sent).toEqual([HERE]);
    });

    const wrongLength = pack(0x01, Buffer.alloc(3));
    wrongLength.writeUInt32BE(4, 2);
    const wrongVersion = pack(0x01);
    wrongVersion[0] = 2;
    it.each<[string, Buffer, boolean]>([
        ['텍스트 프레임', pack(0x01), false],
        ['모르는 종류', pack(0x05), true],
        ['중계의 종류', pack(0x81, Buffer.from([1])), true],
        ['두 번째 JOIN', join(), true],
        ['다른 판', wrongVersion, true],
        ['길이가 다른 묶음', wrongLength, true],
        ['앞머리보다 짧은 묶음', Buffer.from([1, 1, 0]), true],
        ['빈 글', Buffer.alloc(0), true],
        ['몸통이 있는 DROP', pack(0x82, Buffer.alloc(1)), true],
    ])('%s 은 넘기지 않고 끊는다', (_name, data, binary) => {
        for (const side of ['pc', 'phone'] as const) {
            const both = pair();
            both[side].say(data, binary);
            expect(both[side].wire.ended).toEqual([RELAY_CLOSE.BAD_FRAME]);
            expect(both[side === 'pc' ? 'phone' : 'pc'].wire.sent).toEqual([AWAY]);
            rooms.endAll();
        }
    });

    it.each<[string, Buffer]>([
        ['나르는 묶음', pack(0x01)], ['DROP', pack(0x82)], ['짧은 방', join(Buffer.alloc(15))], ['긴 방', join(Buffer.alloc(17))],
    ])('첫 묶음이 %s 이면 끊는다', (_name, first) => {
        for (const who of [desk(), null]) {
            const { wire, say } = enter(who, null);
            say(first);
            expect(wire.ended).toEqual([RELAY_CLOSE.BAD_FRAME]);
        }
        expect(rooms.size().rooms).toBe(0);
    });
});

describe('상한', () => {
    it('묶음의 크기', () => {
        const { pc, phone } = pair();
        const most = pack(0x10, Buffer.alloc(LIMITS.MAX_FRAME_BYTES - 6));
        phone.say(most);
        expect(pc.wire.sent).toEqual([most]);
        phone.say(pack(0x10, Buffer.alloc(LIMITS.MAX_FRAME_BYTES - 5)));
        expect(phone.wire.ended).toEqual([4413]);
    });

    it('10초에 100개 — 어느 10초를 잘라도', () => {
        const { pc, phone } = pair();
        phone.say(pack(0x01));
        jest.advanceTimersByTime(9_000);
        for (let i = 0; i < 99; i++) phone.say(pack(0x10));
        jest.advanceTimersByTime(1_000); // 첫 묶음만 창을 벗어난다
        phone.say(pack(0x10));
        expect(phone.wire.ended).toEqual([]);
        phone.say(pack(0x10));
        expect(phone.wire.ended).toEqual([4429]);
        expect(pc.wire.sent.filter((f) => f[1] !== 0x81)).toHaveLength(101);
        expect(pc.wire.ended).toEqual([]);
    });

    it('10초에 8MB', () => {
        const { pc } = pair();
        const big = pack(0x10, Buffer.alloc(LIMITS.MAX_FRAME_BYTES - 6));
        for (let i = 0; i < 32; i++) pc.say(big);
        expect(pc.wire.ended).toEqual([]);
        pc.say(pack(0x10));
        expect(pc.wire.ended).toEqual([4429]);
    });

    it('두 방향은 따로 세고, 폰의 방향은 폰이 바뀌어도 이어서 센다', () => {
        const { pc, phone } = pair();
        for (let i = 0; i < 100; i++) { pc.say(pack(0x10)); phone.say(pack(0x10)); }
        expect([...pc.wire.ended, ...phone.wire.ended]).toEqual([]);
        const next = enter(null);
        next.say(pack(0x01));
        expect(next.wire.ended).toEqual([4429]);
    });

    it('받는 쪽에 밀린 것이 4MB 를 넘게 되면 받는 쪽을 끊는다', () => {
        const { pc, phone } = pair();
        phone.wire.waiting = LIMITS.MAX_PENDING_BYTES - 6;
        pc.say(pack(0x10));
        expect(phone.wire.ended).toEqual([]);
        phone.wire.waiting += 1;
        pc.say(pack(0x10));
        expect(phone.wire.ended).toEqual(['cut']);
        expect(pc.wire.sent).toEqual([AWAY]);
        expect(pc.wire.ended).toEqual([]);
    });

    it('PEER 도 밀린 것에 든다', () => {
        // 폰이 없는 방에 보낸 PC 에 돌려주는 것
        const alone = enter(desk());
        alone.wire.waiting = LIMITS.MAX_PENDING_BYTES - 7;
        alone.say(pack(0x01));
        expect([alone.wire.sent, alone.wire.ended]).toEqual([[AWAY], []]);
        alone.wire.waiting += 1;
        alone.say(pack(0x01));
        expect([alone.wire.sent.length, alone.wire.ended]).toEqual([1, ['cut']]);
        expect(rooms.size()).toMatchObject({ links: 0, rooms: 0 });

        // 폰이 앉을 때 PC 가 밀려 있으면 방이 끝나고 그 폰은 없는 방에 온 것이다
        const full = enter(desk());
        full.wire.waiting = LIMITS.MAX_PENDING_BYTES;
        const late = enter(null);
        expect([full.wire.ended, late.wire.ended]).toEqual([['cut'], [RELAY_CLOSE.NO_ROOM]]);
        expect(rooms.size()).toMatchObject({ links: 0, rooms: 0 });

        // 앞 폰이 떠났다고 알리다 PC 가 끊겨도 같다
        const { pc, phone } = pair();
        pc.wire.waiting = LIMITS.MAX_PENDING_BYTES;
        const next = enter(null);
        expect(phone.wire.ended).toEqual([RELAY_CLOSE.SEAT_LOST]);
        expect([pc.wire.sent, pc.wire.ended]).toEqual([[], ['cut']]);
        expect([next.wire.sent, next.wire.ended]).toEqual([[], [RELAY_CLOSE.NO_ROOM]]);
        expect(rooms.size()).toMatchObject({ links: 0, rooms: 0 });
    });

    it('PC 가 떠났다는 것을 밀린 폰에 알리지 못하면 끊는다. 한 번만 끝난다', () => {
        const { pc, phone } = pair();
        phone.wire.waiting = LIMITS.MAX_PENDING_BYTES;
        rooms.left(pc.link);
        expect([phone.wire.sent, phone.wire.ended]).toEqual([[], ['cut']]);
        expect(rooms.size()).toMatchObject({ links: 0, rooms: 0 });
    });

    it('밀린 것이 PC 쪽이면 방이 끝난다', () => {
        const { pc, phone } = pair();
        pc.wire.waiting = LIMITS.MAX_PENDING_BYTES;
        phone.say(pack(0x01));
        expect(pc.wire.ended).toEqual(['cut']);
        expect(phone.wire.ended).toEqual([RELAY_CLOSE.NO_ROOM]);
    });

    it('붙은 뒤 5초 안에 JOIN 이 없으면 끊는다', () => {
        const waiting = [enter(desk(), null), enter(null, null)];
        jest.advanceTimersByTime(4_999);
        for (const { wire } of waiting) expect(wire.ended).toEqual([]);
        jest.advanceTimersByTime(1);
        for (const { wire } of waiting) expect(wire.ended).toEqual([RELAY_CLOSE.TOO_LATE]);
    });

    it('폰이 JOIN 뒤 10초 안에 첫 묶음을 보내지 않으면 끊는다', () => {
        const pc = enter(desk());
        const quiet = enter(null);
        jest.advanceTimersByTime(9_999);
        expect(quiet.wire.ended).toEqual([]);
        jest.advanceTimersByTime(1);
        expect(quiet.wire.ended).toEqual([RELAY_CLOSE.TOO_LATE]);
        const talking = enter(null);
        talking.say(pack(0x01));
        jest.advanceTimersByTime(10_000);
        expect(talking.wire.ended).toEqual([]);
        expect(pc.wire.ended).toEqual([]);
    });

    it('한 주소에서 1분에 30번, 주소마다 따로', () => {
        for (let i = 0; i < 30; i++) expect(rooms.admitPhone('192.0.2.1')).toBe(true);
        expect(rooms.admitPhone('192.0.2.1')).toBe(false);
        expect(rooms.admitPhone('192.0.2.2')).toBe(true);
        jest.advanceTimersByTime(60_000);
        expect(rooms.admitPhone('192.0.2.1')).toBe(true);
    });

    it('마지막으로 붙은 지 1분이 지난 주소만 잊는다', () => {
        rooms.admitPhone('192.0.2.1');
        jest.advanceTimersByTime(10_000);
        rooms.admitPhone('192.0.2.2');
        jest.advanceTimersByTime(25_000);
        rooms.admitPhone('192.0.2.1');
        jest.advanceTimersByTime(36_000);
        rooms.admitPhone('192.0.2.3');
        expect(rooms.size().addresses).toBe(2);
    });

    it('한 묶음에서 1분에 120번. 그 안의 주소가 달라도 함께 센다', () => {
        const from = (i: number, network = 'n1') => rooms.admitPhone(`${network}-${i}`, network);
        for (let i = 0; i < 60; i++) expect(from(i)).toBe(true);
        jest.advanceTimersByTime(40_000);
        for (let i = 0; i < 60; i++) expect(from(i)).toBe(true);
        expect(from(0)).toBe(false);
        expect(from(99)).toBe(false);
        expect(rooms.size()).toMatchObject({ addresses: 60, networks: 1 }); // 거절한 것은 적지 않는다
        expect(from(0, 'n2')).toBe(true);
        jest.advanceTimersByTime(20_000); // 앞의 60번만 지났다
        for (let i = 60; i < 120; i++) expect(from(i)).toBe(true);
        expect(from(120)).toBe(false);
        jest.advanceTimersByTime(60_000);
        expect(from(0, 'n3')).toBe(true);
        expect(rooms.size()).toMatchObject({ addresses: 1, networks: 1 });
    });

    it('기록하는 주소는 10,000개까지. 가득 차면 새 주소를 받지 않고, 세던 주소는 잊지 않는다', () => {
        expect(rooms.admitPhone('192.0.2.9')).toBe(true); // 치우는 주기가 여기서 시작한다
        jest.advanceTimersByTime(5_000);
        for (let i = 0; i < 30; i++) expect(rooms.admitPhone('192.0.2.1')).toBe(true);
        expect(rooms.admitPhone('192.0.2.2')).toBe(true);
        jest.advanceTimersByTime(15_000);
        for (let i = 0; i < 9_997; i++) expect(rooms.admitPhone(`addr-${i}`)).toBe(true);
        expect(rooms.size().addresses).toBe(10_000);
        for (let i = 0; i < 50; i++) expect(rooms.admitPhone(`new-${i}`)).toBe(false);
        expect(rooms.admitPhone('192.0.2.1')).toBe(false); // 30번을 그대로 기억한다
        expect(rooms.admitPhone('192.0.2.2')).toBe(true); // 세던 주소는 가득 차 있어도 붙는다
        expect(rooms.size().addresses).toBe(10_000);
        // 지난 기록은 지운다. 주기를 기다리지 않는다
        jest.advanceTimersByTime(40_000);
        expect(rooms.admitPhone('new-0')).toBe(true); // 192.0.2.9 의 자리
        jest.advanceTimersByTime(4_999);
        expect(rooms.admitPhone('new-1')).toBe(false);
        jest.advanceTimersByTime(1);
        expect(rooms.admitPhone('new-1')).toBe(true); // 192.0.2.1 의 자리
        expect(rooms.admitPhone('new-2')).toBe(false);
        expect(rooms.size().addresses).toBe(10_000);
    });
});

describe('끝나는 때', () => {
    it('키나 계정이 끝나면 그 PC 의 방만 닫는다', () => {
        const { pc, phone } = pair();
        const other = enter(desk('u2', 'k2'), OTHER_ROOM);
        rooms.endKey('k1');
        expect(pc.wire.ended).toEqual([RELAY_CLOSE.REVOKED]);
        expect(phone.wire.ended).toEqual([RELAY_CLOSE.NO_ROOM]);
        expect(other.wire.ended).toEqual([]);
        rooms.endUser('u2');
        expect(other.wire.ended).toEqual([RELAY_CLOSE.REVOKED]);
    });

    it('아직 앉지 않은 PC 도 닫는다', () => {
        const { wire } = enter(desk(), null);
        rooms.endKey('k1');
        expect(wire.ended).toEqual([RELAY_CLOSE.REVOKED]);
    });

    it('키의 만료 시각이 지나면 닫고, 바뀐 시각을 따른다', () => {
        const soon = enter(desk('u1', 'k1', Date.now() + 1_000));
        const kept = enter(desk('u2', 'k2', Date.now() + 1_000), OTHER_ROOM);
        rooms.setKeyExpiry('k2', null);
        jest.advanceTimersByTime(LIMITS.TICK_MS);
        expect(soon.wire.ended).toEqual([RELAY_CLOSE.REVOKED]);
        expect(kept.wire.ended).toEqual([]);
    });

    it.each(['pc', 'phone'] as const)('만료된 뒤에 온 것은 다음 살핌을 기다리지 않고 막는다: %s 가 보낸 것', (from) => {
        const sides = { pc: enter(desk('u1', 'k1', Date.now() + 1_000)), phone: enter(null) };
        sides.phone.say(pack(0x01));
        sides.pc.say(pack(0x02));
        const sent = [sides.pc.wire.sent.length, sides.phone.wire.sent.length];
        jest.advanceTimersByTime(1_000);
        expect([sides.pc.wire.ended, sides.phone.wire.ended]).toEqual([[], []]);
        sides[from].say(pack(0x10));
        expect([sides.pc.wire.ended, sides.phone.wire.ended]).toEqual([[RELAY_CLOSE.REVOKED], [RELAY_CLOSE.NO_ROOM]]);
        expect(sides.pc.wire.sent).toHaveLength(sent[0]);
        expect(sides.phone.wire.sent.slice(sent[1])).toEqual([AWAY]);
        // JOIN 도 마찬가지다
        const late = enter(desk('u1', 'k1', Date.now()));
        expect(late.wire.ended).toEqual([RELAY_CLOSE.REVOKED]);
        expect(rooms.size()).toMatchObject({ links: 0, rooms: 0 });
    });

    it('살아 있는지 물은 것에 답하지 않으면 끊는다', () => {
        const { pc, phone } = pair();
        phone.say(pack(0x01));
        jest.advanceTimersByTime(LIMITS.TICK_MS);
        expect([pc.wire.pings, phone.wire.pings]).toEqual([1, 1]);
        pc.link.alive = true;
        jest.advanceTimersByTime(LIMITS.TICK_MS);
        expect(phone.wire.ended).toEqual(['cut']);
        expect(pc.wire.ended).toEqual([]);
    });

    it('서버가 내려가면 둘 다 같은 번호로 닫는다', () => {
        const { pc, phone } = pair();
        rooms.endAll();
        expect(pc.wire.ended).toEqual([RELAY_CLOSE.SHUTDOWN]);
        expect(phone.wire.ended).toEqual([RELAY_CLOSE.SHUTDOWN]);
    });

    it('모두 떠나면 방도 타이머도 주소의 기록도 남지 않는다', () => {
        expect(jest.getTimerCount()).toBe(0);
        rooms.admitPhone('192.0.2.1');
        const { pc, phone } = pair();
        rooms.left(phone.link);
        rooms.left(pc.link);
        expect(rooms.size()).toMatchObject({ links: 0, rooms: 0, users: 0, addresses: 1 });
        jest.advanceTimersByTime(3 * LIMITS.TICK_MS);
        expect(rooms.size()).toEqual(nothingLeft);
        expect(jest.getTimerCount()).toBe(0);
    });
});

it('로그에는 사용자와 방의 요약과 크기만 있다', () => {
    const { pc, phone } = pair();
    const secret = Buffer.from('sealed-body');
    phone.say(pack(0x10, secret));
    rooms.left(pc.link);
    const text = JSON.stringify(Object.values(mockLog).flatMap((f) => f.mock.calls));
    const digest = createHash('sha256').update(ROOM).digest('hex');
    expect(text).toContain(`userId=u1, room=${digest.slice(0, 8)}`);
    expect(text).toContain(`fromPhone=${6 + secret.length}`);
    expect(text).not.toContain(digest.slice(0, 9));
    for (const form of ['hex', 'base64', 'latin1'] as const) {
        expect(text).not.toContain(ROOM.toString(form));
        expect(text).not.toContain(secret.toString(form));
    }
});
