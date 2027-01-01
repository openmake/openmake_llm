/**
 * 폰 쪽의 원격 핵심(apps/web/lib/remote) — 규격의 벡터와 거절.
 *
 * 벡터(remote-vectors/)는 PC 쪽(openmake_code 의 crates/omk-remote)의 것과 같은 파일이다. 같은 입력에 같은 바이트가 나와야 한다.
 * 모든 줄을 이름으로 꺼내 쓰고, 끝에 남은 것이 PC 와 중계의 것뿐인지 본다.
 * 서명은 할 때마다 달라 벡터가 입력으로 준다. 서명할 글을 글자까지 견주고, 그 서명을 확인한다.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as remote from '@/lib/remote';
import { cat, frame, type Kind, KIND, lp, utf8 } from '@/lib/remote/bytes';
import {
    appKeys, earlySecret, helloKeys, PAIR, PhoneWaiting, phoneHello, readDesk, RESUME, sixDigits,
} from '@/lib/remote/handshake';
import { agree, COUNT_MAX, finished, type Hand, isSigned, label, Lane, sha256, signedText } from '@/lib/remote/keys';
import { type Answer, type Ask, readToPhone, type ToDesk, writeToDesk } from '@/lib/remote/messages';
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

const RP = v('rp_id');
const clientData = async (type: string, said: Uint8Array) => utf8(
    `{"type":"webauthn.${type}","challenge":"${Buffer.from(await sha256(said)).toString('base64url')}","origin":"${text(v('origin'))}","crossOrigin":false}`);

test('벡터 141줄 — 폰의 것은 모두 글자까지 같다', async () => {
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
        const signed: Uint8Array[] = [];
        const hand: Hand = {
            random: v(isPair ? 'p_random' : 'resume_p_random'),
            once: await onceOf(own),
            oncePublic: v(`${own}_pub`),
            publicKey: v('p_id_pub'),
            sign: async (data) => { signed.push(data); return phoneSig; },
        };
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
        const keys = await helloKeys(early, shared, t2);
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
        const app = await appKeys(keys.master, t5);
        is(`${name}.p_ap`, app.phone);
        is(`${name}.d_ap`, app.desk);

        const t6 = cat(t5, v('p_id_pub'));
        const phoneSigned = await signedText('phone', t6);
        assert.ok(await isSigned(v('p_id_pub'), phoneSig, phoneSigned));
        const phoneFinished = await finished(keys.phone, cat(t6, phoneSig));
        is(`${name}.phone_finished`, phoneFinished);
        const t8 = cat(t6, phoneSig, phoneFinished);

        // 제품의 길
        const known = async (key: Uint8Array) => hex(key) === hex(v('d_id_pub'));
        const waiting = await PhoneWaiting.start(
            isPair ? { mode: PAIR, room, secret: v('psk'), isDesk: known } : { mode: RESUME, room, isDesk: known }, hand);
        assert.equal(hex(waiting.hello), hex(hello));
        const { auth, session } = await waiting.finish(deskHello, deskAuth);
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
        // 받는 쪽도 같은 곳에서 가른다. 넘지 않은 것은 풀리지 않는 데서 멈춘다
        const received = cat(headWanted, new Uint8Array(size + 16));
        assert.equal(await where(open(back.app.desk, 0, KIND.sealed, received)), name === 'frame_max' ? 'open' : 'size');
        if (name === 'frame_max') assert.equal(hex((await seal(back.app.phone, 0, KIND.sealed, plain)).slice(0, 6)), hex(headWanted));
    }

    // 허락의 칸마다의 상한. 넘은 것은 폰이 만들지 않는다
    const approveBytes = await writeToDesk(approve);
    const built = (parts: readonly Uint8Array[]) => cat(approveBytes.slice(0, 41), ...parts.map(lp));
    is('limit.id_max.sha', await sha256(await writeToDesk({ ...approve, id: 2 ** 53 - 1 })));
    says('limit.id_max', await where(writeToDesk({ ...approve, id: 2 ** 53 - 1 })));
    is('limit.id_over.sha', await sha256(cat([3], unhex('0020000000000000'), approveBytes.slice(9))));
    says('limit.id_over', await where(writeToDesk({ ...approve, id: 2 ** 53 })));
    const names = ['credential', 'auth', 'client', 'signature', 'user'] as const;
    for (const [name, most] of [['credential', 1023], ['auth', 37], ['client', 4096], ['signature', 72], ['user', 64]] as const) {
        for (const [end, size] of [['max', most], ['over', most + 1]] as const) {
            const filled: Answer = { ...answer, [name]: new Uint8Array(size).fill(0x5a) };
            const bytes = built(names.map((n) => filled[n]));
            is(`limit.${name}_${end}.sha`, await sha256(bytes));
            says(`limit.${name}_${end}`, await where(writeToDesk({ ...approve, answer: filled })));
            if (end === 'max') assert.equal(hex(await writeToDesk({ ...approve, answer: filled })), hex(bytes));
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
        const keys = await helloKeys(await earlySecret(secret?.slice()), shared, t2);
        const t3 = cat(t2, publicKey);
        const sig = new Uint8Array(await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, who.privateKey, await signedText('desk', t3)));
        const t5 = cat(t3, sig, await finished(keys.desk, cat(t3, sig)));
        return { deskHello, deskAuth: await seal(keys.desk, 0, KIND.deskAuth, t5.slice(t2.length)), keys, t5, app: await appKeys(keys.master, t5) };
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
    return { session, auth, said, who, say: (plain: Uint8Array) => from.seal(KIND.sealed, plain), reads: await Lane.of(said.app.phone) };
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
        ['곡선 밖의 점', (b) => frame(KIND.deskHello, cat(b.slice(6, 38), [4], new Uint8Array(64).fill(1))), 'crypto'],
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
        ['건너뛴 묶음', async (c) => { await c.say(unhex('20')); return c.session.hear(await c.say(unhex('20'))); }, 'open'],
        ['다른 종류의 묶음', (c) => c.session.hear(frame(KIND.deskAuth, new Uint8Array(40))), 'kind'],
        ['짧은 묶음', (c) => c.session.hear(new Uint8Array(3)), 'frame'],
        ['읽을 수 없는 속글', async (c) => c.session.hear(await c.say(unhex('7f'))), 'kind'],
        ['보낼 수 없는 메시지', (c) => c.session.tell({ kind: 'deny', id: -1, n: new Uint8Array(32) }), 'id'],
    ];
    for (const [name, act, want] of breaks) {
        const c = await joined();
        assert.equal(await where(act(c)), want, name);
        assert.ok(c.session.closed, name);
        assert.equal(await where(c.session.tell({ kind: 'paired_ok' })), 'spent', name);
        assert.equal(await where(c.session.hear(await c.say(unhex('20')))), 'spent', name);
    }
});

test('연결: 함께 불러도 부른 차례대로 번호를 잡고 그 차례대로 끝난다', async () => {
    const c = await joined();
    const done: number[] = [];
    const sizes = [90_000, 10, 60_000, 0, 30_000];
    const sent = await Promise.all(sizes.map((size, i) =>
        c.session.tell({ kind: 'json', value: 'x'.repeat(size) }).then((f) => { done.push(i); return f; })));
    assert.deepEqual(done, [0, 1, 2, 3, 4]);
    for (const [i, f] of sent.entries()) assert.equal((await c.reads.open(KIND.sealed, f)).length, sizes[i] + 3);

    const frames = [];
    for (const size of sizes) frames.push(await c.say(cat([1], utf8(JSON.stringify('y'.repeat(size))))));
    const got = await Promise.all(frames.map((f) => c.session.hear(f)));
    assert.deepEqual(got.map((m) => m.kind === 'json' && String(m.value).length), sizes);

    // 한 방향이 어긋나는 사이에 잠그던 것도 내보내지 않는다
    const real = await Lane.of(new Uint8Array(32));
    const sends = { seal: async (kind: Kind, plain: Uint8Array) => { session.close(); return real.seal(kind, plain); } } as unknown as Lane;
    const session: PhoneSession = new PhoneSession({ sends, opens: real }, new Uint8Array(32), new Uint8Array(65), null);
    assert.equal(await where(session.tell({ kind: 'paired_ok' })), 'spent');
});

test('연결: 번호가 2^20 에 닿으면 끝난다', async () => {
    const traffic = new Uint8Array(32).fill(1);
    const [sends, opens] = [await Lane.of(traffic), await Lane.of(traffic)];
    sends.next = COUNT_MAX - 1;
    const session = new PhoneSession({ sends, opens }, new Uint8Array(32), new Uint8Array(65), null);
    await session.tell({ kind: 'paired_ok' });
    assert.equal(await where(session.tell({ kind: 'paired_ok' })), 'count');
    assert.ok(session.closed);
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

test('메시지: JSON 은 값 하나이고 정수는 0 이상 2^53-1 이하다', async () => {
    const json = (s: string) => readWhere(cat([0x01], new TextEncoder().encode(s)));
    for (const s of ['null', '0', '-0', '1.5', '-1.5', '9007199254740991', ' {"a":[1,"99999999999999999999"]} ', '"\\ud83d\\ude00"']) {
        assert.equal(await json(s), 'ok', s);
    }
    for (const s of ['', '{} {}', '[1,]', '-1', '9007199254740992', '9007199254740993', '1e20', '1e400', '{"a":[{"b":-3}]}', '"\\ud83d"', '{"\\ud83d":1}', '\ufeff1']) {
        assert.equal(await json(s), 'json', s);
    }
    assert.equal(await readWhere(unhex('01ff')), 'json');

    const say = (value: unknown) => where(writeToDesk({ kind: 'json', value }));
    for (const value of [NaN, Infinity, -1, 2 ** 53, '\ud83d', { '\ud83d': 1 }, [[-1]], undefined, () => 1]) assert.equal(await say(value), 'json', String(value));
    assert.equal(text(await writeToDesk({ kind: 'json', value: { 질문: '안녕', id: 3 } })), '\u0001{"질문":"안녕","id":3}');
});

test('메시지: 보내는 칸의 길이를 지킨다', async () => {
    const n = new Uint8Array(32);
    const at = (auth: number, client: number) => where(writeToDesk({ kind: 'enrolled', n, auth: new Uint8Array(auth), client: new Uint8Array(client) }));
    assert.equal(await at(1155, 4096), 'ok');
    assert.equal(await at(1156, 4096), 'auth');
    assert.equal(await at(1155, 4097), 'client');
    assert.equal(await where(writeToDesk({ kind: 'deny', id: 1, n: new Uint8Array(31) })), 'n');
    assert.equal(await where(writeToDesk({ kind: 'deny', id: 1.5, n })), 'id');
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
        { ...base, command: { ...command, sandbox: 1 } }, { ...base, command: { ...command, notes: 'n' } }, { ...base, command: { ...command, notes: [1] } },
        { ...base, command: { ...command, skill: 1 } }, { ...base, command: null, detail: { ...detail, blocks: [{ mark: '+' }] } },
        { ...base, command: null, detail: { ...detail, blocks: [{ mark: '+', text: 't', more: 1 }] } },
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

test('밖에 내놓은 것에 난수나 열쇠를 넣는 자리가 없다', () => {
    assert.deepEqual(Object.keys(remote).sort(), [
        'FRAME_MAX', 'RemoteError', 'approveOptions', 'enrollOptions', 'makeIdentity', 'pair', 'readQr', 'readShown', 'resume', 'unlockOptions',
    ]);
    assert.equal(pair.length, 2);
    assert.equal(resume.length, 3);
});
