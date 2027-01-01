/**
 * 폰 쪽과 중계를 실제 코드끼리 잇는다 — 중계의 모듈을 임시 포트의 HTTP 서버에 붙이고, 폰 화면의 Link·Connection 이
 * 진짜 웹소켓과 진짜 시계로 거기에 붙는다. DB 와 Redis 는 없다.
 *
 * 시험이 대신하는 것: PC(가짜 PC 가 진짜 소켓으로 앉는다. 신원·방·비밀은 벡터의 것), PC 의 키를 확인하는 일, 기기 잠금, 저장,
 * 그리고 브라우저가 붙이는 `Origin` 머리말(node 의 웹소켓은 붙이지 않는다).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { test, type TestContext } from 'node:test';
import { setTimeout as rest } from 'node:timers/promises';
import { WebSocket as PcSocket, WebSocketServer } from 'ws';
import { FRAME_MAX, makeIdentity, type PhoneSession, resume, type ToPhone } from '@/lib/remote';
import { Connection, type Over } from '../../apps/web/app/remote/connection';
import { Link, type State, TIMES } from '../../apps/web/app/remote/link';
import { dial, type RelayLine } from '../../apps/web/app/remote/relay';
import { commandAsk, FakeDesk, FakePasskey, FakeStore, hex } from './remote-desk';
import { realRelay } from './remote-real-relay';

const INPUTS = new Map(readFileSync('tests/web/remote-vectors/inputs.txt', 'utf8').trim().split('\n').map((l) => l.split('=') as [string, string]));
const v = (name: string) => new Uint8Array(Buffer.from(INPUTS.get(name)!, 'hex'));
const [ROOM, NEW_ROOM] = [v('room'), v('next_room')];
const PATH = '/api/remote/ws';

async function until(cond: () => boolean, what: string): Promise<void> {
    const late = performance.now() + 10_000;
    while (!cond()) {
        if (performance.now() > late) assert.fail(`되지 않음: ${what}`);
        await rest(2);
    }
}

async function vectorDesk(): Promise<FakeDesk> {
    const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64url');
    const pub = v('d_id_pub');
    const [x, y] = [b64(pub.slice(1, 33)), b64(pub.slice(33))];
    const key = (more: object, use: KeyUsage) =>
        crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x, y, ...more }, { name: 'ECDSA', namedCurve: 'P-256' }, true, [use]);
    const desk = await FakeDesk.make({ privateKey: await key({ d: b64(v('d_id')) }, 'sign'), publicKey: await key({}, 'verify') });
    desk.publicKey = pub;
    return desk;
}

/** 진짜 소켓으로 중계에 앉는 PC. 맺고 말하는 것은 가짜 PC 가 하고, 여기서는 묶음만 나른다 */
class Seat {
    /** 폰이 떠난 수와, 이 자리가 닫힌 번호 */
    away = 0;
    code = 0;
    private phone: RelayLine | null = null;
    private constructor(private readonly ws: PcSocket) {}

    static async take(base: string, desk: FakeDesk, room: Uint8Array): Promise<Seat> {
        if (!desk.seats.has(hex(room))) desk.seats.set(hex(room), undefined);
        const ws = new PcSocket(`ws://${base}${PATH}`, { headers: { authorization: 'Bearer omk_live_test' } });
        const seat = new Seat(ws);
        ws.on('close', (code) => { seat.code = code; });
        ws.on('message', (data: Buffer) => {
            if (data[1] !== 0x81) return seat.phone!.send(new Uint8Array(data));
            seat.phone?.close();
            seat.phone = null;
            if (data[6] === 0) { seat.away += 1; return; }
            seat.phone = desk.dial(room, { peer: () => undefined, frame: (x) => ws.send(x), closed: (c) => assert.fail(`PC 가 닫음 ${c}`) });
        });
        await new Promise((go, no) => { ws.on('open', go); ws.on('error', no); });
        ws.send(Buffer.from([1, 0x80, 0, 0, 0, 16, ...room]));
        return seat;
    }

    /** 폰의 자리를 비운다 */
    drop = () => this.ws.send(Buffer.from([1, 0x82, 0, 0, 0, 0]));
    leave = () => this.ws.close();
    end = () => this.ws.terminate();
}

let relayCode: ReturnType<typeof realRelay> | null = null;

async function bed(t: TestContext) {
    relayCode ??= realRelay();
    const { attach, setOrigin } = await relayCode;
    const server = createServer();
    /** 폰이 붙으려 한 때. 중계가 거절한 것도 든다 */
    const dials: number[] = [];
    const relay = attach(new WebSocketServer({ server }), true)!;
    server.on('upgrade', (req) => { if (!req.headers.authorization) dials.push(performance.now()); });
    await new Promise<void>((go) => server.listen(0, '127.0.0.1', go));
    const base = `127.0.0.1:${(server.address() as AddressInfo).port}`;
    setOrigin(`http://${base}`);

    /** 폰의 소켓이 닫힌 번호, 닫힌 차례대로 */
    const codes: number[] = [];
    /** 폰이 들은 "상대가 있다(1)·없다(0)" */
    const peers: number[] = [];
    const Real = globalThis.WebSocket;
    t.mock.property(globalThis, 'WebSocket', class extends Real {
        constructor(url: string) {
            super(url, { headers: { origin: `http://${base}` } } as unknown as string[]);
            this.addEventListener('close', (e) => codes.push(e.code));
            this.addEventListener('message', (e) => {
                const data = new Uint8Array(e.data as ArrayBuffer);
                if (data[1] === 0x81) peers.push(data[6]);
            });
        }
    } as unknown as typeof WebSocket);
    Object.defineProperty(globalThis, 'location', { configurable: true, value: { protocol: 'http:', host: base } });

    const desk = await vectorDesk();
    const store = new FakeStore();
    const links: Link[] = [];
    const seats: Seat[] = [];
    t.after(async () => {
        for (const link of links) link.close();
        for (const seat of seats) seat.end();
        await until(() => relay.rooms.size().links === 0, '모두 떠남');
        relay.stop();
        server.closeAllConnections();
        await new Promise((go) => server.close(go));
    });

    const sit = async (room = ROOM) => {
        const seat = await Seat.take(base, desk, room);
        seats.push(seat);
        await until(() => relay.rooms.size().rooms === 1, 'PC 가 앉음');
        return seat;
    };
    const phone = () => {
        const passkey = new FakePasskey();
        const link = new Link({ dial, store, passkey, missing: () => null, host: () => 'omk.example.com' });
        links.push(link);
        const is = (what: string, cond: (s: State) => boolean) => until(() => cond(link.get()), what);
        const at = (name: State['at']) => is(name, (s) => s.at === name);
        const open = () => { const s = link.get(); assert.ok(s.at === 'open', s.at); return s; };
        const step = (name: string) => is(`물음 ${name}`, (s) => s.at === 'open' && s.card?.step === name);
        return { link, passkey, is, at, open, step };
    };
    /** 이미 짝지은 폰이 열려 있다 */
    const linked = async () => {
        const seat = await sit();
        store.keep(await makeIdentity(), desk, ROOM);
        desk.first = desk.ready;
        const p = phone();
        await p.link.open('');
        await p.at('open');
        return { seat, p };
    };
    const heard = (kind: string, n = 1) => until(() => desk.of(kind).length >= n, `${kind} ${n}`);
    return { relay, dials, codes, peers, desk, store, sit, phone, linked, heard };
}
type Bed = Awaited<ReturnType<typeof bed>>;
type Phone = ReturnType<Bed['phone']>;

/** 물음 하나를 그리고, 단추가 열릴 때까지 */
async function draw(b: Bed, p: Phone, id: number, text: string) {
    const before = b.desk.of('drawn').length;
    const said = await b.desk.ask(commandAsk(id, text));
    await p.step('drawing');
    await p.link.drawn(p.open().card!.ask);
    await b.heard('drawn', before + 1);
    b.desk.drew(b.desk.of('drawn')[before], said);
    await p.step('open');
    return said;
}

test('짝짓기 처음부터 끝: QR → 같은 숫자 → 기기 잠금 → 적기 → 새 방에서 이어짐', async (t) => {
    const b = await bed(t);
    const first = await b.sit();
    const p = b.phone();
    await p.link.open(await b.desk.qr(ROOM, v('psk')));
    await p.is('숫자', (s) => s.at === 'pairing' && s.step === 'digits');
    await until(() => b.desk.digits !== '', 'PC 가 맺음');
    const s = p.link.get();
    assert.equal(s.at === 'pairing' && s.digits, b.desk.digits);

    const n = await b.desk.enroll();
    await p.is('등록', (x) => x.at === 'pairing' && x.step === 'enroll');
    await p.link.enroll();
    await b.heard('enrolled');
    b.desk.enrolled(b.desk.of('enrolled')[0], n);
    await b.desk.paired(NEW_ROOM);
    await b.heard('paired_ok');
    assert.equal(hex(b.store.pair!.room), hex(NEW_ROOM));
    await until(() => first.away === 1, '폰이 첫 방을 떠남');

    // 폰이 먼저 새 방을 찾는다. 아직 없으면 4404 이고, 짝은 그대로 둔 채 다시 찾는다
    await until(() => b.codes.includes(4404), '새 방이 아직 없음');
    assert.equal(p.link.get().at, 'pairing');
    b.desk.first = b.desk.ready;
    await b.sit(NEW_ROOM);
    await until(() => first.code === 4409, '앞의 방이 닫힘');
    await p.at('open');
    assert.ok(p.open().isNew);
    assert.deepEqual(b.desk.dialed, [hex(ROOM), hex(NEW_ROOM)]);
});

test('물음: 그리고 DRAWN, 답, RESULT 가 중계를 거쳐 오간다. 허락과 거절', async (t) => {
    const b = await bed(t);
    const { p } = await b.linked();
    const ls = await draw(b, p, 1, 'ls');
    await p.link.approve();
    await b.heard('approve');
    await b.desk.approved(b.desk.of('approve')[0], ls);
    assert.equal(p.open().card!.step, 'sent');
    await b.desk.result(ls, true);
    await p.is('결과', (s) => s.at === 'open' && s.note?.how === 'allowed' && s.card === null);

    const rm = await draw(b, p, 2, 'rm x');
    await p.link.deny();
    await b.heard('deny');
    assert.equal(b.desk.of('deny')[0].n, hex(rm.n));
    await b.desk.result(rm, true);
    await p.is('결과', (s) => s.at === 'open' && s.note?.how === 'denied' && s.card === null);
});

test('잠김 → 풀기, 그리고 다시 이으면 다시 잠긴 채다', async (t) => {
    const b = await bed(t);
    const { seat, p } = await b.linked();
    await b.desk.ask(commandAsk(1, 'rm x'));
    await p.step('drawing');
    const locked = async () => {
        const n = await b.desk.locked();
        await p.is('잠김', (s) => s.at === 'locked' && s.step === 'ask');
        return n;
    };
    const n = await locked();
    assert.ok(!JSON.stringify(p.link.get()).includes('rm x'));
    await p.link.unlock();
    await b.heard('unlock');
    b.desk.unlocked(b.desk.of('unlock')[0], n);
    await b.desk.ready();
    await p.at('open');
    assert.equal(p.open().card, null);

    // 이번에는 잠긴 채로 맞는다
    let again: Uint8Array | null = null;
    b.desk.first = async () => { again = await b.desk.locked(); };
    seat.leave();
    await p.at('off');
    await b.sit();
    await p.is('다시 잠김', (s) => s.at === 'locked' && s.step === 'ask');
    await p.link.unlock();
    await b.heard('unlock', 2);
    b.desk.unlocked(b.desk.of('unlock')[1], again!);
});

test('PC 가 떠나면 대화를 놓고, 방이 없는 동안 물러나다가, 돌아오면 새로 맺는다', async (t) => {
    const b = await bed(t);
    const { seat, p } = await b.linked();
    const was = hex(b.desk.conn);
    await draw(b, p, 1, 'ls');
    await p.link.approve(); // 결과를 듣지 못한다
    await b.heard('approve');
    seat.leave();
    await p.is('끊김', (s) => s.at === 'off' && s.why === 'lost' && s.note?.how === 'unsure');
    await until(() => b.dials.length === 3, '두 번 다시 붙음');
    await until(() => b.codes.length === 3, '둘 다 닫힘');
    assert.deepEqual(b.codes, [4404, 4404, 4404]);
    assert.deepEqual(b.peers, [1, 0]); // 닫히기 전에 PC 가 떠났다고 듣는다
    const [, one, two] = b.dials;
    assert.ok(two - one >= TIMES.RETRY_FIRST * 2, `${two - one}ms`);
    await b.sit();
    await p.at('open');
    assert.notEqual(hex(b.desk.conn), was);
});

test('자리를 잃으면(4409) 저절로 다시 붙지 않는다. 새 폰이 앉은 때와 PC 가 비운 때', async (t) => {
    const b = await bed(t);
    const { seat, p } = await b.linked();
    const other = b.phone();
    await other.link.open('');
    await p.is('자리를 잃음', (s) => s.at === 'off' && s.why === 'elsewhere');
    await other.at('open');
    await draw(b, other, 1, 'ls');
    seat.drop();
    await other.is('자리를 비움', (s) => s.at === 'off' && s.why === 'elsewhere');
    await until(() => b.codes.length === 2, '둘 다 닫힘');
    assert.deepEqual(b.codes, [4409, 4409]);
    await rest(TIMES.RETRY_FIRST * 2.5);
    assert.equal(b.dials.length, 2);
    p.link.wake(); // 화면이 다시 보여도
    await rest(50);
    assert.equal(b.dials.length, 2);
    p.link.retry(); // 사람이 누르면
    await p.at('open');
});

test('묶음의 크기: 64KB 앞뒤와 상한까지 두 방향으로 그대로 가고, 많아도 차례를 지킨다', async (t) => {
    const b = await bed(t);
    await b.sit();
    b.store.keep(await makeIdentity(), b.desk, ROOM);
    const { identity, desk } = b.store.pair!;
    const said: ToPhone[] = [];
    const over: Over[] = [];
    let session: PhoneSession | null = null;
    const line = new Connection(dial, ROOM, () => resume(ROOM, desk, identity), {
        linked: (s) => { session = s; }, said: (m) => { said.push(m); }, over: (o) => { over.push(o); },
    });
    t.after(() => line.close());
    await until(() => session !== null && hex(b.desk.conn) === hex(session.conn), '맺음');
    await b.desk.ready();
    await until(() => said.length === 1, 'READY'); // 그 전에는 말할 수 없다

    // 묶음 = 앞머리 6 + 잠근 것(종류 1 + 글) + 표 16
    const textOf = (size: number) => JSON.stringify('가'.repeat(5) + 'x'.repeat(size - 6 - 1 - 16 - 2 - 15));
    const sizes = [65_535, 65_536, 65_537, 65_535 + 16, FRAME_MAX];
    for (const size of sizes) {
        await b.desk.json(textOf(size));
        await line.tell({ kind: 'json', text: textOf(size) }, () => true);
    }
    for (let i = 0; i < 60; i++) {
        void line.tell({ kind: 'json', text: `${i}` }, () => true);
        await b.desk.json(`${i}`);
    }
    const wanted = [...sizes.map((size) => JSON.parse(textOf(size)) as unknown), ...Array.from({ length: 60 }, (_, i) => i)];
    await until(() => over.length > 0 || (said.length === 1 + wanted.length && b.desk.heard.length === wanted.length), '모두 옴');
    assert.deepEqual(over, []);
    assert.ok(said.slice(1).every((m, i) => m.kind === 'json' && m.value === wanted[i]));
    assert.ok(b.desk.heard.every((h, i) => h.json === wanted[i]));
});

test('붙기 전의 거절(429)은 1006 으로만 알고, 간격을 늘려 물러나다가 받아 주면 이어진다', async (t) => {
    const b = await bed(t);
    const { seat, p } = await b.linked();
    while (b.relay.rooms.admitPhone('127.0.0.1')); // 이 주소의 1분 30번을 다 쓴다
    seat.leave();
    await p.at('off');
    await b.sit();
    await until(() => b.dials.length === 4, '세 번 거절됨');
    await until(() => b.codes.length === 4, '셋 다 닫힘');
    assert.deepEqual(b.codes.slice(1), [1006, 1006, 1006]);
    const s = p.link.get();
    assert.ok(s.at === 'off' && s.why === 'lost');
    const gaps = b.dials.slice(1).map((at, i, all) => at - (all[i - 1] ?? at)).slice(1);
    assert.ok(gaps[0] >= TIMES.RETRY_FIRST * 2 && gaps[1] >= TIMES.RETRY_FIRST * 4, gaps.join());
    assert.equal(b.relay.rooms.size().links, 1); // PC 뿐이다
    (b.relay.rooms as unknown as { phonesFrom: Map<string, number[]> }).phonesFrom.clear(); // 1분이 지났다
    p.link.wake();
    await p.at('open');
});
