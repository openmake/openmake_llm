/**
 * 폰 화면의 상태(apps/web/app/remote/link.ts) — 가짜 중계·PC·패스키·시계로 짝짓기부터 허락까지.
 * 물음의 대본은 openmake_code 의 crates/omk-link/tests/link.rs 와 같다(ls 를 허락, rm x 를 거절, 이른 답, 사라진 물음, 수만 아는 물음).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { type TestContext } from 'node:test';
import { makeIdentity, type PhoneSession, resume } from '@/lib/remote';
import { Connection, type Over } from '../../apps/web/app/remote/connection';
import { ASKS_MOST, Link, type State, TIMES } from '../../apps/web/app/remote/link';
import type { RelayEvents } from '../../apps/web/app/remote/relay';
import { join, KEEP, readTalk, type Talk } from '../../apps/web/app/remote/talk';
import { commandAsk, FakeDesk, FakePasskey, FakeStore, fill, hex } from './remote-desk';

const ROOM = fill(16, 7);
const NEW_ROOM = fill(16, 8);
type Open = Extract<State, { at: 'open' }>;

/** 도는 암호 일의 수. 얼마나 걸릴지는 기계마다 다르므로 횟수나 시간으로 어림하지 않는다 */
let working = 0;
const { subtle } = globalThis.crypto;
for (const name of ['digest', 'encrypt', 'decrypt', 'sign', 'verify', 'importKey', 'exportKey', 'generateKey', 'deriveBits', 'deriveKey'] as const) {
    const real = (subtle[name] as (...args: unknown[]) => Promise<unknown>).bind(subtle);
    Object.defineProperty(subtle, name, {
        value: (...args: unknown[]) => {
            working += 1;
            return real(...args).finally(() => { working -= 1; });
        },
    });
}

const turn = () => new Promise<void>((go) => setImmediate(go));
/** 시계는 멈춘 채 암호 일만 돈다. 10초는 진짜 시간이다 */
async function until(cond: () => boolean, what: string): Promise<void> {
    const late = performance.now() + 10_000;
    while (!cond()) {
        if (performance.now() > late) assert.fail(`되지 않음: ${what}`);
        await turn();
    }
}
/** 아무 일도 없을 것을 볼 때. 도는 암호 일이 모두 끝나고 그 뒤의 일까지 돈 다음이다 */
const quiet = async () => { for (let i = 0; i < 60; i++) { await turn(); if (working > 0) i = 0; } };

async function bed(t: TestContext) {
    t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
    const desk = await FakeDesk.make();
    const passkey = new FakePasskey();
    const store = new FakeStore();
    const env = { missing: null as 'browser' | 'address' | null };
    const link = new Link({ dial: desk.dial, store, passkey, missing: () => env.missing, host: () => 'omk.example.com' });
    t.after(() => link.close());
    const seen: State[] = [];
    link.subscribe(() => seen.push(link.get()));
    const at = (name: State['at']) => until(() => link.get().at === name, name);
    const open = () => { const s = link.get(); assert.equal(s.at, 'open'); return s as Open; };
    const pass = (ms: number) => t.mock.timers.tick(ms);
    const step = (name: string) => until(() => { const s = link.get(); return s.at === 'open' && s.card?.step === name; }, `물음 ${name}`);
    const heard = (kind: string, n = 1) => until(() => desk.of(kind).length >= n, `${kind} ${n}`);
    /** 화면에 있는(사라졌으면 마지막에 있던) 카드의 단추를 누른다 */
    const press = (how: 'approve' | 'deny') => {
        const ask = [...seen, link.get()].flatMap((s) => (s.at === 'open' && s.card ? s.card.ask : [])).at(-1);
        assert.ok(ask, '단추가 있던 적이 없다');
        return link[how](ask);
    };
    return { desk, passkey, store, env, link, seen, at, open, pass, step, heard, press };
}
type Bed = Awaited<ReturnType<typeof bed>>;

/** 이미 짝지은 폰이 열려 있다 */
async function linked(t: TestContext): Promise<Bed> {
    const b = await bed(t);
    b.store.keep(await makeIdentity(), b.desk, ROOM);
    b.desk.first = b.desk.ready;
    await b.link.open('');
    await b.at('open');
    return b;
}
/** 물음을 그리고 단추가 열릴 때까지 */
async function draw(b: Bed, n: number): Promise<void> {
    await b.link.drawn(b.open().card!.ask, () => true);
    await b.heard('drawn', n);
    b.pass(TIMES.ARM);
    await b.step('open');
}
const pairing = (b: Bed, step: string) => until(() => { const s = b.link.get(); return s.at === 'pairing' && s.step === step; }, step);

test('예시: PC 의 글을 모두 그대로 읽고, 폰의 글은 적어 둔 것과 같다', () => {
    const lines = readFileSync('tests/web/remote-talk/from-desk.jsonl', 'utf8').trimEnd().split('\n');
    const all = lines.map((l) => {
        const value: unknown = JSON.parse(l);
        assert.deepEqual(readTalk(value), value);
        return readTalk(value)!;
    });
    assert.deepEqual([...new Set(all.map((m) => m.type))], ['now', 'changed', 'chat']);
    const talks = all.flatMap((m) => (m.type === 'chat' && m.chat ? [m.chat] : []));
    const whole = talks.reduce<Talk | null>(join, null)!;
    assert.deepEqual(whole.blocks.map((b) => b.id), [1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11]);
    assert.deepEqual([whole.seq, whole.state, whole.canStop], [12, 'idle', false]);
});

test('모르는 꼴: 바깥이 다르면 읽지 않고, 조각 하나가 다르면 그 조각만 PC 에서 보게 한다', () => {
    const now = { type: 'now', session: null, asks: [], deskOnly: [], untold: 0 };
    for (const bad of [null, 3, [], {}, { type: 'later' }, { type: 'constructor' }, { ...now, asks: ['1'] }, { ...now, untold: undefined },
        { ...now, deskOnly: [{ id: 1 }] }, { ...now, asks: [1, 2], deskOnly: [{ id: 2, title: 'x' }] }, { ...now, asks: [1, 1] },
        { ...now, deskOnly: [{ id: 1, title: 'x' }, { id: 1, title: 'y' }] }, { type: 'changed' }, { type: 'chat', session: 's' }]) assert.equal(readTalk(bad), null, JSON.stringify(bad));
    const chat = (block: object) => {
        const got = readTalk({ type: 'chat', session: 's', chat: { seq: 1, from: 1, state: 'idle', title: null, changedFiles: 0, canStop: false, blocks: [block] } });
        return got?.type === 'chat' ? got.chat!.blocks[0] : got;
    };
    for (const odd of [{ kind: 'picture' }, { kind: 'toString' }, { kind: 'question', text: 3 }, { kind: 'note', text: 'x' },
        { kind: 'answer', open: false, parts: [{ t: 'html', text: '<b>' }] }, { kind: 'answer', open: false, parts: [{ t: 'p', runs: [{ s: 1 }] }] }]) {
        assert.deepEqual(chat({ id: 4, ...odd }), { kind: 'long', id: 4 }, JSON.stringify(odd));
    }
    assert.equal(chat({ kind: 'note', text: 'x', depth: 0 }), null); // 번호가 없다
});

test('짝짓기: 숫자 → 기기 잠금 → 적기 → 새 방에서 받아들여진 뒤에야 짝지었다고 한다', async (t) => {
    const b = await bed(t);
    await b.link.open(await b.desk.qr(ROOM, fill(32, 3)));
    await pairing(b, 'digits');
    await until(() => b.desk.digits !== '', 'PC 가 맺음');
    const s = b.link.get();
    assert.equal(s.at === 'pairing' && s.digits, b.desk.digits);
    await quiet();
    assert.deepEqual(b.desk.heard, []); // 숫자가 맞기 전에는 아무것도 보내지 않는다

    const n = await b.desk.enroll();
    await pairing(b, 'enroll');
    assert.equal(b.passkey.hosts.length, 0); // 사람이 눌러야 부른다
    b.passkey.mode = 'no';
    await b.link.enroll();
    const missed = b.link.get();
    assert.ok(missed.at === 'pairing' && missed.step === 'enroll' && missed.isMissed);
    b.passkey.mode = 'ok';
    await b.link.enroll();
    await b.heard('enrolled');
    b.desk.enrolled(b.desk.of('enrolled')[0], n);
    assert.equal(b.passkey.hosts[0], 'omk.example.com');
    assert.equal(b.store.pair, null);

    // 새 방은 조금 뒤에 생긴다
    await b.desk.paired(NEW_ROOM);
    await until(() => b.desk.dialed.length === 2, '새 방');
    await b.heard('paired_ok');
    assert.equal(hex(b.store.pair!.room), hex(NEW_ROOM));
    assert.equal(hex(b.store.pair!.desk), hex(b.desk.publicKey));
    await quiet();
    b.desk.seats.set(hex(NEW_ROOM), undefined);
    b.desk.first = null;
    b.desk.digits = '';
    b.pass(TIMES.NEW_ROOM_EVERY);
    await until(() => b.desk.digits !== '', '새 방에서 맺음');
    assert.equal(b.desk.dialed.length, 3);
    await quiet();
    assert.equal(b.link.get().at, 'pairing'); // 맺었지만 PC 의 말을 듣지 못했다
    await b.desk.ready();
    await b.at('open');
    assert.equal(b.open().isNew, true);
    assert.equal(b.seen.filter((x) => x.at === 'open').length, 1);
    b.link.seen();
    assert.equal(b.open().isNew, false);
});

test('짝짓기: 새 방이 30초까지 없으면 적은 것을 지우고 짝을 다시 짓게 한다', async (t) => {
    const b = await bed(t);
    await b.link.open(await b.desk.qr(ROOM, fill(32, 3)));
    await pairing(b, 'digits');
    await until(() => b.desk.digits !== '', 'PC 가 맺음');
    await b.desk.enroll();
    await pairing(b, 'enroll');
    await b.link.enroll();
    await b.heard('enrolled');
    await b.desk.paired(NEW_ROOM);
    for (let n = 2; b.link.get().at !== 'repair'; n++) {
        await until(() => b.desk.dialed.length === n || b.link.get().at === 'repair', `${n}번째`);
        await quiet();
        b.pass(TIMES.NEW_ROOM_EVERY);
        assert.ok(n < 30);
    }
    assert.deepEqual(b.link.get(), { at: 'repair', why: 'gone' });
    await until(() => b.store.pair === null, '지움');
    assert.ok(b.desk.dialed.length * 2 <= 30, `${b.desk.dialed.length}번 붙음`); // 짝짓기를 잇달아 두 번 해도 중계가 받는다
});

/** 새 방의 값을 받아 적는 데까지 */
async function newRoom(b: Bed): Promise<void> {
    b.desk.digits = '';
    await b.link.open(await b.desk.qr(ROOM, fill(32, 3)));
    await pairing(b, 'digits');
    await until(() => b.desk.digits !== '', 'PC 가 맺음');
    await b.desk.enroll();
    await pairing(b, 'enroll');
    await b.link.enroll();
    await b.heard('enrolled', b.desk.of('enrolled').length + 1);
    await b.desk.paired(NEW_ROOM);
}

test('짝짓기: 새 방을 기다리는 동안에도 자리를 잃거나 거절되면 다시 붙지 않고, 짝은 그대로 둔다', async (t) => {
    for (const [code, why] of [[4409, 'elsewhere'], [4403, 'refused'], [1008, 'refused']] as const) {
        await t.test(`${code}`, async (t) => {
            const b = await bed(t);
            b.desk.seats.set(hex(NEW_ROOM), undefined);
            await newRoom(b);
            await until(() => b.desk.dialed.length === 2, '새 방');
            await quiet();
            b.desk.drop(code);
            await b.at('off');
            assert.deepEqual(b.link.get(), { at: 'off', why, note: null });
            b.pass(TIMES.NEW_ROOM + TIMES.RETRY_MOST * 4);
            await quiet();
            assert.equal(b.desk.dialed.length, 2);
            assert.equal(hex(b.store.pair!.room), hex(NEW_ROOM));
        });
    }
});

test('짝짓기: PC 가 자리를 떴다는 말(PEER 0)은 방이 없다는 말이 아니다. 짝을 지우지 않는다', async (t) => {
    const b = await bed(t);
    b.desk.seats.set(hex(NEW_ROOM), undefined);
    await newRoom(b);
    for (let n = 2; b.link.get().at === 'pairing'; n++) {
        await until(() => b.desk.dialed.length === n, `${n}번째`);
        await quiet();
        b.desk.leave();
        await quiet();
        b.pass(TIMES.NEW_ROOM_EVERY);
        assert.ok(n < 30);
    }
    const s = b.link.get();
    assert.ok(s.at === 'off' && s.why === 'lost', s.at);
    assert.equal(hex(b.store.pair!.room), hex(NEW_ROOM));
});

test('짝짓기: 2분은 맺은 때부터 새 방을 받을 때까지, 30초는 그 뒤 적을 때까지다', async (t) => {
    const b = await bed(t);
    b.desk.isSeatless = true;
    await b.link.open(await b.desk.qr(ROOM, fill(32, 3)));
    await quiet();
    b.pass(14_000);
    b.desk.sit();
    await pairing(b, 'digits');
    await until(() => b.desk.digits !== '', 'PC 가 맺음');
    b.pass(TIMES.PAIR - 1);
    await pairing(b, 'digits');
    b.pass(1);
    assert.deepEqual(b.link.get(), { at: 'failed', why: 'late' });

    b.desk.isSeatless = false;
    for (const isLate of [false, true]) {
        let done = () => undefined as void;
        b.store.slow = new Promise((go) => { done = go; });
        await newRoom(b);
        const before = b.desk.of('paired_ok').length;
        await quiet();
        b.pass(TIMES.SAVE - 1);
        await pairing(b, 'saving');
        if (isLate) b.pass(1);
        done();
        await quiet();
        if (isLate) {
            // 늦게 적힌 것은 PC 에 없는 짝이다. 말하지도 남기지도 않는다
            assert.deepEqual(b.link.get(), { at: 'failed', why: 'late' });
            assert.deepEqual([b.desk.of('paired_ok').length, b.store.pair], [before, null]);
            // 늦은 뒤에 적지 못했다는 답이 와도 까닭은 그대로다
            b.store.slow = new Promise((go) => { done = go; });
            await newRoom(b);
            await quiet();
            b.pass(TIMES.SAVE);
            b.store.isBroken = true;
            done();
            await quiet();
            assert.deepEqual(b.link.get(), { at: 'failed', why: 'late' });
        } else {
            assert.equal(b.desk.of('paired_ok').length, before + 1);
            assert.equal(hex(b.store.pair!.room), hex(NEW_ROOM));
        }
    }
});

test('대화: 쥐는 수와 글자를 넘으면 오래된 조각부터 놓고, 놓았다는 것을 안다', () => {
    const note = (id: number, text = 'x') => ({ kind: 'note' as const, id, text, depth: 0 });
    const talk = (from: number, blocks: Talk['blocks']): Talk =>
        ({ seq: 1, from, state: 'running', title: null, changedFiles: 0, canStop: true, blocks });
    const ids = (t: Talk) => [t.blocks.length, t.blocks[0]?.id, t.blocks.at(-1)?.id];
    const many = (from: number, n: number, text?: string) => Array.from({ length: n }, (_, i) => note(from + i, text));
    const full = join(null, talk(1, many(1, KEEP.BLOCKS)));
    assert.deepEqual([ids(full), full.cut], [[KEEP.BLOCKS, 1, KEEP.BLOCKS], null]);
    const over = join(full, talk(KEEP.BLOCKS + 1, many(KEEP.BLOCKS + 1, 3)));
    assert.deepEqual([ids(over), over.cut], [[KEEP.BLOCKS, 4, KEEP.BLOCKS + 3], 3]);
    const more = join(over, talk(KEEP.BLOCKS + 3, many(KEEP.BLOCKS + 3, 1)));
    assert.deepEqual([ids(more), more.cut], [[KEEP.BLOCKS, 4, KEEP.BLOCKS + 3], 3]);
    const again = join(more, talk(1, many(1, 5)));
    assert.deepEqual([ids(again), again.cut], [[5, 1, 5], null]); // 처음부터 다시 받았다

    const wide = 'x'.repeat(KEEP.CHARS / 4);
    const long = join(join(null, talk(1, many(1, 3, wide))), talk(4, many(4, 2, wide)));
    assert.deepEqual([ids(long), long.cut], [[3, 3, 5], 2]);
});

/** 답이 온 뒤 이만큼 지나 끊는다. 앞의 것은 한 박자씩, 뒤의 것은 암호 일이 도는 동안이다 */
const GAPS = [...Array.from({ length: 12 }, (_, i) => async () => { for (let k = 0; k < i; k++) await null; }),
    ...Array.from({ length: 6 }, (_, i) => async () => { for (let k = 0; k <= i; k++) await turn(); })];

test('틈: 기기 잠금의 답이 돌아오는 사이 어느 때에 떠나도, 떠난 뒤에는 아무것도 바꾸지 않는다', async (t) => {
    const b = await linked(t);
    for (const gap of GAPS) {
        await b.link.open('');
        await b.at('open');
        await b.desk.locked();
        await until(() => { const s = b.link.get(); return s.at === 'locked' && s.step === 'ask'; }, '잠김');
        b.passkey.mode = 'wait';
        const going = b.link.unlock();
        b.passkey.release();
        await gap();
        b.link.close();
        const { length } = b.seen;
        await going;
        await quiet();
        assert.equal(b.seen.length, length);
    }
    b.desk.first = null;
    for (const gap of GAPS) {
        b.passkey.mode = 'ok';
        b.desk.digits = '';
        await b.link.open(await b.desk.qr(ROOM, fill(32, 3)));
        await pairing(b, 'digits');
        await until(() => b.desk.digits !== '', 'PC 가 맺음');
        await b.desk.enroll();
        await pairing(b, 'enroll');
        b.passkey.mode = 'wait';
        const going = b.link.enroll();
        b.passkey.release();
        await gap();
        b.link.close();
        const { length } = b.seen;
        await going;
        await quiet();
        assert.equal(b.seen.length, length);
    }
});

test('틈: 확인의 답이 돌아오는 사이 어느 때에 그 물음이 사라져도, 다음 물음을 답한 것으로 하지 않는다', async (t) => {
    const b = await linked(t);
    let gone = 0;
    for (const gap of GAPS.slice(0, 12)) {
        b.desk.heard.length = 0;
        await b.link.open('');
        await b.at('open');
        await b.desk.ask(commandAsk(1, 'ls'));
        await b.desk.ask(commandAsk(2, 'rm x'));
        await until(() => b.open().more === 1, '둘');
        await draw(b, 1);
        b.passkey.mode = 'wait';
        const going = b.press('approve');
        b.passkey.release();
        await gap();
        // 보내기로 한 뒤에는 PC 의 말이 그 보냄 뒤에 줄을 선다
        if (b.open().card!.step !== 'checking') {
            await going;
            continue;
        }
        gone += 1;
        (b.link as unknown as { heardNow(now: object): void }).heardNow({ type: 'now', session: null, asks: [2], deskOnly: [], untold: 0 });
        await going;
        await quiet();
        assert.deepEqual([b.open().card!.ask.id, b.open().card!.step], [2, 'drawing']);
        assert.deepEqual([b.open().note, b.desk.of('approve')], [null, []]);
    }
    assert.ok(gone > 1);
});

test('틈: 푸는 사이에 끝낸 연결의 말은 전하지 않는다', async () => {
    for (let n = 0; n < 8; n++) {
        let on!: RelayEvents;
        let open!: (m: object) => void;
        const said: unknown[] = [];
        const session = { hear: () => new Promise((go) => { open = go; }), close: () => undefined };
        const waiting = { hello: new Uint8Array(1), finish: async () => ({ auth: new Uint8Array(1), session }), close: () => undefined };
        let isLinked = false;
        const c = new Connection((_, events) => { on = events; return { send: () => undefined, close: () => undefined }; }, ROOM,
            async () => waiting as never, { linked: () => { isLinked = true; }, said: (m) => void said.push(m), over: () => undefined });
        on.peer(true);
        on.frame(new Uint8Array(1));
        on.frame(new Uint8Array(1));
        await until(() => isLinked, '맺음');
        on.frame(new Uint8Array(1));
        await turn();
        open({ kind: 'ready' });
        for (let k = 0; k < n; k++) await null;
        const before = said.length;
        c.close();
        await turn();
        assert.equal(said.length, before);
    }
});

test('틈: 적은 뒤 적었다고 말하기 전 어느 때에 떠나도, PC 가 듣지 못한 짝은 남기지 않는다', async (t) => {
    const b = await bed(t);
    const seen = new Set<boolean>();
    for (const gap of GAPS) {
        let done = () => undefined as void;
        b.store.pair = null;
        b.store.slow = new Promise((go) => { done = go; });
        await newRoom(b);
        await quiet();
        const before = b.desk.of('paired_ok').length;
        done();
        await gap();
        b.link.close();
        await quiet();
        const isHeard = b.desk.of('paired_ok').length > before;
        assert.equal(b.store.pair !== null, isHeard);
        seen.add(isHeard);
    }
    assert.ok(seen.has(false));
});

test('맺기: 다루는 것보다 빨리 쌓인 묶음이 상한을 넘으면 끝낸다. 다룬 것은 세지 않는다', async () => {
    const big = new Uint8Array(262_144);
    const made = () => {
        let on!: RelayEvents;
        const over: Over[] = [];
        void new Connection((_, events) => { on = events; return { send: () => undefined, close: () => undefined }; }, ROOM,
            () => new Promise(() => undefined), { linked: () => undefined, said: () => undefined, over: (o) => over.push(o) });
        return { on, over };
    };
    // 맺기를 기다리는 동안 뒤의 것은 모두 줄에 있다
    const a = made();
    a.on.peer(true);
    for (let i = 0; i < 31; i++) a.on.frame(big);
    assert.deepEqual(a.over, []);
    a.on.frame(big);
    assert.deepEqual(a.over, [{ why: 'broken' }]);
    const small = made();
    small.on.peer(true);
    for (let i = 0; i < 8_191; i++) small.on.peer(true);
    assert.deepEqual(small.over, []);
    small.on.peer(true);
    assert.deepEqual(small.over, [{ why: 'broken' }]);
});

test('짝짓기: 읽지 못하는 QR, 잠금 없는 폰, 늦음, 다른 PC, 적지 못함은 짝짓지 않는다', async (t) => {
    const b = await bed(t);
    await b.link.open('omk1.x');
    assert.deepEqual(b.link.get(), { at: 'failed', why: 'qr' });
    b.passkey.ready = false;
    const qr = await b.desk.qr(ROOM, fill(32, 3));
    await b.link.open(qr);
    assert.deepEqual(b.link.get(), { at: 'unsupported', why: 'lock' });
    assert.deepEqual(b.desk.dialed, []); // QR 을 쓰지 않았다
    b.passkey.ready = true;

    await b.link.open(qr);
    await pairing(b, 'digits');
    await until(() => b.desk.digits !== '', 'PC 가 맺음'); // 늦게 끝나 뒤의 시도와 섞이지 않게
    b.pass(TIMES.PAIR);
    assert.deepEqual(b.link.get(), { at: 'failed', why: 'late' });
    assert.equal(b.desk.closes.length, 1);

    const right = b.desk.publicKey;
    b.desk.publicKey = (await FakeDesk.make()).publicKey;
    const other = await b.desk.qr(ROOM, fill(32, 3));
    b.desk.publicKey = right;
    await b.link.open(other);
    await b.at('failed');
    assert.deepEqual(b.link.get(), { at: 'failed', why: 'other' });

    b.desk.digits = '';
    await b.link.open(await b.desk.qr(ROOM, fill(32, 3)));
    await pairing(b, 'digits');
    await until(() => b.desk.digits !== '', 'PC 가 맺음');
    await b.desk.enroll();
    await pairing(b, 'enroll');
    await b.link.enroll();
    await b.heard('enrolled');
    b.store.isBroken = true;
    await b.desk.paired(NEW_ROOM);
    await b.at('failed');
    assert.equal(b.desk.of('paired_ok').length, 0);
});

test('여는 곳: 받쳐 주지 않으면 붙지 않고, 적어 둔 짝이 없으면 다시 짓게 한다', async (t) => {
    const b = await bed(t);
    b.env.missing = 'browser';
    await b.link.open('');
    assert.deepEqual(b.link.get(), { at: 'unsupported', why: 'browser' });
    b.env.missing = null;
    await b.link.open('');
    assert.deepEqual(b.link.get(), { at: 'repair', why: 'nokey' });
    b.store.isBroken = true;
    await b.link.open('');
    assert.deepEqual(b.link.get(), { at: 'unsupported', why: 'store' });
    assert.deepEqual(b.desk.dialed, []);
});

test('물음(같은 대본): ls 를 허락하고 rm x 를 거절한다. 그리기 전·답을 듣기 전에는 그렇다고 하지 않는다', async (t) => {
    const b = await linked(t);
    const ls = await b.desk.ask(commandAsk(1, 'ls'));
    await b.step('drawing');
    await quiet();
    assert.deepEqual(b.desk.of('drawn'), []); // 화면이 그렸다고 할 때까지
    await b.press('approve');
    await b.press('deny');
    assert.deepEqual(b.desk.heard, []);

    await b.link.drawn(b.open().card!.ask, () => true);
    await b.heard('drawn');
    b.desk.drew(b.desk.of('drawn')[0], ls);
    b.pass(TIMES.ARM - 1);
    await b.press('approve');
    assert.equal(b.open().card!.step, 'armed');
    assert.equal(b.passkey.signals.length, 0);
    b.pass(1);
    assert.equal(b.open().card!.step, 'open');
    await b.press('approve');
    await b.heard('approve');
    await b.desk.approved(b.desk.of('approve')[0], ls);
    await quiet();
    assert.equal(b.open().card!.step, 'sent');
    assert.ok(!b.seen.some((s) => s.at === 'open' && s.note)); // RESULT 전에는 허락되었다고 하지 않는다
    await b.desk.result(ls, true);
    await until(() => b.open().note !== null, '결과');
    assert.deepEqual([b.open().note, b.open().card], [{ how: 'allowed', title: '명령을 돌리려고 합니다', isCommand: true }, null]);

    const rm = await b.desk.ask(commandAsk(2, 'rm x'));
    await b.step('drawing');
    assert.equal(b.open().note, null);
    await draw(b, 2);
    await b.press('deny');
    await b.heard('deny');
    assert.deepEqual([b.desk.of('deny')[0].id, b.desk.of('deny')[0].n], [2, hex(rm.n)]);
    await b.desk.result(rm, true);
    await until(() => b.open().note !== null, '결과');
    assert.equal(b.open().note!.how, 'denied');
});

test('물음(같은 대본): 받지 않은 답 뒤에 다시 낸 물음은 처음부터 그리고 다시 센다', async (t) => {
    const b = await linked(t);
    const first = await b.desk.ask(commandAsk(1, 'ls'));
    await b.step('drawing');
    await draw(b, 1);
    await b.press('approve');
    await b.heard('approve');
    await b.desk.result(first, false);
    await b.step('refused');
    assert.equal(b.open().note, null);
    const again = await b.desk.ask(commandAsk(1, 'ls'));
    await b.step('drawing');
    await draw(b, 2);
    b.desk.drew(b.desk.of('drawn')[1], again);
    // 앞 물음의 늦은 결과는 이 물음의 것이 아니다
    await b.press('approve');
    await b.heard('approve', 2);
    await b.desk.result(first, true);
    await quiet();
    assert.equal(b.open().card!.step, 'sent');
    await b.desk.approved(b.desk.of('approve')[1], again);
    await b.desk.result(again, true);
    await until(() => b.open().note?.how === 'allowed', '결과');
});

test('물음(같은 대본): 사라진 물음은 바로 닫고, 가리지 못한 물음은 수만 안다', async (t) => {
    const b = await linked(t);
    await b.desk.ask(commandAsk(1, 'ls'));
    await b.desk.now({ asks: [1], untold: 2, deskOnly: [{ id: 5, title: '고르세요' }] });
    await until(() => b.open().now !== null, 'now');
    assert.equal(b.open().card!.ask.id, 1);
    assert.deepEqual([b.open().now!.untold, b.open().now!.deskOnly.length], [2, 1]);
    await b.desk.now({ asks: [] });
    await until(() => b.open().card === null, '닫힘');
    assert.equal(b.open().note, null);
});

test('물음: 한 물음을 폰에서도 답하고 PC 에서만 답한다는 목록이 오면 카드를 닫고 잇지 않는다', async (t) => {
    const b = await linked(t);
    await b.desk.ask(commandAsk(1, 'ls'));
    await b.step('drawing');
    await draw(b, 1);
    await b.desk.now({ asks: [1], deskOnly: [{ id: 1, title: '고르세요' }] });
    await until(() => b.link.get().at !== 'open', '끊김');
    await b.press('approve');
    await quiet();
    assert.equal(b.desk.of('approve').length, 0);
});

test('물음: 샌드박스가 꺼졌다는 명령은 카드가 되지 않는다. 그렸다는 말도 허락도 나가지 않고, 켜진 것이 오면 그것은 된다', async (t) => {
    const b = await linked(t);
    const command = { text: 'ls', notes: [], skill: null, folder: '/w', sandboxNote: '' };
    const off = await b.desk.ask(commandAsk(1, 'ls', { command: { ...command, sandbox: false } } as never));
    await until(() => b.open().unreadable === 1, 'PC 에서 볼 것');
    assert.equal(b.open().card, null);
    await b.link.drawn(off, () => true);
    b.pass(TIMES.ARM);
    await b.link.approve(off);
    await quiet();
    assert.deepEqual([b.desk.of('drawn').length, b.desk.of('approve').length], [0, 0]);
    // 열려 있던 카드도 꺼졌다는 것으로 다시 오면 닫힌다
    await b.desk.ask(commandAsk(1, 'ls'));
    await b.step('drawing');
    await draw(b, 1);
    await b.desk.ask(commandAsk(1, 'ls', { command: { ...command, sandbox: false } } as never));
    await until(() => b.open().card === null, '닫힘');
    await b.press('approve');
    await quiet();
    assert.equal(b.desk.of('approve').length, 0);
});

test('물음: PC 에서만 답한다고 들은 번호로 온 물음은 답하지 못하고, 다음 목록이 맞게 오면 처음부터 그린다', async (t) => {
    const b = await linked(t);
    const list = (asks: number[], desk: number[]) => b.desk.json(JSON.stringify(
        { type: 'now', session: null, asks, deskOnly: desk.map((id) => ({ id, title: `물음 ${id}` })), untold: 0 }));
    const isHeld = () => { const s = b.open(); return !s.card && s.more === 0 && s.unreadable === 0; };
    await list([], [1]);
    await until(() => b.open().now?.deskOnly.length === 1, 'PC 에서만');
    const ask = await b.desk.ask(commandAsk(1, 'ls'));
    await quiet();
    assert.ok(isHeld()); // PC 에서만 답하는 것으로만 보인다
    assert.equal(await b.link.drawn(ask, () => true), false);
    await b.link.approve(ask);
    await b.link.deny(ask);
    await quiet();
    assert.deepEqual([b.desk.heard, b.passkey.signals.length], [[], 0]);

    // 다른 물음은 그대로 답한다. 쥔 것은 세지 않는다
    await b.desk.ask(commandAsk(2, 'ls'));
    await b.step('drawing');
    assert.deepEqual([b.open().card!.ask.id, b.open().more], [2, 0]);

    // 폰에서 답할 것이라고 다시 들으면 그린 뒤에야 단추가 열린다
    await list([1], []);
    await until(() => b.open().card?.ask.id === 1, '다시 물음');
    assert.equal(b.open().card!.step, 'drawing');
    await b.press('approve');
    assert.deepEqual(b.desk.heard, []);
    await draw(b, 1);
    await b.press('approve');
    await b.heard('approve');

    // PC 에서만 답한다는 목록이 이어지면 쥔 것도 버린다
    await list([], [3]);
    await until(() => b.open().now?.deskOnly[0]?.id === 3, '또 PC 에서만');
    await b.desk.ask(commandAsk(3, 'ls'));
    await quiet();
    await list([], [3]);
    await list([], []);
    await until(() => b.open().now?.deskOnly.length === 0, '빈 목록');
    assert.ok(isHeld());
});

for (const how of ['쥐고 있던 물음이 답할 것이 되어도', '읽지 못하던 물음이 읽히는 것으로 다시 와도'] as const) {
    test(`물음: ${how} 보이던 물음이 자리를 지켜, 하던 확인과 보낸 답이 끝까지 간다`, async (t) => {
        const b = await linked(t);
        const isHeld = how.startsWith('쥐고');
        const list = (asks: number[], desk: number[]) => b.desk.json(JSON.stringify(
            { type: 'now', session: null, asks, deskOnly: desk.map((id) => ({ id, title: `물음 ${id}` })), untold: 0 }));
        const off = { text: 'ls', notes: [], skill: null, folder: '/w', sandboxNote: '', sandbox: false };
        // 앞선 물음(a)은 아직 답할 수 없고, 뒤에 온 물음(b)을 그 단계까지 다룬 다음 a 가 답할 것이 된다
        for (const [round, stage] of (['drawing', 'armed', 'open', 'checking', 'sent'] as const).entries()) {
            const [first, second] = [round * 2 + 1, round * 2 + 2];
            if (isHeld) await list([], [first]);
            await b.desk.ask(commandAsk(first, 'ls', isHeld ? {} : { command: off } as never));
            await quiet();
            assert.equal(b.open().card, null, stage);
            const told = await b.desk.ask(commandAsk(second, 'ls'));
            await b.step('drawing');
            const { ask } = b.open().card!;
            const [drawn, approved] = [b.desk.of('drawn').length, b.desk.of('approve').length];
            const isShown = (step: string, more = 1) => assert.deepEqual([b.open().card?.ask.id, b.open().card?.step, b.open().more], [second, step, more], stage);
            const release = async () => {
                const was = b.open().card!.step;
                if (isHeld) await list([first, second], []);
                else await b.desk.ask(commandAsk(first, 'ls'));
                await until(() => b.open().more === 1, `${stage}: 둘 다 답할 것`);
                await quiet();
                isShown(was);
            };
            if (stage === 'drawing') await release();
            await b.link.drawn(ask, () => true);
            await b.heard('drawn', drawn + 1);
            if (stage === 'armed') await release();
            b.pass(TIMES.ARM);
            await b.step('open');
            if (stage === 'open') await release();
            b.passkey.mode = 'wait';
            const pressed = b.link.approve(ask);
            await b.step('checking');
            if (stage === 'checking') await release();
            assert.equal(b.passkey.signals.at(-1)!.aborted, false);
            b.passkey.release();
            await pressed;
            await b.heard('approve', approved + 1);
            if (stage === 'sent') await release();
            isShown('sent');
            await b.desk.approved(b.desk.of('approve').at(-1)!, told);
            await b.desk.result(told, true);
            // 답이 끝난 뒤에야 앞선 물음이 올라오고, 처음부터 그린다
            await until(() => b.open().card?.ask.id === first, `${stage}: 앞선 물음`);
            assert.deepEqual([b.open().card!.step, b.open().more, b.open().note?.how], ['drawing', 0, 'allowed'], stage);
            await list([], []);
            await until(() => b.open().card === null, `${stage}: 비움`);
        }
    });
}

test('물음: 확인하는 사이 앞선 물음이 답할 것이 되었다가 사라져도, 그만둔 단추를 다시 누를 수 있다', async (t) => {
    const b = await linked(t);
    const list = (asks: number[], desk: number[]) => b.desk.json(JSON.stringify(
        { type: 'now', session: null, asks, deskOnly: desk.map((id) => ({ id, title: `물음 ${id}` })), untold: 0 }));
    await list([], [1]);
    await b.desk.ask(commandAsk(1, 'ls'));
    await b.desk.ask(commandAsk(2, 'ls'));
    await b.step('drawing');
    const { ask } = b.open().card!;
    await draw(b, 1);
    b.passkey.mode = 'wait';
    const pressed = b.link.approve(ask);
    await b.step('checking');
    await list([1, 2], []);
    await until(() => b.open().more === 1, '둘 다 답할 것');
    b.passkey.mode = 'no';
    b.passkey.release();
    await pressed;
    await list([2], []);
    await until(() => b.open().more === 0, '앞선 것이 사라짐');
    assert.deepEqual([b.open().card!.ask.id, b.open().card!.step], [2, 'open']);
    b.passkey.mode = 'ok';
    await b.link.approve(ask);
    await b.heard('approve');
});

test('물음: 단추를 누르는 사이 같은 번호의 물음이 바뀌었으면 아무것도 보내지 않는다', async (t) => {
    const b = await linked(t);
    await b.desk.ask(commandAsk(1, 'ls'));
    await b.step('drawing');
    const was = b.open().card!.ask;
    await draw(b, 1);
    await b.desk.ask(commandAsk(1, 'rm x'));
    await b.step('drawing');
    await draw(b, 2);
    assert.equal(b.open().card!.step, 'open');
    await b.link.approve(was);
    await b.link.deny(was);
    await quiet();
    assert.deepEqual([b.desk.of('approve').length, b.desk.of('deny').length, b.passkey.signals.length], [0, 0, 0]);
});

test('물음: 확인을 그만두면 다시 누를 수 있고, 확인하는 사이 물음이 바뀌거나 잠기면 답을 버린다', async (t) => {
    const b = await linked(t);
    await b.desk.ask(commandAsk(1, 'ls'));
    await b.step('drawing');
    await draw(b, 1);
    b.passkey.mode = 'no';
    await b.press('approve');
    assert.deepEqual([b.open().card!.step, b.open().card!.isMissed], ['open', true]);
    b.passkey.mode = 'wait';
    const waiting = b.press('approve');
    await b.step('checking');
    await b.desk.ask(commandAsk(1, 'ls -a'));
    await b.step('drawing');
    assert.equal(b.passkey.signals.at(-1)!.aborted, true);
    b.passkey.release();
    await waiting;
    await quiet();
    assert.equal(b.open().card!.step, 'drawing');

    await draw(b, 2);
    const locked = b.press('approve');
    await b.step('checking');
    await b.desk.locked();
    await b.at('locked');
    b.passkey.release();
    await locked;
    await quiet();
    assert.deepEqual(b.desk.of('approve'), []);
});

test('물음: 답을 보낸 뒤 결과가 오지 않거나 끊기거나 물음이 사라지면 PC 에서 확인하라고 한다', async (t) => {
    const b = await linked(t);
    const send = async (n: number) => {
        await b.desk.ask(commandAsk(n, 'ls'));
        await b.step('drawing');
        await draw(b, n);
        await b.press('approve');
        await b.heard('approve', n);
    };
    await send(1);
    b.pass(TIMES.RESULT);
    assert.equal(b.open().card!.step, 'unsure');
    await b.desk.now();
    await until(() => b.open().note?.how === 'unsure', '사라짐');
    await send(2);
    b.desk.drop(1006);
    await b.at('off');
    const off = b.link.get();
    assert.equal(off.at === 'off' && off.note?.how, 'unsure');
    b.pass(TIMES.RETRY_FIRST);
    await b.at('open');
    assert.deepEqual([b.open().note?.how, b.open().card], ['unsure', null]);
});

test('물음: 답을 보내지 못한 채 결과를 모른다고 했으면, 뒤늦게 보내지 않는다', async (t) => {
    const b = await linked(t);
    await b.desk.ask(commandAsk(1, 'ls'));
    await b.step('drawing');
    await draw(b, 1);
    const going = b.press('deny');
    b.pass(TIMES.RESULT);
    await going;
    await quiet();
    assert.deepEqual([b.desk.of('deny'), b.open().card!.step], [[], 'unsure']);
});

test('물음: 보내는 순간에 보이지 않으면 그렸다고 하지 않고, 단추가 열릴 때까지도 보이는 동안만 센다', async (t) => {
    const b = await linked(t);
    await b.desk.ask(commandAsk(1, 'ls'));
    await b.step('drawing');
    const { ask } = b.open().card!;
    // 물을 때는 보였지만 보내는 차례가 오기 전에 가려졌다
    let isSeen = true;
    const going = b.link.drawn(ask, () => isSeen);
    isSeen = false;
    assert.equal(await going, false);
    await quiet();
    b.pass(TIMES.ARM);
    assert.deepEqual([b.desk.heard, b.open().card!.step], [[], 'drawing']);

    isSeen = true;
    const both = [b.link.drawn(ask, () => isSeen), b.link.drawn(ask, () => isSeen)];
    assert.deepEqual(await Promise.all(both), [true, false]);
    await quiet();
    assert.equal(b.desk.of('drawn').length, 1); // 함께 불러도 한 번이다
    b.pass(TIMES.ARM - 1);
    b.link.hide();
    b.pass(TIMES.ARM * 10);
    assert.equal(b.open().card!.step, 'armed');
    b.link.wake();
    b.pass(TIMES.ARM - 1);
    assert.equal(b.open().card!.step, 'armed');
    b.pass(1);
    assert.equal(b.open().card!.step, 'open');
});

test('물음: 그렸다는 글을 감싸는 사이에 가려지면 보내지 않고 이 연결을 끝낸다. 다시 이어지면 다시 묻는다', async (t) => {
    const b = await linked(t);
    await b.desk.ask(commandAsk(1, 'ls'));
    await b.step('drawing');
    // 감싸기에 들어가기 바로 앞에서는 보였고, 내보내기 바로 앞에서는 가려졌다
    const looks = [true, false];
    assert.equal(await b.link.drawn(b.open().card!.ask, () => looks.shift() ?? false), false);
    await b.at('off');
    const off = b.link.get();
    assert.deepEqual([b.desk.heard, looks, off.at === 'off' && off.why, off.at === 'off' && off.note], [[], [], 'lost', null]);
    b.pass(TIMES.RETRY_FIRST);
    await b.at('open');
    assert.equal(b.open().card, null);
    await b.desk.ask(commandAsk(1, 'ls'));
    await b.step('drawing');
    assert.equal(await b.link.drawn(b.open().card!.ask, () => true), true);
    await b.heard('drawn');
});

test('물음: 함께 쥐는 수를 넘게 내는 PC 와는 끊는다. 같은 물음을 다시 내는 것은 세지 않는다', async (t) => {
    const b = await linked(t);
    for (let id = 1; id <= ASKS_MOST; id++) await b.desk.ask(commandAsk(id, 'ls'));
    await until(() => b.open().more === ASKS_MOST - 1, '모두');
    await b.desk.ask(commandAsk(1, 'ls -a'));
    await quiet();
    assert.equal(b.open().more, ASKS_MOST - 1);
    await b.desk.ask(commandAsk(ASKS_MOST + 1, 'ls'));
    await b.at('off');
    assert.equal(b.desk.closes.length, 1);
});

test('물음: 읽을 수 없는 것은 단추도 DRAWN 도 없이 수만 세고, 여럿이면 하나만 보인다', async (t) => {
    const b = await linked(t);
    await b.desk.ask({ ...commandAsk(1, 'ls'), v: 2 });
    await until(() => b.open().unreadable === 1, '읽을 수 없음');
    assert.equal(b.open().card, null);
    await b.desk.ask(commandAsk(2, 'a'));
    await b.desk.ask(commandAsk(3, 'b'));
    await until(() => b.open().more === 1, '하나 더');
    assert.deepEqual([b.open().card!.ask.id, b.open().unreadable], [2, 1]);
    assert.deepEqual(b.desk.heard, []);
});

test('잠김: 대화와 물음을 그 자리에서 지우고, 푼 뒤 PC 가 다시 낸 것만 보인다', async (t) => {
    const b = await linked(t);
    await b.desk.now();
    await b.heard('json');
    await b.desk.ask(commandAsk(1, 'rm x'));
    await b.step('drawing');
    const n = await b.desk.locked();
    await until(() => { const s = b.link.get(); return s.at === 'locked' && s.step === 'ask'; }, '잠김');
    assert.ok(!JSON.stringify(b.link.get()).includes('rm x'));
    b.passkey.mode = 'no';
    await b.link.unlock();
    const missed = b.link.get();
    assert.ok(missed.at === 'locked' && missed.step === 'ask' && missed.isMissed);
    b.passkey.mode = 'ok';
    await b.link.unlock();
    await b.heard('unlock');
    b.desk.unlocked(b.desk.of('unlock')[0], n);
    assert.equal(b.link.get().at, 'locked'); // READY 를 듣기 전
    await b.desk.ready();
    await b.at('open');
    assert.deepEqual([b.open().card, b.open().talk, b.open().now], [null, null, null]);
    await b.desk.now({ asks: [1] });
    await until(() => b.open().now !== null, 'now');
    assert.equal(b.open().card, null); // 잠기기 전의 물음은 PC 가 다시 낼 때까지 없다
    await b.desk.locked();
    await until(() => { const s = b.link.get(); return s.at === 'locked' && s.step === 'ask'; }, '잠김');
    await b.link.unlock();
    b.pass(TIMES.FIRST_WORD);
    await b.at('off'); // 푼 답이 오지 않는다
});

test('잠김: 앞 물음의 제목과 결과는 잠긴 동안 어디에도 없고, 듣지 못한 답은 푼 뒤에 제목 없이 알린다', async (t) => {
    const b = await linked(t);
    const TITLE = '명령을 돌리려고 합니다';
    const isLocked = () => until(() => { const s = b.link.get(); return s.at === 'locked' && s.step === 'ask'; }, '잠김');
    const unlock = async () => { await b.link.unlock(); await b.desk.ready(); await b.at('open'); };
    const answered = async (n: number) => {
        const ask = await b.desk.ask(commandAsk(n, 'ls'));
        await b.step('drawing');
        await draw(b, n);
        await b.press('approve');
        await b.heard('approve', n);
        return ask;
    };
    // 결과를 들은 물음
    await b.desk.result(await answered(1), true);
    await until(() => b.open().note?.title === TITLE, '결과');
    b.seen.length = 0;
    await b.desk.locked();
    await isLocked();
    assert.ok(!JSON.stringify(b.seen.filter((s) => s.at === 'locked')).includes(TITLE));
    assert.deepEqual(b.link.get(), { at: 'locked', step: 'ask', isMissed: false });
    await unlock();
    assert.equal(b.open().note, null);
    // 결과를 듣지 못한 물음
    await answered(2);
    await b.desk.locked();
    await isLocked();
    assert.deepEqual(b.link.get(), { at: 'locked', step: 'ask', isMissed: false });
    await unlock();
    assert.deepEqual(b.open().note, { how: 'unsure', title: null, isCommand: false });
    // 끊긴 동안 보이던 것도 잠기면 놓는다
    await answered(3);
    b.desk.first = async () => { await b.desk.locked(); };
    b.desk.drop(1006);
    await b.at('off');
    b.pass(TIMES.RETRY_FIRST);
    await isLocked();
    assert.ok(!JSON.stringify(b.link.get()).includes(TITLE));
});

test('끊김: 간격을 늘려 다시 붙고, PC 의 첫 말을 들어야 이어졌다고 하며, 손으로만 잇는 번호가 따로 있다', async (t) => {
    const b = await linked(t);
    b.desk.seats.clear();
    b.desk.leave();
    await b.at('off');
    let n = 1;
    for (const wait of [1000, 2000, 4000, 8000, 16000, 30000, 30000]) {
        b.pass(wait - 1);
        await quiet();
        assert.equal(b.desk.dialed.length, n, `${wait}`);
        b.pass(1);
        n++;
        await until(() => b.desk.dialed.length === n, `${n}번째`);
        await quiet();
    }
    b.desk.seats.set(hex(ROOM), undefined);
    b.desk.first = null;
    b.desk.digits = '';
    b.link.wake();
    await until(() => b.desk.digits !== '', '맺음');
    await quiet();
    assert.equal(b.link.get().at, 'off');
    b.pass(TIMES.FIRST_WORD);
    await quiet();
    b.desk.first = b.desk.ready;
    b.link.retry();
    await b.at('open');
    for (let i = 0; i < 2; i++) {
        b.desk.drop(1001);
        await b.at('off');
        b.pass(TIMES.RETRY_FIRST); // 이어졌으면 간격은 처음으로
        await b.at('open');
    }
    for (const [code, why] of [[4409, 'elsewhere'], [4403, 'refused'], [1008, 'refused']] as const) {
        b.desk.drop(code);
        await b.at('off');
        assert.deepEqual(b.link.get(), { at: 'off', why, note: null });
        const before = b.desk.dialed.length;
        b.pass(TIMES.RETRY_MOST * 4);
        b.link.wake();
        await quiet();
        assert.equal(b.desk.dialed.length, before);
        b.link.retry();
        await b.at('open');
    }
});

test('끊김: 짝지은 PC 가 아니면 저절로 다시 잇지 않고, 열지 못하는 묶음이나 모르는 글에는 끊는다', async (t) => {
    const b = await linked(t);
    await b.desk.json({ type: 'later' });
    await b.at('off');
    b.link.retry();
    await b.at('open');
    b.desk.raw(new Uint8Array([1, 0x10, 0, 0, 0, 1, 9]));
    await b.at('off');
    const other = await FakeDesk.make();
    b.store.keep(b.store.pair!.identity, other, ROOM);
    await b.link.open('');
    await b.at('repair');
    assert.deepEqual(b.link.get(), { at: 'repair', why: 'other' });
    const before = b.desk.dialed.length;
    b.pass(TIMES.RETRY_MOST * 4);
    await quiet();
    assert.equal(b.desk.dialed.length, before);
});

test('대화: 종료 번호가 음수인 글은 읽지 않고 끊는다. 번호를 빼고 보낸 것은 읽는다', async (t) => {
    const b = await linked(t);
    await b.desk.now();
    await b.heard('json');
    const tool = { kind: 'tool', id: 1, depth: 0, name: 'bash', shown: 'x', result: null, state: 'failed', op: 'cmd' };
    const say = (block: object) => b.desk.json({ type: 'chat', session: 's-1',
        chat: { seq: 1, from: 1, state: 'running', title: null, changedFiles: 0, canStop: true, blocks: [block] } });
    await say(tool);
    await until(() => b.open().talk !== null, '대화');
    assert.equal(b.open().talk!.blocks[0].kind, 'tool');
    await say({ ...tool, code: -1 });
    await b.at('off');
});

test('맺기: PC 가 답하지 않으면 그만두고, 떠난 화면은 늦은 것을 받지 않는다', async (t) => {
    const b = await bed(t);
    b.store.keep(await makeIdentity(), b.desk, ROOM);
    await b.link.open('');
    await until(() => b.desk.digits !== '', '맺음');
    await quiet();
    b.pass(TIMES.FIRST_WORD);
    await b.at('off');
    b.link.retry();
    await until(() => b.desk.dialed.length === 2, '다시');
    b.link.close();
    b.desk.first = b.desk.ready;
    await quiet();
    b.pass(TIMES.RETRY_MOST * 4);
    await quiet();
    assert.equal(b.link.get().at, 'off');
    assert.equal(b.desk.dialed.length, 2);
});

test('대화: 세션이 정해지면 읽고, 바뀌면 받은 데부터 읽으며, 0.5초에 한 번을 넘지 않는다', async (t) => {
    const b = await linked(t);
    const chat = (over: object, session = 's-1') => b.desk.json({
        type: 'chat', session, chat: { seq: 5, from: 1, state: 'running', title: 'omk', changedFiles: 0, canStop: true, blocks: [], ...over },
    });
    const q = (id: number, text: string) => ({ kind: 'question', id, text });
    await b.desk.now();
    await b.heard('json');
    assert.deepEqual(b.desk.of('json')[0].json, { type: 'chat', session: 's-1', since: 0 });
    for (let i = 0; i < 20; i++) await b.desk.json({ type: 'changed', parts: ['work'] });
    await quiet();
    b.pass(TIMES.READ_EVERY * 2);
    await b.desk.json({ type: 'changed', parts: ['work'] });
    await quiet();
    assert.equal(b.desk.of('json').length, 1); // 앞의 답을 아직 기다린다
    await chat({ blocks: [q(1, 'a'), q(2, 'b')] });
    await chat({ from: 3, blocks: [q(3, 'c')] });
    await chat({ blocks: [q(9, '남의 것')] }, 's-2');
    await until(() => b.open().talk?.blocks.length === 3, '이음');
    await b.heard('json', 2);
    assert.deepEqual(b.desk.of('json')[1].json, { type: 'chat', session: 's-1', since: 5 });
    await chat({ seq: 6, from: 2, blocks: [q(2, 'B')] });
    await until(() => b.open().talk?.seq === 6, '바뀜');
    for (let i = 0; i < 20; i++) await b.desk.json({ type: 'changed', parts: ['work'] });
    await quiet();
    assert.equal(b.desk.of('json').length, 2); // 0.5초가 지나지 않았다
    b.pass(TIMES.READ_EVERY);
    await b.heard('json', 3);
    assert.deepEqual(b.open().talk!.blocks, [q(1, 'a'), q(2, 'B')]);

    b.link.stopWork();
    b.link.stopWork();
    await b.heard('json', 4);
    await quiet();
    assert.deepEqual(b.desk.of('json').slice(3).map((h) => h.json), [{ type: 'stop', session: 's-1' }]);
    await b.desk.now({ session: 's-2' });
    await until(() => b.open().now?.session === 's-2', '다른 세션');
    assert.deepEqual([b.open().talk, b.open().isRead, b.open().isStopping], [null, false, false]);
    await b.heard('json', 5);
    assert.deepEqual(b.desk.of('json')[4].json, { type: 'chat', session: 's-2', since: 0 });
});

test('맺기: 자리나 답이 오지 않으면 그만두고, 그만둔 연결은 열쇠를 버리고 늦게 온 것에 움직이지 않는다', async (t) => {
    const b = await bed(t);
    b.store.keep(await makeIdentity(), b.desk, ROOM);
    b.desk.isSeatless = true;
    await b.link.open('');
    await quiet();
    b.pass(14_999);
    assert.equal(b.link.get().at, 'joining');
    b.pass(1);
    assert.equal(b.link.get().at, 'off');
    b.desk.isSeatless = false;
    b.desk.isMute = true;
    b.link.retry();
    await until(() => b.desk.dialed.length === 2, '다시');
    await quiet();
    assert.equal(b.desk.closes.length, 1);
    b.pass(10_000);
    assert.equal(b.desk.closes.length, 2);

    let on!: RelayEvents;
    let starts = 0;
    const said: unknown[] = [];
    const made = () => new Connection((_, events) => { on = events; return { send: () => undefined, close: () => undefined }; }, ROOM,
        async () => { starts++; return resume(ROOM, b.desk.publicKey, await makeIdentity()); },
        { linked: () => undefined, said: (m) => void said.push(m), over: (o) => said.push(o) });
    const left = made();
    left.close();
    on.peer(true);
    await quiet();
    assert.deepEqual([starts, said], [0, []]);

    b.desk.isMute = false;
    let session: PhoneSession | null = null;
    b.desk.digits = '';
    const open = new Connection(b.desk.dial, ROOM, async () => resume(ROOM, b.desk.publicKey, await makeIdentity()),
        { linked: (s) => { session = s; }, said: () => undefined, over: () => undefined });
    await until(() => session !== null, '맺음');
    assert.equal(session!.closed, false);
    open.close();
    assert.equal(session!.closed, true);
});

test('보내기: 먼저 온 것을 다 다룬 뒤에 보내므로, 그 사이에 누른 것은 나가지 않고 연결도 그대로다', async (t) => {
    const b = await linked(t);
    const chat = { seq: 5, from: 1, state: 'running', title: 'omk', changedFiles: 0, canStop: true, blocks: [] };
    await b.desk.now();
    await b.heard('json');
    await b.desk.json({ type: 'chat', session: 's-1', chat });
    await until(() => b.open().talk !== null, '대화');
    // 온 물음을 읽기 전에 앞 물음의 거절을 눌렀다. 나가지 않고, 새로 그린다
    await b.desk.ask(commandAsk(1, 'ls'));
    await b.step('drawing');
    await draw(b, 1);
    await b.desk.ask(commandAsk(1, 'ls -a'));
    const denying = b.press('deny');
    assert.equal(b.open().card!.step, 'sent');
    await denying;
    await b.step('drawing');
    await quiet();
    assert.deepEqual(b.desk.of('deny'), []);

    await b.desk.locked();
    b.link.stopWork();
    assert.equal(b.open().isStopping, true); // 아직 읽지 못했다
    await until(() => { const s = b.link.get(); return s.at === 'locked' && s.step === 'ask'; }, '잠김');
    await quiet();
    assert.equal(b.desk.of('json').length, 1);
    await b.link.unlock();
    await b.heard('unlock');
});

test('예시: 폰이 보내는 글은 적어 둔 것과 글자까지 같다', async (t) => {
    const b = await linked(t);
    const lines = readFileSync('tests/web/remote-talk/from-phone.jsonl', 'utf8').trimEnd().split('\n');
    const desk = readFileSync('tests/web/remote-talk/from-desk.jsonl', 'utf8').trimEnd().split('\n');
    await b.desk.json(desk[1]);
    await b.heard('json');
    await b.desk.json(desk[4]);
    await until(() => b.open().talk !== null, '대화');
    b.pass(TIMES.READ_EVERY);
    await b.desk.json(desk[2]);
    await b.heard('json', 2);
    b.link.stopWork();
    await b.heard('json', 3);
    assert.deepEqual(b.desk.of('json').map((h) => Buffer.from(h.rest).toString()), lines);
});
