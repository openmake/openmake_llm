/**
 * 폰 쪽의 원격 핵심(apps/web/lib/remote) — 규격의 벡터와 거절.
 *
 * 벡터(remote-vectors/)는 PC 쪽(openmake_code 의 crates/omk-remote)의 것과 같은 파일이다. 같은 입력에 같은 바이트가 나와야 한다.
 * 모든 줄을 이름으로 꺼내 쓰고, 끝에 남은 것이 PC 와 중계의 것뿐인지 본다.
 * 서명은 할 때마다 달라 벡터가 입력으로 준다. 서명할 글을 글자까지 견주고, 그 서명을 확인한다.
 */
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import test, { type TestContext } from 'node:test';
import * as remote from '@/lib/remote';
import { cat, frame, int, type Kind, KIND, lp, Secrets, utf8 } from '@/lib/remote/bytes';
import {
    appKeys, earlySecret, helloKeys, PAIR, PhoneWaiting, phoneHello, readDesk, RESUME, sixDigits,
} from '@/lib/remote/handshake';
import { agree, COUNT_MAX, finished, isSigned, label, Lane, sha256, signedText } from '@/lib/remote/keys';
import { type Answer, type Ask, plainOf, readToPhone, type ToDesk, writeToDesk } from '@/lib/remote/messages';
import { approveText, enrollText, unlockText } from '@/lib/remote/passkey';
import { PhoneSession } from '@/lib/remote/session';

const { RemoteError, makeIdentity, pair, readQr, readShown, resume } = remote;

const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
const unhex = (s: string) => new Uint8Array(Buffer.from(s, 'hex'));
const table = (text: string) => new Map(text.trim().split('\n').map((l) => l.split('=') as [string, string]));
const INPUTS = table(readFileSync('tests/web/remote-vectors/inputs.txt', 'utf8'));
const WANTED = table(readFileSync('tests/web/remote-vectors/vectors.txt', 'utf8'));
const v = (name: string) => {
    const x = INPUTS.get(name);
    assert.ok(x !== undefined, name);
    return unhex(x);
};
const id = (name: string) => Number(Buffer.from(v(name)).readBigUInt64BE());
const text = (b: Uint8Array) => Buffer.from(b).toString();

const subtle = globalThis.crypto.subtle;
const jwk = (d: Uint8Array, pub: Uint8Array) => {
    const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64url');
    return { kty: 'EC', crv: 'P-256', d: b64(d), x: b64(pub.slice(1, 33)), y: b64(pub.slice(33)) };
};
const onceOf = (name: string) =>
    subtle.importKey('jwk', jwk(v(name), v(`${name}_pub`)), { name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
/** DER 서명을 WebCrypto 의 64바이트로 */
const fromDer = (d: Uint8Array) => {
    const r = d.slice(4, 4 + d[3]);
    const s = d.slice(6 + d[3]);
    const fit = (x: Uint8Array) => cat(new Uint8Array(32), x).slice(-32);
    return cat(fit(r), fit(s));
};
/** 폰이 잠그는 속글 */
const write = async (m: ToDesk) => plainOf(writeToDesk(m));
const where = async (p: Promise<unknown>): Promise<string> => {
    try {
        await p;
        return 'ok';
    } catch (e) {
        assert.ok(e instanceof RemoteError, String(e));
        assert.equal(e.message, '맺지 못함');
        return e.where;
    }
};
const seal = async (traffic: Uint8Array, n: number, kind: Kind, plain: Uint8Array) => {
    const lane = await Lane.of(traffic);
    lane.next = n;
    return lane.seal(kind, plain);
};
const open = async (traffic: Uint8Array, n: number, kind: Kind, data: Uint8Array) => {
    const lane = await Lane.of(traffic);
    lane.next = n;
    return lane.open(kind, data);
};

/** 맺기 한 번 동안 브라우저의 난수·한 번 쓰는 열쇠·서명을 정해진 것으로 바꾼다. 제품에는 이것을 넘겨받는 자리가 없다 */
async function fixed(t: TestContext, hand: { random: Uint8Array; once: CryptoKey; oncePublic: Uint8Array }, signature: Uint8Array) {
    const signed: Uint8Array[] = [];
    const who = { secret: (await makeIdentity()).secret, publicKey: v('p_id_pub') };
    const oncePublic = await subtle.importKey('raw', cat(hand.oncePublic), { name: 'ECDH', namedCurve: 'P-256' }, true, []);
    const sign = subtle.sign.bind(subtle);
    const mocks = [
        t.mock.method(globalThis.crypto, 'getRandomValues', (into: Uint8Array) => { into.set(hand.random); return into; }),
        t.mock.method(subtle, 'generateKey', async () => ({ privateKey: hand.once, publicKey: oncePublic })),
        t.mock.method(subtle, 'sign', async (how: AlgorithmIdentifier, key: CryptoKey, data: Uint8Array<ArrayBuffer>) => {
            if (key !== who.secret) return sign(how, key, data);
            signed.push(data.slice());
            return signature.slice().buffer;
        }),
    ];
    return { who, signed, restore: () => mocks.forEach((m) => m.mock.restore()) };
}

const RP = v('rp_id');
const clientData = async (type: string, said: Uint8Array) => utf8(
    `{"type":"webauthn.${type}","challenge":"${Buffer.from(await sha256(said)).toString('base64url')}","origin":"${text(v('origin'))}","crossOrigin":false}`);

test('벡터 141줄 — 폰의 것 113줄이 맞다(limit.rest 만 같은 규칙을 다른 메시지로 본다)', async (t) => {
    const left = new Map(WANTED);
    const take = (name: string) => {
        const x = left.get(name);
        assert.ok(x !== undefined, `${name} 이 없거나 두 번 썼다`);
        left.delete(name);
        return unhex(x);
    };
    const is = (name: string, got: Uint8Array) => assert.equal(hex(got), hex(take(name)), name);
    const says = (name: string, got: string) => assert.equal(got, text(take(name)), name);

    /** 맺기 하나. 안쪽 값을 차례로 견준 뒤, 제품이 쓰는 길로 처음부터 끝까지 한 번 더 한다 */
    const shake = async (name: 'pair' | 'resume') => {
        const isPair = name === 'pair';
        const room = v(isPair ? 'room' : 'next_room');
        const own = isPair ? 'p_eph' : 'resume_p_eph';
        const phoneSig = v(`${name}_phone_sig`);
        const hand = { random: v(isPair ? 'p_random' : 'resume_p_random'), once: await onceOf(own), oncePublic: v(`${own}_pub`) };
        const mode = isPair ? PAIR : RESUME;
        const early = await earlySecret(isPair ? v('psk') : undefined);
        const hello = await phoneHello(mode, room, hand, early);
        if (isPair) is('pair.binder', hello.slice(-32));
        is(`${name}.phone_hello`, hello);

        // PC 의 첫 묶음은 입력으로 만들어 견주고, 그것을 받는다
        const deskRandom = v(isPair ? 'd_random' : 'resume_d_random');
        const deskOnce = v(isPair ? 'd_eph_pub' : 'resume_d_eph_pub');
        const deskHello = frame(KIND.deskHello, cat(deskRandom, deskOnce));
        is(`${name}.desk_hello`, deskHello);
        const t2 = cat(hello, deskHello);
        const shared = await agree(hand.once, deskOnce);
        is(`${name}.ecdhe`, shared);
        const keys = await helloKeys(new Secrets(), early, shared, t2);
        assert.ok([...early, ...shared].every((x) => x === 0)); // 마지막으로 쓴 그 자리에서 지운다
        is(`${name}.p_hs`, keys.phone);
        is(`${name}.d_hs`, keys.desk);

        const t3 = cat(t2, v('d_id_pub'));
        const deskSigned = await signedText('desk', t3);
        is(`${name}.desk_signed`, deskSigned);
        const deskSig = v(`${name}_desk_sig`);
        assert.ok(await isSigned(v('d_id_pub'), deskSig, deskSigned));
        const deskFinished = await finished(keys.desk, cat(t3, deskSig));
        is(`${name}.desk_finished`, deskFinished);
        const deskAuth = await seal(keys.desk, 0, KIND.deskAuth, cat(v('d_id_pub'), deskSig, deskFinished));
        is(`${name}.desk_auth`, deskAuth);
        const t5 = cat(t3, deskSig, deskFinished);
        const app = await appKeys(new Secrets(), keys.master, t5);
        is(`${name}.p_ap`, app.phone);
        is(`${name}.d_ap`, app.desk);

        const t6 = cat(t5, v('p_id_pub'));
        const phoneSigned = await signedText('phone', t6);
        assert.ok(await isSigned(v('p_id_pub'), phoneSig, phoneSigned));
        const phoneFinished = await finished(keys.phone, cat(t6, phoneSig));
        is(`${name}.phone_finished`, phoneFinished);
        const t8 = cat(t6, phoneSig, phoneFinished);

        // 제품의 길. 난수와 서명은 브라우저의 것을 벡터의 것으로 바꿔 놓는다
        const known = async (key: Uint8Array) => hex(key) === hex(v('d_id_pub'));
        const { who, signed, restore } = await fixed(t, hand, phoneSig);
        const waiting = await PhoneWaiting.start(
            isPair ? { mode: PAIR, room, secret: v('psk'), desk: await sha256(v('d_id_pub')) } : { mode: RESUME, room, desk: v('d_id_pub') }, who);
        assert.equal(hex(waiting.hello), hex(hello));
        const { auth, session } = await waiting.finish(deskHello, deskAuth);
        restore();
        assert.equal(signed.length, 1);
        assert.equal(hex(signed[0]), hex(phoneSigned));
        is(`${name}.phone_signed`, signed[0]);
        is(`${name}.phone_auth`, auth);
        is(`${name}.conn`, session.conn);
        assert.equal(hex(session.conn), hex(await sha256(t8)));
        assert.equal(hex(session.desk), hex(v('d_id_pub')));
        if (isPair) {
            says('pair.digits', session.digits ?? '');
            assert.equal(await sixDigits(keys.master, t8), session.digits);
        } else {
            assert.equal(session.digits, null);
        }

        /** PC 의 묶음을 벡터에서 꺼내 듣는다. 속글이 벡터의 것인지도 본다 */
        let heard = 0;
        const hear = async (what: string) => {
            const sealed = take(`${what}.sealed`);
            is(`${what}.plain`, await open(app.desk, heard++, KIND.sealed, sealed));
            return session.hear(sealed);
        };
        let told = 0;
        const tell = async (what: string, message: ToDesk) => {
            const sealed = await session.tell(message);
            is(`${what}.plain`, await open(app.phone, told++, KIND.sealed, sealed));
            is(`${what}.sealed`, sealed);
        };
        return { keys, app, t2, deskAuth, session, hear, tell, known };
    };

    // 짝짓기와 등록
    const paired = await shake('pair');
    const enroll = await paired.hear('enroll');
    assert.deepEqual(enroll, { kind: 'enroll', n: v('enroll_n'), user: v('user_id') });
    assert.ok(enroll.kind === 'enroll');
    const enrollSaid = enrollText(paired.session.conn, enroll.n);
    is('enroll.message', enrollSaid);
    const made = {
        // rp 의 해시, UP·UV·AT, 번호 0, aaguid 0, 자격 ID, COSE 열쇠
        auth: cat(await sha256(RP), [0x45, 0, 0, 0, 0], new Uint8Array(16), [0, v('cred_id').length], v('cred_id'),
            unhex('a5010203262001215820'), v('passkey_pub').slice(1, 33), unhex('225820'), v('passkey_pub').slice(33)),
        client: await clientData('create', enrollSaid),
    };
    await paired.tell('enrolled', { kind: 'enrolled', n: enroll.n, ...made });
    assert.deepEqual(await paired.hear('paired'), { kind: 'paired', room: v('next_room') });
    await paired.tell('paired_ok', { kind: 'paired_ok' });

    // 다시 이은 연결: 물음과 허락
    const back = await shake('resume');
    const readySealed = unhex(WANTED.get('ready.sealed') ?? '');
    const askSealed = unhex(WANTED.get('ask.sealed') ?? '');
    assert.deepEqual(await back.hear('ready'), { kind: 'ready' });
    const ask = await back.hear('ask');
    assert.ok(ask.kind === 'ask');
    assert.deepEqual(ask, { kind: 'ask', id: id('ask'), n: v('approve_n'), session: text(v('session')), shown: v('shown') });
    assert.ok(readShown(ask)?.command);
    await back.tell('drawn', { kind: 'drawn', id: ask.id, n: ask.n, shown: ask.shown });
    const approveSaid = await approveText(back.session.conn, ask);
    is('approve.message', approveSaid);
    // 인증기가 벡터의 서명을 돌려준 것으로 한다. 그 서명이 이 글의 것인지도 본다
    const assertion = async (said: Uint8Array, sig: string, user: Uint8Array): Promise<Answer> => {
        const auth = cat(await sha256(RP), [0x05, 0, 0, 0, 0]);
        const client = await clientData('get', said);
        assert.ok(await isSigned(v('passkey_pub'), fromDer(v(sig)), cat(auth, await sha256(client))), sig);
        return { credential: v('cred_id'), auth, client, signature: v(sig), user };
    };
    const answer = await assertion(approveSaid, 'approve_sig', v('user_id'));
    const approve: ToDesk = { kind: 'approve', id: ask.id, n: ask.n, answer };
    await back.tell('approve', approve);
    assert.deepEqual(await back.hear('result'), { kind: 'result', id: ask.id, n: ask.n, taken: true });

    // 잠기고 풀림
    const locked = await back.hear('locked');
    assert.ok(locked.kind === 'locked');
    const unlockSaid = unlockText(back.session.conn, locked.n);
    is('unlock.message', unlockSaid);
    await back.tell('unlock', { kind: 'unlock', n: locked.n, answer: await assertion(unlockSaid, 'unlock_sig', new Uint8Array(0)) });
    assert.deepEqual(await back.hear('ready_again'), { kind: 'ready' });

    // 다음 물음과 거절
    const next = await back.hear('ask_next');
    assert.ok(next.kind === 'ask');
    assert.equal(hex(next.shown), hex(v('shown_next')));
    assert.ok(readShown(next)?.detail);
    await back.tell('drawn_next', { kind: 'drawn', id: next.id, n: next.n, shown: next.shown });
    await back.tell('deny', { kind: 'deny', id: next.id, n: next.n });
    assert.deepEqual(await back.hear('deny_result'), { kind: 'result', id: id('ask_next'), n: v('deny_n'), taken: true });

    // 번호의 경계
    const lane = await Lane.of(back.app.desk);
    for (const n of [0, 1, 255, 256, 2 ** 20 - 1, 2 ** 32, 2 ** 53 - 1]) is(`nonce.${n}`, lane.nonce(n));
    const last = await seal(back.app.desk, COUNT_MAX - 1, KIND.sealed, unhex('20'));
    is('last.sealed', last);
    says('limit.count_max', await where(open(back.app.desk, COUNT_MAX - 1, KIND.sealed, last)));
    // 제품은 2²⁰ 으로 잠그지 못하므로, 벡터의 묶음을 WebCrypto 로 바로 풀어 그 번호의 것임을 본다
    const over = take('over.sealed');
    assert.equal(await where(seal(back.app.desk, COUNT_MAX, KIND.sealed, unhex('20'))), 'count');
    says('limit.count_over', await where(open(back.app.desk, COUNT_MAX, KIND.sealed, over)));
    const raw = await subtle.importKey('raw', await label(back.app.desk, 'key', 32), 'AES-GCM', false, ['decrypt']);
    const overPlain = await subtle.decrypt(
        { name: 'AES-GCM', iv: lane.nonce(COUNT_MAX), additionalData: over.slice(0, 6) }, raw, over.slice(6));
    assert.equal(hex(new Uint8Array(overPlain)), '20');

    // 묶음의 크기 — 262,122 바이트의 속글까지
    for (const [name, size] of [['frame_max', 262_122], ['frame_over', 262_123]] as const) {
        const headWanted = take(`limit.${name}.head`);
        const plain = new Uint8Array(size);
        says(`limit.${name}`, await where(seal(back.app.phone, 0, KIND.sealed, plain)));
        assert.equal(hex(headWanted), hex(cat([1, KIND.sealed], int(size + 16, 4))), `${name} 의 앞머리`);
        // 받는 쪽도 같은 곳에서 가른다. 넘지 않은 것은 풀리지 않는 데서 멈춘다
        const received = cat(headWanted, new Uint8Array(size + 16));
        assert.equal(await where(open(back.app.desk, 0, KIND.sealed, received)), name === 'frame_max' ? 'open' : 'size');
        if (name === 'frame_max') assert.equal(hex((await seal(back.app.phone, 0, KIND.sealed, plain)).slice(0, 6)), hex(headWanted));
    }

    // 허락의 칸마다의 상한. 넘은 것은 폰이 만들지 않는다
    const approveBytes = await write(approve);
    const built = (parts: readonly Uint8Array[]) => cat(approveBytes.slice(0, 41), ...parts.map(lp));
    is('limit.id_max.sha', await sha256(await write({ ...approve, id: 2 ** 53 - 1 })));
    says('limit.id_max', await where(write({ ...approve, id: 2 ** 53 - 1 })));
    is('limit.id_over.sha', await sha256(cat([3], unhex('0020000000000000'), approveBytes.slice(9))));
    says('limit.id_over', await where(write({ ...approve, id: 2 ** 53 })));
    const names = ['credential', 'auth', 'client', 'signature', 'user'] as const;
    for (const [name, most] of [['credential', 1023], ['auth', 37], ['client', 4096], ['signature', 72], ['user', 64]] as const) {
        for (const [end, size] of [['max', most], ['over', most + 1]] as const) {
            const filled: Answer = { ...answer, [name]: new Uint8Array(size).fill(0x5a) };
            const bytes = built(names.map((n) => filled[n]));
            is(`limit.${name}_${end}.sha`, await sha256(bytes));
            says(`limit.${name}_${end}`, await where(write({ ...approve, answer: filled })));
            if (end === 'max') assert.equal(hex(await write({ ...approve, answer: filled })), hex(bytes));
        }
    }
    // 뒤에 한 바이트가 남은 것. 폰은 APPROVE 를 읽지 않으므로 폰이 읽는 RESULT 로 같은 규칙을 본다
    is('limit.rest.sha', await sha256(cat(approveBytes, [0])));
    says('limit.rest', await where((async () => readToPhone(cat([0x24], new Uint8Array(41), [0])))()));

    // 거절 — 하나씩 고친 DESK_AUTH
    const inner = await open(back.keys.desk, 0, KIND.deskAuth, back.deskAuth);
    const flip = (b: Uint8Array, i: number) => b.map((x, at) => (at === i ? x ^ 1 : x)) as Uint8Array<ArrayBuffer>;
    const again = (i: number) => seal(back.keys.desk, 0, KIND.deskAuth, flip(inner, i));
    const notDesk = async (key: Uint8Array) => hex(key) === hex(v('p_id_pub'));
    for (const [name, t2, auth, isDesk] of [
        ['good', back.t2, back.deskAuth, back.known],
        ['tag', back.t2, flip(back.deskAuth, back.deskAuth.length - 1), back.known],
        ['other_desk', back.t2, back.deskAuth, notDesk],
        ['signature', back.t2, await again(70), back.known],
        ['finished', back.t2, await again(160), back.known],
        ['transcript', flip(back.t2, 10), back.deskAuth, back.known],
        ['replayed', back.t2, paired.deskAuth, back.known],
    ] as const) says(`refuse.${name}`, await where(readDesk(back.keys.desk, t2, auth, isDesk)));

    // 되풀이, 다른 방향, 다른 연결, 바꾼 종류는 풀리지 않는다
    assert.equal(await where(open(back.app.desk, 0, KIND.sealed, askSealed)), 'open');
    assert.equal(await where(open(back.app.phone, 0, KIND.sealed, readySealed)), 'open');
    assert.equal(await where(open(paired.app.desk, 0, KIND.sealed, readySealed)), 'open');

    // 폰에 없는 것: PC 가 물음의 상태를 적는 표, 중계가 읽고 쓰는 묶음
    const rest = [...left.keys()];
    assert.deepEqual(rest.filter((k) => !k.startsWith('state.')), ['relay.join', 'relay.peer_on', 'relay.peer_off', 'relay.drop']);
    assert.equal(rest.length, 28);
    assert.equal(WANTED.size, 141);
});

/** 시험의 PC. 폰의 첫 묶음에 답한다 */
async function desk(hello: Uint8Array, secret?: Uint8Array) {
    const who = await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
    const publicKey = new Uint8Array(await subtle.exportKey('raw', who.publicKey));
    const once = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
    const oncePublic = new Uint8Array(await subtle.exportKey('raw', once.publicKey));
    const answer = async (phoneHelloBytes: Uint8Array = hello) => {
        const deskHello = frame(KIND.deskHello, cat(new Uint8Array(32), oncePublic));
        const t2 = cat(phoneHelloBytes, deskHello);
        const shared = await agree(once.privateKey, phoneHelloBytes.slice(55, 120));
        const keys = await helloKeys(new Secrets(), await earlySecret(secret?.slice()), shared, t2);
        const t3 = cat(t2, publicKey);
        const sig = new Uint8Array(await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, who.privateKey, await signedText('desk', t3)));
        const t5 = cat(t3, sig, await finished(keys.desk, cat(t3, sig)));
        return { deskHello, deskAuth: await seal(keys.desk, 0, KIND.deskAuth, t5.slice(t2.length)), keys, t5, app: await appKeys(new Secrets(), keys.master, t5) };
    };
    return { publicKey, answer };
}
const ROOM = new Uint8Array(16).fill(7);

/** 밖에서 쓰는 길로 맺은 연결과, PC 가 잠글 열쇠 */
async function joined() {
    const who = await makeIdentity();
    let waiting = await resume(ROOM, v('d_id_pub'), who);
    const pc = await desk(waiting.hello);
    waiting = await resume(ROOM, pc.publicKey, who);
    const said = await pc.answer(waiting.hello);
    const { auth, session } = await waiting.finish(said.deskHello, said.deskAuth);
    const from = await Lane.of(said.app.desk);
    /** PC 의 첫 말 — 열렸다 */
    const ready = async () => session.hear(await from.seal(KIND.sealed, unhex('20')));
    return { ready, session, auth, said, who, say: (plain: Uint8Array) => from.seal(KIND.sealed, plain), reads: await Lane.of(said.app.phone) };
}

test('밖의 길: 짝짓기는 QR 에 든 PC 와만 맺고, 숫자와 폰의 서명이 맞다', async () => {
    const who = await makeIdentity();
    const secret = new Uint8Array(32).fill(3);
    const qr = { room: ROOM, secret: secret.slice(), desk: new Uint8Array(32) };
    const first = await pair(qr, who);
    assert.deepEqual(qr.secret, new Uint8Array(32)); // 비밀은 시작하며 지워진다
    const pc = await desk(first.hello, secret);
    const wrong = await pc.answer();
    assert.equal(await where(first.finish(wrong.deskHello, wrong.deskAuth)), 'key');

    const waiting = await pair({ room: ROOM, secret: secret.slice(), desk: await sha256(pc.publicKey) }, who);
    const said = await pc.answer(waiting.hello);
    const { auth, session } = await waiting.finish(said.deskHello, said.deskAuth);
    const plain = await open(said.keys.phone, 0, KIND.phoneAuth, auth);
    const t6 = cat(said.t5, plain.slice(0, 65));
    assert.equal(hex(plain.slice(0, 65)), hex(who.publicKey));
    assert.ok(await isSigned(who.publicKey, plain.slice(65, 129), await signedText('phone', t6)));
    assert.equal(hex(session.conn), hex(await sha256(cat(said.t5, plain))));
    assert.equal(session.digits, await sixDigits(said.keys.master, cat(said.t5, plain)));
    assert.match(session.digits ?? '', /^\d{6}$/);
});

test('맺기: 어긋나면 폰의 신원이 나가지 않고, 한 번 쓰면 끝이다', async () => {
    const who = await makeIdentity();
    const waiting = await resume(ROOM, v('d_id_pub'), who);
    const pc = await desk(waiting.hello);
    const said = await pc.answer();
    assert.equal(await where(waiting.finish(said.deskHello, said.deskAuth)), 'key');
    assert.equal(await where(waiting.finish(said.deskHello, said.deskAuth)), 'spent');

    const hellos: [string, (b: Uint8Array) => Uint8Array, string][] = [
        ['짧음', (b) => frame(KIND.deskHello, b.slice(6, -1)), 'hello'],
        ['긺', (b) => frame(KIND.deskHello, cat(b.slice(6), [0])), 'hello'],
        ['다른 종류', (b) => frame(KIND.deskAuth, b.slice(6)), 'kind'],
        ['누른 점', (b) => frame(KIND.deskHello, cat(b.slice(6, 38), [2], b.slice(39))), 'once'],
        ['곡선 밖의 점', (b) => frame(KIND.deskHello, cat(b.slice(6, 38), [4], new Uint8Array(64).fill(1))), 'once'],
        ['길이가 다름', (b) => cat(b, [0]), 'frame'],
        ['다른 판', (b) => cat([2], b.slice(1)), 'frame'],
        ['빈 것', () => new Uint8Array(0), 'frame'],
    ];
    for (const [name, change, want] of hellos) {
        const next = await resume(ROOM, pc.publicKey, who);
        const good = await pc.answer(next.hello);
        assert.equal(await where(next.finish(change(good.deskHello), good.deskAuth)), want, name);
    }
    // 다른 폰의 첫 묶음에 한 답
    const other = await resume(ROOM, pc.publicKey, who);
    assert.equal(await where(other.finish(said.deskHello, said.deskAuth)), 'open');

    const closed = await resume(ROOM, pc.publicKey, who);
    closed.close();
    assert.equal(await where(closed.finish(said.deskHello, said.deskAuth)), 'spent');
});

test('맺기마다 난수와 한 번 쓰는 열쇠가 새것이고, 비밀 열쇠는 꺼낼 수 없다', async () => {
    const who = await makeIdentity();
    assert.equal(who.secret.extractable, false);
    await assert.rejects(subtle.exportKey('pkcs8', who.secret));
    const [a, b] = [await resume(ROOM, who.publicKey, who), await resume(ROOM, who.publicKey, who)];
    assert.equal(a.hello.length, 6 + 114);
    assert.notEqual(hex(a.hello.slice(23, 55)), hex(b.hello.slice(23, 55)));
    assert.notEqual(hex(a.hello.slice(55)), hex(b.hello.slice(55)));
    assert.equal(hex(a.hello.slice(0, 23)), hex(cat(unhex('010100000072'), [2], ROOM)));
    assert.equal(await where(resume(new Uint8Array(15), who.publicKey, who)), 'room');
    assert.equal(await where(resume(ROOM, who.publicKey.slice(1), who)), 'key');
});

test('연결: 하나라도 어긋나면 두 방향이 모두 끝난다', async () => {
    const breaks: [string, (c: Awaited<ReturnType<typeof joined>>) => Promise<unknown>, string][] = [
        ['풀리지 않는 묶음', (c) => c.session.hear(frame(KIND.sealed, new Uint8Array(40))), 'open'],
        ['되풀이한 묶음', async (c) => { const f = await c.say(unhex('20')); await c.session.hear(f); return c.session.hear(f); }, 'open'],
        ['베낄 수 없는 묶음', async (c) => { const f = await c.say(unhex('20')); structuredClone(f.buffer, { transfer: [f.buffer] }); return c.session.hear(f); }, 'crypto'],
        ['묶음이 아닌 것', (c) => c.session.hear(undefined as unknown as Uint8Array), 'crypto'],
        ['건너뛴 묶음', async (c) => { await c.say(unhex('20')); return c.session.hear(await c.say(unhex('20'))); }, 'open'],
        ['다른 종류의 묶음', (c) => c.session.hear(frame(KIND.deskAuth, new Uint8Array(40))), 'kind'],
        ['짧은 묶음', (c) => c.session.hear(new Uint8Array(3)), 'frame'],
        ['읽을 수 없는 속글', async (c) => c.session.hear(await c.say(unhex('7f'))), 'kind'],
        ['보낼 수 없는 메시지', async (c) => { await c.ready(); return c.session.tell({ kind: 'deny', id: -1, n: new Uint8Array(32) }); }, 'id'],
    ];
    for (const [name, act, want] of breaks) {
        const c = await joined();
        assert.equal(await where(act(c)), want, name);
        assert.ok(c.session.closed, name);
        assert.equal(await where(c.session.tell({ kind: 'json', text: '1' })), 'spent', name);
        assert.equal(await where(c.session.hear(await c.say(unhex('20')))), 'spent', name);
    }
});

test('연결: 함께 불러도 부른 차례대로 번호를 잡고 그 차례대로 끝난다', async () => {
    const c = await joined();
    await c.ready();
    const done: number[] = [];
    const sizes = [90_000, 10, 60_000, 0, 30_000];
    const sent = await Promise.all(sizes.map((size, i) =>
        c.session.tell({ kind: 'json', text: `"${'x'.repeat(size)}"` }).then((f) => { done.push(i); return f; })));
    assert.deepEqual(done, [0, 1, 2, 3, 4]);
    for (const [i, f] of sent.entries()) assert.equal((await c.reads.open(KIND.sealed, f)).length, sizes[i] + 3);

    const frames = [];
    for (const size of sizes) frames.push(await c.say(cat([1], utf8(JSON.stringify('y'.repeat(size))))));
    const got = await Promise.all(frames.map((f) => c.session.hear(f)));
    assert.deepEqual(got.map((m) => m.kind === 'json' && String(m.value).length), sizes);

    // 한 방향이 어긋나는 사이에 잠그던 것도 내보내지 않는다
    const real = await Lane.of(new Uint8Array(32));
    const sends = { seal: async (kind: Kind, plain: Uint8Array) => { const f = await real.seal(kind, plain); session.close(); return f; }, close() {} } as unknown as Lane;
    const pc = await Lane.of(new Uint8Array(32));
    const session: PhoneSession = new PhoneSession({ sends, opens: real }, new Secrets(), new Uint8Array(32), new Uint8Array(65), null);
    await session.hear(await pc.seal(KIND.sealed, unhex('20')));
    assert.equal(await where(session.tell({ kind: 'json', text: '1' })), 'spent');
});

test('연결: 번호가 2^20 에 닿으면 끝난다', async () => {
    const traffic = new Uint8Array(32).fill(1);
    const [sends, opens] = [await Lane.of(traffic), await Lane.of(traffic)];
    sends.next = COUNT_MAX - 1;
    const session = new PhoneSession({ sends, opens }, new Secrets(), new Uint8Array(32), new Uint8Array(65), null);
    await session.hear(await (await Lane.of(traffic)).seal(KIND.sealed, unhex('20')));
    await session.tell({ kind: 'json', text: '1' });
    assert.equal(await where(session.tell({ kind: 'json', text: '1' })), 'count');
    assert.ok(session.closed);
});

/** PC 의 말과 폰의 말. 차례를 보는 데에는 갈래와 `n` 만 쓰인다 */
const N = (x: number) => new Uint8Array(32).fill(x);
const ANSWER: Answer = { credential: N(0), auth: N(0), client: N(0), signature: N(0), user: N(0) };
const FROM_DESK: Record<string, Uint8Array> = {
    json: unhex('0131'), ask: cat([0x02], new Uint8Array(8), N(1), lp(utf8('s')), [1]), ready: unhex('20'), locked: cat([0x21], N(1)),
    enroll: cat([0x22], N(1), new Uint8Array(16)), paired: cat([0x23], ROOM), result: cat([0x24], new Uint8Array(8), N(1), [1]),
};
const FROM_PHONE: Record<string, ToDesk> = {
    json: { kind: 'json', text: '1' }, drawn: { kind: 'drawn', id: 0, n: N(1), shown: N(0) }, deny: { kind: 'deny', id: 0, n: N(1) },
    approve: { kind: 'approve', id: 0, n: N(1), answer: ANSWER }, enrolled: { kind: 'enrolled', n: N(1), auth: N(0), client: N(0) },
    unlock: { kind: 'unlock', n: N(1), answer: ANSWER }, paired_ok: { kind: 'paired_ok' },
    'enrolled 다른 n': { kind: 'enrolled', n: N(2), auth: N(0), client: N(0) }, 'unlock 다른 n': { kind: 'unlock', n: N(2), answer: ANSWER },
};

/** 브라우저의 풀기를 붙잡아 둔다. 돌려준 것을 부르면 놓는다 */
function slowOpen(t: TestContext): () => void {
    let go = () => undefined as void;
    const held = new Promise<void>((done) => { go = done; });
    const real = subtle.decrypt.bind(subtle);
    t.mock.method(subtle, 'decrypt', async (...a: Parameters<SubtleCrypto['decrypt']>) => { await held; return real(...a); });
    return go;
}
const settled = async (p: Promise<unknown>) => {
    let is = false;
    void p.then(() => { is = true; }, () => { is = true; });
    for (let i = 0; i < 20; i++) await new Promise((done) => setImmediate(done));
    return is;
};

test('차례: 먼저 온 것을 푸는 동안 보낸 것은 그것을 읽은 뒤의 차례로 본다', async (t) => {
    const lanes = async () => ({ sends: await Lane.of(N(1)), opens: await Lane.of(N(2)) });
    const start = async (isPair: boolean) => {
        const session = new PhoneSession(await lanes(), new Secrets(), N(9), N(8), isPair ? '123456' : null);
        const from = await Lane.of(N(2));
        return { session, say: (plain: Uint8Array) => from.seal(KIND.sealed, plain) };
    };
    /** 온 것을 푸는 동안 보내면, 온 것이 제 차례가 아니라 끝나고 보낼 것도 나가지 않는다 */
    const early = async (c: Awaited<ReturnType<typeof start>>, came: Uint8Array, said: ToDesk) => {
        const go = slowOpen(t);
        const hearing = c.session.hear(await c.say(came));
        const telling = c.session.tell(said);
        const places = Promise.all([where(hearing), where(telling)]);
        assert.equal(await settled(telling), false);
        go();
        assert.deepEqual(await places, ['turn', 'spent']);
        assert.equal(c.session.closed, true);
        t.mock.restoreAll();
    };
    const pairing = await start(true);
    await pairing.session.hear(await pairing.say(FROM_DESK.enroll));
    await early(pairing, FROM_DESK.paired, FROM_PHONE.enrolled);
    const locked = await start(false);
    await locked.session.hear(await locked.say(FROM_DESK.locked));
    await early(locked, FROM_DESK.ready, FROM_PHONE.unlock);
    // 열린 동안 온 잠김을 아직 읽지 않았어도 마찬가지다
    const open = await start(false);
    await open.session.hear(await open.say(FROM_DESK.ready));
    const go = slowOpen(t);
    const both = [open.session.hear(await open.say(FROM_DESK.locked)), open.session.tell(FROM_PHONE.json)].map((p) => where(p));
    go();
    assert.deepEqual(await Promise.all(both), ['ok', 'turn']);
    t.mock.restoreAll();

    // 제 차례대로면 기다리지 않고 함께 불러도 모두 된다
    for (const [isPair, steps] of [
        [true, ['enroll', '>enrolled', 'paired', '>paired_ok']], [false, ['locked', '>unlock', 'ready', '>json', 'locked', '>unlock', 'ready']],
    ] as const) {
        const c = await start(isPair);
        const came = new Map<number, Uint8Array>();
        for (const [i, s] of steps.entries()) if (s[0] !== '>') came.set(i, await c.say(FROM_DESK[s]));
        const free = slowOpen(t);
        const all = steps.map((s, i) => where(s[0] === '>' ? c.session.tell(FROM_PHONE[s.slice(1)]) : c.session.hear(came.get(i)!)));
        free();
        assert.deepEqual(await Promise.all(all), steps.map(() => 'ok'));
        t.mock.restoreAll();
    }
});

test('차례: 메시지를 읽는 동안 부른 쪽의 코드가 돌아도 먼저 부른 것이 먼저다', async () => {
    const session = new PhoneSession({ sends: await Lane.of(N(1)), opens: await Lane.of(N(2)) }, new Secrets(), N(9), N(8), null);
    const from = await Lane.of(N(2));
    await session.hear(await from.seal(KIND.sealed, FROM_DESK.ready));
    const locked = await from.seal(KIND.sealed, FROM_DESK.locked);
    const done: string[] = [];
    let hearing: Promise<unknown> = Promise.resolve();
    // 칸을 읽는 자리에서 `hear` 를 부른다. 나중에 부른 것이므로, 보내기는 아직 열린 때의 차례다
    const telling = session.tell({ kind: 'json', get text() { hearing = session.hear(locked).then(() => done.push('hear')); return '1'; } }).then(() => done.push('tell'));
    await telling;
    await hearing;
    assert.deepEqual(done, ['tell', 'hear']);

    // 적을 수 없는 메시지도 제 차례에 어긋난다. 먼저 온 것은 읽힌다
    const unlocked = session.tell(FROM_PHONE.unlock);
    const hears = session.hear(await from.seal(KIND.sealed, FROM_DESK.ready));
    const bad = where(session.tell({ kind: 'json', text: '1.5' }));
    assert.deepEqual([await where(unlocked), await where(hears), await bad, session.closed], ['ok', 'ok', 'json', true]);
});

test('신원: 밖에서 받은 것이 꺼낼 수 없는 P-256 서명 열쇠와 그 점의 꼴이 아니면 맺기를 시작하지 않는다', async () => {
    const good = await makeIdentity();
    const made = async (name: string, namedCurve: string, extractable: boolean, uses: KeyUsage[]) =>
        await subtle.generateKey({ name, namedCurve }, extractable, uses) as CryptoKeyPair;
    const key = await made('ECDSA', 'P-256', false, ['sign', 'verify']);
    const bad: [string, unknown][] = [
        ['짧은 점', { ...good, publicKey: good.publicKey.slice(1) }], ['긴 점', { ...good, publicKey: cat(good.publicKey, [0]) }],
        ['곡선 밖의 점', { ...good, publicKey: cat([4], new Uint8Array(64)) }], ['곡선 밖의 점 2', { ...good, publicKey: cat([4], N(1), N(1)) }],
        ['33바이트로 누른 점', { ...good, publicKey: cat([2 + (good.publicKey[64] & 1)], good.publicKey.slice(1, 33)) }],
        ['누른 점', { ...good, publicKey: cat([2], good.publicKey.slice(1)) }], ['바이트가 아님', { ...good, publicKey: [...good.publicKey] }],
        ['점이 없음', { secret: good.secret }], ['열쇠가 없음', { publicKey: good.publicKey }], ['열쇠가 아님', { ...good, secret: {
            type: 'private', extractable: false, usages: ['sign'], algorithm: { name: 'ECDSA', namedCurve: 'P-256' } } }],
        ['꺼낼 수 있음', { ...good, secret: (await made('ECDSA', 'P-256', true, ['sign', 'verify'])).privateKey }],
        ['다른 곡선', { ...good, secret: (await made('ECDSA', 'P-384', false, ['sign', 'verify'])).privateKey }],
        ['다른 쓰임', { ...good, secret: (await made('ECDH', 'P-256', false, ['deriveBits'])).privateKey }],
        ['공개 열쇠', { ...good, secret: key.publicKey }],
    ];
    const desk = new Uint8Array(32);
    for (const [name, who] of bad) {
        const secret = N(3);
        assert.equal(await where(resume(ROOM, v('d_id_pub'), who as remote.Identity)), 'identity', name);
        assert.equal(await where(pair({ room: ROOM, secret, desk }, who as remote.Identity)), 'identity', name);
        assert.deepEqual(secret, new Uint8Array(32), name); // 시작하지 못해도 QR 의 비밀은 지운다
    }
    assert.equal(await where(resume(ROOM, v('d_id_pub'), good)), 'ok');
});

test('벡터: 제품 코드는 시험의 값을 들이지 않는다', () => {
    const files = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
        e.isDirectory() ? (['node_modules', '.next'].includes(e.name) ? [] : files(join(dir, e.name))) : /\.[cm]?[jt]sx?$/.test(e.name) ? [join(dir, e.name)] : []);
    const all = files('apps/web');
    assert.ok(all.some((f) => f.endsWith('lib/remote/index.ts')));
    const secrets = [...INPUTS.values()].filter((x) => x.length >= 32);
    for (const f of all) {
        const said = readFileSync(f, 'utf8');
        assert.ok(!/remote-vectors|test vector/.test(said) && !secrets.some((x) => said.includes(x)), f);
    }
});

test('차례: 규격의 표에 있는 것만 오가고, 나머지는 연결을 끝낸다', async () => {
    const open = { hears: ['json', 'ask', 'result', 'locked'], tells: ['json', 'drawn', 'approve', 'deny'] };
    // 거기까지 온 길(`<` 는 PC 의 말, `>` 는 폰의 말)과, 거기서 되는 것 모두
    const places: [string, string, { hears: string[]; tells: string[] }][] = [
        ['pair', '', { hears: ['enroll'], tells: [] }],
        ['pair', '<enroll', { hears: [], tells: ['enrolled'] }],
        ['pair', '<enroll >enrolled', { hears: ['paired'], tells: [] }],
        ['pair', '<enroll >enrolled <paired', { hears: [], tells: ['paired_ok'] }],
        ['pair', '<enroll >enrolled <paired >paired_ok', { hears: [], tells: [] }],
        ['resume', '', { hears: ['ready', 'locked'], tells: [] }],
        ['resume', '<ready', open],
        ['resume', '<ready <ask >drawn >approve <result', open],
        ['resume', '<locked', { hears: [], tells: ['unlock'] }],
        ['resume', '<ready <locked', { hears: [], tells: ['unlock'] }],
        ['resume', '<locked >unlock', { hears: ['ready', 'locked'], tells: [] }],
        ['resume', '<locked >unlock <locked', { hears: [], tells: ['unlock'] }],
        ['resume', '<locked >unlock <ready', open],
    ];
    const traffic = N(5);
    for (const [how, path, can] of places) {
        const at = async () => {
            const pc = await Lane.of(traffic);
            const session = new PhoneSession({ sends: await Lane.of(traffic), opens: await Lane.of(traffic) }, new Secrets(), N(0), new Uint8Array(65), how === 'pair' ? '012345' : null);
            const go = async (step: string) => (step[0] === '<' ? session.hear(await pc.seal(KIND.sealed, FROM_DESK[step.slice(1)])) : session.tell(FROM_PHONE[step.slice(1)]));
            for (const step of path.split(' ').filter(Boolean)) await go(step);
            return { session, go };
        };
        const all = [...Object.keys(FROM_DESK).map((k) => `<${k}`), ...Object.keys(FROM_PHONE).map((k) => `>${k}`)];
        for (const step of all) {
            const ok = (step[0] === '<' ? can.hears : can.tells).includes(step.slice(1));
            const c = await at();
            assert.equal(await where(c.go(step)), ok ? 'ok' : 'turn', `${how}: ${path} 뒤의 ${step}`);
            assert.equal(c.session.closed, !ok);
        }
    }
});

/**
 * 브라우저에 넘긴 비밀(`given`)과 브라우저가 돌려준 비밀(`made`)을 모두 적는다. 마침 확인과 바인더는 비밀이 아니라 뺀다.
 * `fail` 번째로 부른 브라우저의 함수는 실패한다. 함께 돌던 것은 그 뒤에 끝난다
 */
function watch(t: TestContext, who: remote.Identity, fail = 0) {
    const given: Uint8Array[] = [];
    const made: { bytes: Uint8Array; name: string }[] = [];
    const named = new Map<CryptoKey, string>();
    const lanes: Lane[] = [];
    const atSign: number[][] = [];
    const count = (all: Uint8Array[]) => all.filter((b) => b.some((x) => x !== 0)).length;
    const left = () => [count(given), count(made.map((m) => m.bytes))];
    let calls = 0;
    let going = 0;
    const busy = <A extends unknown[], T>(work: (...a: A) => Promise<T>) => async (...a: A): Promise<T> => {
        going += 1;
        try {
            return await work(...a);
        } finally {
            going -= 1;
        }
    };
    /** 부른 브라우저의 함수가 모두 끝나고, 그것을 기다리던 코드까지 멈출 때까지. 시계를 보지 않는다 */
    const rest = async () => {
        do await new Promise((r) => setImmediate(r));
        while (going > 0);
    };
    const turn = async () => {
        if (++calls === fail) throw new Error('브라우저');
        if (fail) await new Promise((r) => setImmediate(r));
    };
    const real = Object.fromEntries(
        (['importKey', 'sign', 'deriveBits', 'generateKey', 'encrypt', 'decrypt', 'verify', 'digest'] as const).map((n) => [n, subtle[n].bind(subtle)]),
    ) as unknown as SubtleCrypto;
    for (const n of ['generateKey', 'encrypt', 'decrypt', 'verify', 'digest'] as const) {
        t.mock.method(subtle, n, busy(async (...a: unknown[]) => { await turn(); return (real[n] as (...a: unknown[]) => unknown)(...a); }));
    }
    t.mock.method(subtle, 'importKey', busy(async (...a: Parameters<typeof real.importKey>) => {
        const [, data, how] = a as unknown as [string, Uint8Array, { name?: string } | string];
        const isSecret = how === 'AES-GCM' || (how as { name?: string }).name === 'HMAC';
        if (isSecret) given.push(data);
        const name = made.find((m) => m.bytes.length === data.length && m.bytes.every((x, i) => x === data[i]))?.name ?? '';
        const key = await turn().then(() => real.importKey(...a));
        if (isSecret) named.set(key, name);
        return key;
    }));
    t.mock.method(subtle, 'deriveBits', busy(async (...a: Parameters<typeof real.deriveBits>) => {
        await turn();
        const b = await real.deriveBits(...a);
        made.push({ bytes: new Uint8Array(b), name: 'ecdhe' });
        return b;
    }));
    t.mock.method(subtle, 'sign', busy(async (how: AlgorithmIdentifier, key: CryptoKey, data: Uint8Array<ArrayBuffer>) => {
        if (key === who.secret) atSign.push(left());
        else given.push(data);
        const name = /omk-remote v1 ([a-z ]+)/.exec(text(data))?.[1] ?? 'extract';
        await turn();
        const b = await real.sign(how, key, data);
        if (key !== who.secret && named.get(key) !== 'finished') made.push({ bytes: new Uint8Array(b), name });
        return b;
    }));
    const of = Lane.of.bind(Lane);
    t.mock.method(Lane, 'of', async (traffic: Uint8Array) => {
        const lane = await of(traffic);
        lanes.push(lane);
        return lane;
    });
    /** 아직 iv 를 쥔 방향의 수 */
    const open = () => count(lanes.map((l) => l.nonce(0)));
    return { left, atSign, given, made, open, rest, calls: () => calls };
}

test('비밀은 마지막으로 쓴 그 자리에서 지워진다', async (t) => {
    const who = await makeIdentity();
    const secret = N(3);
    const pc = await desk((await resume(ROOM, v('d_id_pub'), who)).hello, secret);
    const begin = async () => {
        const qr = { room: ROOM, secret: secret.slice(), desk: await sha256(pc.publicKey) };
        const seen = watch(t, who);
        const waiting = await pair(qr, who);
        assert.deepEqual(qr.secret, N(0));
        // 남은 것은 첫 열쇠뿐이다
        assert.deepEqual(seen.left(), [0, 1]);
        t.mock.restoreAll();
        return { waiting, seen };
    };

    const { waiting } = await begin();
    const said = await pc.answer(waiting.hello);
    const seen = watch(t, who);
    const { session } = await waiting.finish(said.deskHello, said.deskAuth);
    t.mock.restoreAll();
    assert.ok(seen.given.length > 10 && seen.made.length > 10);
    // 폰이 서명할 때는 폰 쪽 맺기 열쇠와 `master` 만, 다 맺은 뒤에는 연결의 두 방향만 남는다
    assert.deepEqual(seen.atSign, [[0, 2]]);
    assert.deepEqual([...seen.left(), seen.open()], [0, 0, 2]);
    assert.ok(!session.closed);

    // 어긋나거나 그만두어도 남지 않는다
    const broken = (await begin()).waiting;
    const bad = await pc.answer(broken.hello);
    bad.deskAuth[bad.deskAuth.length - 1] ^= 1;
    const failed = watch(t, who);
    assert.equal(await where(broken.finish(bad.deskHello, bad.deskAuth)), 'open');
    t.mock.restoreAll();
    assert.deepEqual(failed.left(), [0, 0]);
    const given = await begin();
    given.waiting.close();
    assert.deepEqual(given.seen.left(), [0, 0]);

    // 끝난 연결은 열쇠를 놓는다
    const secrets = new Secrets();
    const lanes = { sends: secrets.keep(await Lane.of(N(1))), opens: secrets.keep(await Lane.of(N(1))) };
    new PhoneSession(lanes, secrets, N(0), new Uint8Array(65), null).close();
    for (const lane of [lanes.sends, lanes.opens]) {
        assert.equal(hex(lane.nonce(0)), '00'.repeat(12));
        assert.equal(await where(lane.seal(KIND.sealed, N(0))), 'spent');
    }
});

test('어디서 실패하거나 그만두어도 그때까지 만든 비밀이 남지 않는다', async (t) => {
    const who = await makeIdentity();
    const secret = N(3);
    const pc = await desk((await resume(ROOM, v('d_id_pub'), who)).hello, secret);
    const known = await sha256(pc.publicKey);
    const begin = () => pair({ room: ROOM, secret: secret.slice(), desk: known }, who);

    // 처음부터 끝까지 브라우저의 함수를 부르는 자리마다 거기서 실패하게 한다
    for (const part of ['start', 'finish'] as const) {
        for (let at = 1; ; at++) {
            const waiting = part === 'finish' ? await begin() : null;
            const said = waiting && await pc.answer(waiting.hello);
            const seen = watch(t, who, at);
            const e = await where(waiting && said ? waiting.finish(said.deskHello, said.deskAuth) : begin().catch((x: unknown) => {
                throw x instanceof RemoteError ? x : new RemoteError('crypto');
            }));
            await seen.rest();
            t.mock.restoreAll();
            if (e === 'ok') {
                assert.ok(at > (part === 'start' ? 10 : 50), `${part} ${at}`);
                break;
            }
            assert.deepEqual([...seen.left(), seen.open()], [0, 0, 0], `${part} 의 ${at} 번째`);
        }
    }

    // 맺는 사이에 그만두면 맺지 못하고, 늦게 생긴 것도 지운다
    const all = await begin();
    const whole = watch(t, who);
    const first = await pc.answer(all.hello);
    const before = whole.calls();
    await all.finish(first.deskHello, first.deskAuth);
    const calls = whole.calls() - before;
    t.mock.restoreAll();
    for (let at = 1; at <= calls; at++) {
        const waiting = await begin();
        const said = await pc.answer(waiting.hello);
        const seen = watch(t, who, Infinity);
        const made = where(waiting.finish(said.deskHello, said.deskAuth));
        while (seen.calls() < at) await new Promise((r) => setImmediate(r));
        waiting.close();
        assert.notEqual(await made, 'ok', `${at} 번째에 그만둠`);
        await seen.rest();
        t.mock.restoreAll();
        assert.deepEqual([...seen.left(), seen.open()], [0, 0, 0], `${at} 번째에 그만둠`);
    }

    // 이미 맺은 연결은 기다리던 것을 닫아도 그대로다
    const done = await begin();
    const said = await pc.answer(done.hello);
    const { session } = await done.finish(said.deskHello, said.deskAuth);
    done.close();
    await session.hear(await seal(said.app.desk, 0, KIND.sealed, cat([0x22], N(1), new Uint8Array(16))));
    assert.ok(!session.closed);
});

test('QR 과 여섯 자리의 원본도 지워진다', async (t) => {
    const copies: Uint8Array[] = [];
    const from = Uint8Array.from.bind(Uint8Array) as (...a: unknown[]) => Uint8Array;
    t.mock.method(Uint8Array, 'from', (...a: unknown[]) => { const b = from(...a); copies.push(b); return b; });
    const said = Buffer.concat([cat([1], v('room'), N(1), v('psk'))]).toString('base64url');
    assert.equal(hex(readQr(`omk1.${said}`).secret), hex(v('psk')));
    assert.throws(() => readQr(`omk1.${Buffer.concat([cat([2], v('room'), N(1), v('psk'))]).toString('base64url')}`));
    assert.deepEqual(copies.filter((b) => b.length === 81).map((b) => b.every((x) => x === 0)), [true, true]);
    t.mock.restoreAll();

    const slice = Uint8Array.prototype.slice;
    /** `work` 에서 `size` 바이트로 잘라 낸 것 모두 */
    const cut = async (size: number, work: () => Promise<unknown>) => {
        const all: Uint8Array[] = [];
        t.mock.method(Uint8Array.prototype, 'slice', function (this: Uint8Array, ...a: number[]) {
            const b = slice.apply(this, a);
            if (b.length === size) all.push(b);
            return b;
        });
        await work();
        t.mock.restoreAll();
        return all.map((b) => b.every((x) => x === 0));
    };
    const eights = await cut(8, async () => assert.match(await sixDigits(N(4), N(5)), /^\d{6}$/));
    assert.ok(eights.length > 0 && eights.every(Boolean));
    // 방의 길이가 틀려 시작하지 못해도 QR 의 비밀은 남지 않는다
    const who = await makeIdentity();
    const qr = { room: new Uint8Array(15), desk: new Uint8Array(31), secret: N(3) };
    assert.deepEqual(await cut(32, async () => assert.equal(await where(pair(qr, who)), 'room')), [true]);
    assert.deepEqual(qr.secret, N(0));
});

test('부른 뒤에 부른 쪽이 값을 바꿔도 부를 때의 것으로 한다', async () => {
    const wipe = (...all: Uint8Array[]) => all.forEach((b) => b.fill(0xee));
    // 짝짓기와 다시 잇기에 준 것, 폰의 신원, 보낼 첫 묶음, PC 의 두 묶음
    const own = await makeIdentity();
    for (const how of ['pair', 'resume'] as const) {
        const pc = await desk(new Uint8Array(0), how === 'pair' ? N(3) : undefined);
        const who = { secret: own.secret, publicKey: own.publicKey.slice() };
        const [room, secret, known, key] = [ROOM.slice(), N(3), await sha256(pc.publicKey), pc.publicKey.slice()];
        const starting = how === 'pair' ? pair({ room, secret, desk: known }, who) : resume(room, key, who);
        wipe(room, secret, known, key, who.publicKey);
        Object.assign(who, { secret: null, publicKey: null });
        const waiting = await starting;
        const hello = waiting.hello.slice();
        assert.equal(hex(hello.slice(7, 23)), hex(ROOM));
        wipe(waiting.hello);
        const said = await pc.answer(hello);
        const made = waiting.finish(said.deskHello, said.deskAuth);
        wipe(said.deskHello, said.deskAuth);
        const auth = await open(said.keys.phone, 0, KIND.phoneAuth, (await made).auth);
        assert.equal(hex(auth.slice(0, 65)), hex(own.publicKey));
    }

    // 보내는 것. 검사한 것과 나가는 것이 같다
    const c = await joined();
    await c.ready();
    /** 부르고, 바로 바꾸고, 나간 것을 연다 */
    const sent = async (make: () => ToDesk, change: (m: never) => void) => {
        const wanted = await write(make());
        const m = make();
        const going = [c.session.tell({ kind: 'json', text: '0' }), c.session.tell(m)];
        change(m as never);
        const [, got] = await Promise.all(going);
        c.reads.next++;
        assert.equal(hex(await c.reads.open(KIND.sealed, got)), hex(wanted));
    };
    const answer = (): Answer => ({ credential: N(1), auth: N(2), client: N(3), signature: N(4), user: N(5) });
    await sent(() => ({ kind: 'json', text: '{"a":[1]}' }), (m: { text: string }) => { m.text = '{"a":[2]}'; });
    await sent(() => ({ kind: 'drawn', id: 3, n: N(1), shown: N(2) }), (m: { shown: Uint8Array; id: number }) => { wipe(m.shown); m.id = 9; });
    await sent(() => ({ kind: 'approve', id: 3, n: N(1), answer: answer() }), (m: { n: Uint8Array; answer: Answer }) => wipe(m.n, m.answer.auth, m.answer.signature));
    await sent(() => ({ kind: 'deny', id: 3, n: N(1) }), (m: { kind: string; n: Uint8Array }) => { m.kind = 'json'; wipe(m.n); });
    await c.session.hear(await c.say(cat([0x21], N(7))));
    const unlock = { kind: 'unlock' as const, n: N(7), answer: answer() };
    const unlocking = c.session.tell(unlock);
    unlock.n = N(8);
    wipe(unlock.answer.client);
    assert.equal(hex(await c.reads.open(KIND.sealed, await unlocking)), hex(await write({ kind: 'unlock', n: N(7), answer: answer() })));

    // 읽을 때마다 달라지는 칸이라도 한 번만 읽는다
    await c.session.hear(await c.say(cat([0x21], N(7))));
    let reads = 0;
    const shifty = { kind: 'unlock' as const, get n() { return reads++ ? N(8) : N(7); }, answer: answer() };
    assert.equal(hex((await c.reads.open(KIND.sealed, await c.session.tell(shifty))).slice(1, 33)), hex(N(7)));
    assert.equal(reads, 1);

    // 듣는 것과 패스키에 넣을 값
    const ready = await c.say(unhex('20'));
    const hearing = c.session.hear(ready);
    wipe(ready);
    assert.deepEqual(await hearing, { kind: 'ready' });
    const given = () => ({ conn: N(1), credential: N(2), n: N(3), user: new Uint8Array(16).fill(4), ask: { kind: 'ask' as const, id: 7, n: N(5), session: 's', shown: N(6) } });
    for (const call of [
        (g: ReturnType<typeof given>) => remote.enrollOptions('h', g.conn, g),
        (g: ReturnType<typeof given>) => remote.unlockOptions('h', g.credential, g.conn, g.n),
        (g: ReturnType<typeof given>) => remote.approveOptions('h', g.credential, g.conn, g.ask),
    ]) {
        const wanted = await call(given());
        const g = given();
        const making = call(g);
        wipe(g.conn, g.credential, g.n, g.user, g.ask.n, g.ask.shown);
        assert.deepEqual(await making, wanted);
    }
});

test('맺기: 짝지은 PC 가 아닌 것은 그냥 끊긴 것과 갈린다', async () => {
    const who = await makeIdentity();
    const kindOf = async (p: Promise<unknown>) => {
        const e = await p.then(() => null, (x: unknown) => x);
        assert.ok(e instanceof RemoteError);
        return [e.where, e.isOtherDesk];
    };
    const pc = await desk((await resume(ROOM, v('d_id_pub'), who)).hello);
    const other = await resume(ROOM, v('d_id_pub'), who);
    const said = await pc.answer(other.hello);
    assert.deepEqual(await kindOf(other.finish(said.deskHello, said.deskAuth)), ['key', true]);

    // 안쪽을 하나 고쳐 다시 잠근 것
    const changed = async (key: Uint8Array, change: (plain: Uint8Array) => void) => {
        const waiting = await resume(ROOM, key, who);
        const good = await pc.answer(waiting.hello);
        const plain = good.t5.slice(waiting.hello.length + good.deskHello.length);
        change(plain);
        return kindOf(waiting.finish(good.deskHello, await seal(good.keys.desk, 0, KIND.deskAuth, plain)));
    };
    assert.deepEqual(await changed(pc.publicKey, (p) => { p[70] ^= 1; }), ['signature', true]);
    assert.deepEqual(await changed(pc.publicKey, (p) => { p[160] ^= 1; }), ['finished', false]);
    // 저장한 것과 글자까지 같아도 곡선 위의 점이 아니면 공개 키의 잘못이다
    const offCurve = cat([4], new Uint8Array(64).fill(1));
    assert.deepEqual(await changed(offCurve, (p) => { p.set(offCurve); }), ['key', true]);
    // 메시지의 칸 이름이 같아도 다른 PC 라는 뜻이 아니다
    assert.deepEqual(await kindOf(write({ kind: 'unlock', n: N(0), answer: { ...ANSWER, signature: new Uint8Array(73) } })), ['signature', false]);
});

const readWhere = (plain: Uint8Array) => where((async () => readToPhone(plain))());

test('메시지: 표에 없는 것, 모자란 것, 남는 것을 거절한다', async () => {
    const n = new Uint8Array(32);
    const idBytes = new Uint8Array(8);
    const good: [string, Uint8Array][] = [
        ['ask', cat([0x02], idBytes, n, lp(utf8('s')), [1])], ['ready', unhex('20')], ['locked', cat([0x21], n)],
        ['enroll', cat([0x22], n, new Uint8Array(16))], ['paired', cat([0x23], new Uint8Array(16))], ['result', cat([0x24], idBytes, n, [1])],
    ];
    for (const [name, plain] of good) {
        assert.equal(await readWhere(plain), 'ok', name);
        if (name !== 'ask') {
            assert.notEqual(await readWhere(plain.slice(0, -1)), 'ok', `${name} 모자람`);
            assert.equal(await readWhere(cat(plain, [0])), 'rest', `${name} 남음`);
        }
    }
    assert.equal(await readWhere(new Uint8Array(0)), 'kind');
    // 폰이 보내는 갈래와 빈 번호는 받지 않는다
    for (const kind of [0x00, 0x03, 0x04, 0x05, 0x06, 0x25, 0x30, 0x31, 0x32, 0xff]) {
        assert.equal(await readWhere(cat([kind], new Uint8Array(64))), 'kind', String(kind));
    }
    assert.equal(await readWhere(cat([0x24], idBytes, n, [2])), 'taken');
    assert.equal(await readWhere(cat([0x24], unhex('0020000000000000'), n, [1])), 'id');
    assert.equal(await readWhere(cat([0x02], idBytes, n, lp(new Uint8Array(0)), [1])), 'session');
    assert.equal(await readWhere(cat([0x02], idBytes, n, lp(unhex('ff')), [1])), 'session');
    assert.equal(await readWhere(cat([0x02], idBytes, n, unhex('ffffffff'), [1])), 'session');
});

test('메시지: 세션 이름은 받은 바이트 그대로 서명하는 글에 들어간다', async () => {
    const session = cat(unhex('efbbbf'), utf8('이름'));
    const ask = readToPhone(cat([0x02], new Uint8Array(40), lp(session), [1])) as Ask;
    const said = await approveText(new Uint8Array(32), ask);
    assert.ok(hex(said).includes(hex(lp(session))));
});

/** 두 쪽의 시험이 함께 쓰는 수의 글(규격 11.1). openmake_code 의 refusals.rs 와 같은 목록이다 */
const REFUSED_NUMBERS = [
    '1.0', '1.5', '-0.5', '1e3', '-0', '-1', '9007199254740992', '-10', '-9007199254740991',
    '-1.5', '-1.0', '1E3', '0e0', '1e-3', '1e999', '0.0', '-0.0', '9007199254740991.0', '18446744073709551616',
];
const TAKEN_NUMBERS = ['0', '1', '10', '9007199254740991'];

test('메시지: JSON 은 값 하나이고 수는 숫자로만 적은 0 이상 2^53-1 이하다', async () => {
    const json = (s: string) => readWhere(cat([0x01], new TextEncoder().encode(s)));
    for (const s of ['null', '0', '9007199254740991', ' {"a":[1,"99999999999999999999"]} ', '"\\ud83d\\ude00"']) {
        assert.equal(await json(s), 'ok', s);
    }
    for (const [all, want] of [[REFUSED_NUMBERS, 'json'], [TAKEN_NUMBERS, 'ok']] as const) {
        for (const s of all) for (const at of [s, `[0,${s}]`, `{"a":[{"b":${s}}]}`]) assert.equal(await json(at), want, at);
    }
    for (const s of ['5e-324', '-10.000000000000001', '{"a":1.5,"a":1}', '01', '-01', '+1', '-', '.5', '1.']) assert.equal(await json(s), 'json', s);
    // PC 쪽 시험(refusals.rs)의 글. 소수와 `-0` 은 위에서 본다
    const pc: [string, boolean][] = [
        ['{}', true], [' [null, true, "a", {"b": [0]}] ', true], ['9007199254740991', true],
        ['"9007199254740992"', true], ['', false], [' ', false], ['가', false], ['{} {}', false], ['{},', false], ['{', false], ['\u{feff}{}', false],
        ['NaN', false], ["{'a': 1}", false], ['"\\ud800"', false], ['9007199254740992', false], ['-1', false], ['-1.0', false], ['1e20', false],
        ['9007199254740992.0', false], ['18446744073709551616', false], ['1e999', false], ['{"a": [{"id": 9007199254740992}]}', false], ['{"a": [0, -1]}', false],
    ];
    for (const [s, ok] of pc) assert.equal(await json(s), ok ? 'ok' : 'json', s);
    // 묻힌 깊이는 127 까지. 읽은 값에 남지 않는, 덮인 칸의 값도 본다
    const deep = (n: number) => '['.repeat(n) + ']'.repeat(n);
    for (const [s, ok] of [
        [deep(127), true], [deep(128), false], ['{"a":'.repeat(127) + '1' + '}'.repeat(127), true], ['{"a":'.repeat(128) + '1' + '}'.repeat(128), false],
        ['[[],[[]]]'.repeat(1), true], [`[${Array(200).fill('[]').join()}]`, true], ['{"a":-1,"a":1}', false], ['{"a":"\\ud800","a":1}', false],
        ['{"a":1,"a":2}', true], ['"[[\\"{-1"', true], ['{"-1":"1e20"}', true], ['"\\\\"', true],
    ] as const) assert.equal(await json(s), ok ? 'ok' : 'json', s.slice(0, 40));
    for (const s of ['', '{} {}', '[1,]', '9007199254740992', '9007199254740993', '1e20', '1e400', '{"a":[{"b":-3}]}', '"\\ud83d"', '{"\\ud83d":1}', '\ufeff1']) {
        assert.equal(await json(s), 'json', s);
    }
    assert.equal(await readWhere(unhex('01ff')), 'json');

    // 보내는 글도 같은 규칙으로 보고, 받은 글자 그대로 나간다. 글이 아닌 것은 글로 바꾸지 않는다
    const say = (text: unknown) => where(write({ kind: 'json', text } as ToDesk));
    for (const s of [...REFUSED_NUMBERS, '', 'NaN', 'undefined', '{} {}', '"\\ud83d"', '"\ud83d"', '\ud83d', '{"\ud83d":1}', deep(128)]) assert.equal(await say(s), 'json', s);
    for (const s of [...TAKEN_NUMBERS, ' {"질문": "안녕", "id": 3} ', deep(127)]) {
        assert.equal(hex(await write({ kind: 'json', text: s })), hex(cat([1], utf8(s))));
    }
    for (const x of [1, null, undefined, { toJSON: () => 1 }, { toString: () => '1' }, Object('1')]) assert.equal(await say(x), 'json');
});

test('메시지: 보내는 칸의 길이를 지킨다', async () => {
    const n = new Uint8Array(32);
    const at = (auth: number, client: number) => where(write({ kind: 'enrolled', n, auth: new Uint8Array(auth), client: new Uint8Array(client) }));
    assert.equal(await at(1155, 4096), 'ok');
    assert.equal(await at(1156, 4096), 'auth');
    assert.equal(await at(1155, 4097), 'client');
    assert.equal(await where(write({ kind: 'deny', id: 1, n: new Uint8Array(31) })), 'n');
    assert.equal(await where(write({ kind: 'deny', id: 1.5, n })), 'id');
});

test('물음: 틀과 한 칸이라도 다르면 그리지 않는다', () => {
    const command = { text: 'ls', notes: ['n'], skill: null, folder: '/w', sandbox: true, sandboxNote: '' };
    const detail = { notes: [], lines: ['l'], blocks: [{ mark: '+', text: 't' }] };
    const base = { v: 1, id: 7, title: 't', body: 'b', command, detail: null };
    const read = (x: unknown) => readShown({ kind: 'ask', id: 7, n: new Uint8Array(32), session: 's', shown: utf8(typeof x === 'string' ? x : JSON.stringify(x)) });
    assert.deepEqual(read(base), base);
    assert.ok(read({ ...base, command: null, detail }));
    assert.ok(read({ ...base, command: { ...command, skill: '이름' } }));
    const without = (x: object, name: string) => Object.fromEntries(Object.entries(x).filter(([k]) => k !== name));
    const wrong: unknown[] = [
        ...Object.keys(base).map((k) => without(base, k)),
        ...Object.keys(command).map((k) => ({ ...base, command: without(command, k) })),
        ...Object.keys(detail).map((k) => ({ ...base, command: null, detail: without(detail, k) })),
        { ...base, more: 1 }, { ...base, command: { ...command, reach: 1 } }, { ...base, command: null, detail: { ...detail, more: 1 } },
        { ...base, v: 2 }, { ...base, v: '1' }, { ...base, id: 8 }, { ...base, title: 1 }, { ...base, body: null },
        { ...base, detail }, { ...base, command: null }, { ...base, command: [] }, { ...base, command: 'ls' },
        { ...base, command: { ...command, sandbox: 1 } }, { ...base, command: { ...command, sandbox: false } }, { ...base, command: { ...command, notes: 'n' } }, { ...base, command: { ...command, notes: [1] } },
        { ...base, command: { ...command, skill: 1 } }, { ...base, command: null, detail: { ...detail, blocks: [{ mark: '+' }] } },
        { ...base, command: null, detail: { ...detail, blocks: [{ mark: '+', text: 't', more: 1 }] } },
        // PC 쪽 시험의 것: 두 번 나온 칸, 다른 형, 칸의 차례가 맞는 배열, 숫자로만 적지 않은 수
        JSON.stringify(base).replace('"v":1', '"v":1,"v":1'), JSON.stringify(base).replace('"v":1', '"v":1,"\\u0076":1'),
        JSON.stringify(base).replace('"text":"ls"', '"text":"rm","text":"ls"'),
        ...['1.0', '1e0', '-1', '-0', '0.1e1'].map((n) => JSON.stringify(base).replace('"v":1', `"v":${n}`)), JSON.stringify(base).replace('"id":7', '"id":7.0'),
        { ...base, id: '7' }, [1, 7, 't', 'b', command, null], { ...base, command: ['ls', ['a'], null, '/w', true, ''] },
        { ...base, command: null, detail: [[], ['a'], []] }, { ...base, command: null, detail: { ...detail, blocks: [['+', 'b']] } },
        null, [], 1, '', '{', `${JSON.stringify(base)} 1`, `\ufeff${JSON.stringify(base)}`,
        JSON.stringify(without(base, 'title')).replace('{', '{"__proto__":{"title":"t"},'),
    ];
    for (const x of wrong) assert.equal(read(x), null, JSON.stringify(x));
});

test('QR: 정한 꼴만 읽는다', async () => {
    const plain = cat([1], v('room'), await sha256(v('d_id_pub')), v('psk'));
    const good = `omk1.${Buffer.from(plain).toString('base64url')}`;
    assert.deepEqual(readQr(good), { room: v('room'), desk: await sha256(v('d_id_pub')), secret: v('psk') });
    const b64 = (b: Uint8Array) => `omk1.${Buffer.from(b).toString('base64url')}`;
    for (const s of ['', 'omk1.', `#${good}`, `${good}=`, `${good}A`, `${good}\n`, ` ${good}`, good.slice(0, -1), good.replace('omk1', 'omk2'),
        good.replace('omk1.', 'OMK1.'), `${good.slice(0, -1)}+`, b64(cat([2], plain.slice(1))), b64(plain.slice(0, 80)), b64(cat(plain, [0]))]) {
        assert.throws(() => readQr(s), (e: unknown) => e instanceof RemoteError && e.where === 'qr' && !e.message.includes('omk'), s);
    }
});

test('패스키에 넣을 값', async () => {
    const conn = new Uint8Array(32).fill(1);
    const n = new Uint8Array(32).fill(2);
    const user = new Uint8Array(16).fill(3);
    const host = 'app.example.com';
    assert.deepEqual(await remote.enrollOptions(host, conn, { n, user }), {
        challenge: await sha256(enrollText(conn, n)),
        rp: { id: host, name: 'OpenMake Code' },
        user: { id: user, name: 'OpenMake Code', displayName: 'OpenMake Code' },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
        authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' },
        attestation: 'none',
        timeout: 60_000,
    });
    assert.equal(await where(remote.enrollOptions(host, conn, { n, user: new Uint8Array(15) })), 'user');
    const credential = new Uint8Array(20).fill(4);
    const get = { rpId: host, allowCredentials: [{ type: 'public-key', id: credential }], userVerification: 'required', timeout: 60_000 };
    assert.deepEqual(await remote.unlockOptions(host, credential, conn, n), { challenge: await sha256(unlockText(conn, n)), ...get });
    const ask: Ask = { kind: 'ask', id: 7, n, session: 's', shown: utf8('{}') };
    assert.deepEqual(await remote.approveOptions(host, credential, conn, ask), { challenge: await sha256(await approveText(conn, ask)), ...get });
});

test('밖의 길은 직접 만든 값의 길이와 범위도 본다', async () => {
    const who = await makeIdentity();
    const [n, user, credential] = [N(2), new Uint8Array(16), new Uint8Array(20)];
    const [room, desk] = [ROOM, N(1)];
    const size = (k: number) => new Uint8Array(k).fill(1);

    // 짝짓기. 시작하지 않아도 부른 쪽의 비밀은 지운다
    const qr = (change: object) => ({ room, desk, secret: N(3), ...change });
    for (const [change, at] of [
        [{ room: size(15) }, 'room'], [{ room: size(17) }, 'room'], [{ desk: size(31) }, 'key'], [{ desk: size(33) }, 'key'],
        [{ desk: size(0) }, 'key'], [{ secret: size(31) }, 'secret'], [{ secret: size(33) }, 'secret'], [{ secret: size(0) }, 'secret'],
    ] as const) {
        const made = qr(change);
        assert.equal(await where(pair(made, who)), at, JSON.stringify(change));
        assert.ok(made.secret.every((x) => x === 0), at);
    }
    assert.equal(await where(pair(qr({}), who)), 'ok');
    for (const key of [size(65), cat(v('d_id_pub'), [0]), size(32)]) assert.equal(await where(resume(room, key, who)), 'key');
    assert.equal(await where(resume(size(17), v('d_id_pub'), who)), 'room');

    // 패스키에 넣을 값. 어긋난 것은 그 자리에서 던지지 않고 약속이 어긋난다
    const ask = (change: object): Ask => ({ kind: 'ask', id: 7, n, session: 's', shown: utf8('{}'), ...change });
    const enroll = (conn: Uint8Array, m = n, u = user) => where(remote.enrollOptions('h', conn, { n: m, user: u }));
    const unlock = (conn: Uint8Array, m = n, c = credential) => where(remote.unlockOptions('h', c, conn, m));
    const approve = (conn: Uint8Array, change: object = {}, c = credential) => where(remote.approveOptions('h', c, conn, ask(change)));
    for (const k of [0, 31, 33]) {
        assert.deepEqual([await enroll(size(k)), await unlock(size(k)), await approve(size(k))], ['conn', 'conn', 'conn'], `${k}`);
        assert.deepEqual([await enroll(n, size(k)), await unlock(n, size(k)), await approve(n, { n: size(k) })], ['n', 'n', 'n'], `${k}`);
    }
    assert.equal(await enroll(n, n, size(17)), 'user');
    for (const [k, at] of [[0, 'credential'], [1, 'ok'], [1023, 'ok'], [1024, 'credential']] as const) {
        assert.deepEqual([await unlock(n, n, size(k)), await approve(n, {}, size(k))], [at, at], `${k}`);
    }
    for (const id of [-1, 1.5, 2 ** 53, NaN, Infinity]) assert.equal(await approve(n, { id }), 'id', `${id}`);
    for (const id of [0, 2 ** 53 - 1]) assert.equal(await approve(n, { id }), 'ok', `${id}`);
    assert.equal(await approve(n, { session: '' }), 'session');
    assert.equal(await approve(n, { session: '\ud800' }), 'text');

    // 물음은 묶음 하나로 온다. 세션 이름과 보인 것이 거기 딱 들어가는 데까지다
    const c = await joined();
    await c.ready();
    const most = 'a'.repeat(262_144 - 6 - 16 - 45 - 2);
    const plain = cat([0x02], new Uint8Array(7), [7], n, lp(utf8(most)), utf8('{}'));
    assert.equal((await c.session.hear(await c.say(plain)) as Ask).session, most);
    assert.equal(await approve(n, { session: most }), 'ok');
    assert.equal(await approve(n, { session: `${most}a` }), 'session');
    assert.equal(await approve(n, { session: most, shown: utf8('{} ') }), 'session');
});

test('밖에 내놓은 것에 난수나 열쇠를 넣는 자리가 없다', () => {
    assert.deepEqual(Object.keys(remote).sort(), [
        'FRAME_MAX', 'RemoteError', 'approveOptions', 'enrollOptions', 'makeIdentity', 'pair', 'readQr', 'readShown', 'resume', 'unlockOptions',
    ]);
    assert.equal(pair.length, 2);
    assert.equal(resume.length, 3);
});
