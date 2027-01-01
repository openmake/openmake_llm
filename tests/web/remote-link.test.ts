/**
 * 폰 화면의 상태(apps/web/app/remote/link.ts) — 가짜 중계·PC·패스키·시계로 짝짓기부터 허락까지.
 * 물음의 대본은 openmake_code 의 crates/omk-link/tests/link.rs 와 같다(ls 를 허락, rm x 를 거절, 이른 답, 사라진 물음, 수만 아는 물음).
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test, { type TestContext } from 'node:test';
import { makeIdentity, type PhoneSession, resume } from '@/lib/remote';
import { Connection } from '../../apps/web/app/remote/connection';
import { Link, type State, TIMES } from '../../apps/web/app/remote/link';
import type { RelayEvents } from '../../apps/web/app/remote/relay';
import { join, readTalk, type Talk } from '../../apps/web/app/remote/talk';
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
    return { desk, passkey, store, env, link, seen, at, open, pass, step, heard };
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
    await b.link.drawn(b.open().card!.ask);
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
        { ...now, deskOnly: [{ id: 1 }] }, { type: 'changed' }, { type: 'chat', session: 's' }]) assert.equal(readTalk(bad), null, JSON.stringify(bad));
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
    await b.link.approve();
    await b.link.deny();
    assert.deepEqual(b.desk.heard, []);

    await b.link.drawn(b.open().card!.ask);
    await b.heard('drawn');
    b.desk.drew(b.desk.of('drawn')[0], ls);
    b.pass(TIMES.ARM - 1);
    await b.link.approve();
    assert.equal(b.open().card!.step, 'armed');
    assert.equal(b.passkey.signals.length, 0);
    b.pass(1);
    assert.equal(b.open().card!.step, 'open');
    await b.link.approve();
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
    await b.link.deny();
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
    await b.link.approve();
    await b.heard('approve');
    await b.desk.result(first, false);
    await b.step('refused');
    assert.equal(b.open().note, null);
    const again = await b.desk.ask(commandAsk(1, 'ls'));
    await b.step('drawing');
    await draw(b, 2);
    b.desk.drew(b.desk.of('drawn')[1], again);
    // 앞 물음의 늦은 결과는 이 물음의 것이 아니다
    await b.link.approve();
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

test('물음: 확인을 그만두면 다시 누를 수 있고, 확인하는 사이 물음이 바뀌거나 잠기면 답을 버린다', async (t) => {
    const b = await linked(t);
    await b.desk.ask(commandAsk(1, 'ls'));
    await b.step('drawing');
    await draw(b, 1);
    b.passkey.mode = 'no';
    await b.link.approve();
    assert.deepEqual([b.open().card!.step, b.open().card!.isMissed], ['open', true]);
    b.passkey.mode = 'wait';
    const waiting = b.link.approve();
    await b.step('checking');
    await b.desk.ask(commandAsk(1, 'ls -a'));
    await b.step('drawing');
    assert.equal(b.passkey.signals.at(-1)!.aborted, true);
    b.passkey.release();
    await waiting;
    await quiet();
    assert.equal(b.open().card!.step, 'drawing');

    await draw(b, 2);
    const locked = b.link.approve();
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
        await b.link.approve();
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
    const denying = b.link.deny();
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
