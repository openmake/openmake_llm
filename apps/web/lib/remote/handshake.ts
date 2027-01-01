/**
 * 맺기 — 폰의 차례(규격 3절).
 *
 * 폰의 신원은 PC 의 공개 키·서명·마침 확인을 모두 본 뒤에만 나간다.
 * 비밀은 마지막으로 쓴 그 자리에서 0 으로 덮고 놓는다(규격 3.7). 쓰기 전에 어긋난 것은 `Secrets` 가 지운다.
 * 브라우저가 옮겨 둔 사본까지 지운다는 보증은 없다.
 */
import { type Bytes, body, cat, exact, frame, KIND, need, RemoteError, same, Secrets, spend } from './bytes';
import {
    agree, derive, finished, type Hand, type Identity, isFinished, isPoint, isSigned, label, Lane, mac, newHand, sha256, signAs, signedText, takeIdentity,
} from './keys';
import { PhoneSession } from './session';

export const PAIR = 1;
export const RESUME = 2;
const BINDER = 32;

/** 무엇으로 맺나. 짝짓기는 QR 의 비밀, 다시 잇기는 저장한 PC 의 공개 키 */
export type Purpose =
    /** `desk` 는 PC 공개 키의 SHA-256 */
    | { mode: typeof PAIR; room: Uint8Array; secret: Uint8Array; desk: Uint8Array }
    /** `desk` 는 PC 의 공개 키 */
    | { mode: typeof RESUME; room: Uint8Array; desk: Uint8Array };

type IsDesk = (key: Uint8Array) => Promise<boolean>;

/** 첫 열쇠. 비밀이 없으면 0 으로 채운 32바이트를 넣는다 */
export const earlySecret = (secret: Uint8Array = new Uint8Array(32)): Promise<Bytes> => mac(new Uint8Array(32), secret);

/** PHONE_HELLO. 짝짓기면 바인더까지 든 길이를 먼저 적고, 바인더를 뺀 것에 바인더를 만든다 */
export async function phoneHello(mode: 1 | 2, room: Uint8Array, hand: Hand, early: Uint8Array): Promise<Bytes> {
    const plain = cat([mode], room, hand.random, hand.oncePublic);
    if (mode === RESUME) return frame(KIND.phoneHello, plain);
    const bare = frame(KIND.phoneHello, cat(plain, new Uint8Array(BINDER))).slice(0, -BINDER);
    return cat(bare, await spend(await derive(early, 'ext binder'), (key) => finished(key, bare)));
}

/** 두 HELLO 까지의 열쇠. 받은 두 비밀은 여기서 지운다 */
export async function helloKeys(secrets: Secrets, early: Uint8Array, shared: Uint8Array, t2: Uint8Array) {
    const secret = await spend(shared, async () =>
        spend(await spend(early, () => derive(early, 'derived')), (salt) => mac(salt, shared)));
    return spend(secret, async () => ({
        phone: secrets.keep(await derive(secret, 'p hs traffic', t2)),
        desk: secrets.keep(await derive(secret, 'd hs traffic', t2)),
        master: secrets.keep(await spend(await derive(secret, 'derived'), (salt) => mac(salt, new Uint8Array(32)))),
    }));
}

/** 맺은 뒤의 열쇠. `t5` 는 PC 의 마침 확인까지 */
export const appKeys = async (secrets: Secrets, master: Uint8Array, t5: Uint8Array) => ({
    phone: secrets.keep(await derive(master, 'p ap traffic', t5)),
    desk: secrets.keep(await derive(master, 'd ap traffic', t5)),
});

/** 견줄 여섯 자리. `t8` 은 폰의 마침 확인까지 */
export async function sixDigits(master: Uint8Array, t8: Uint8Array): Promise<string> {
    return spend(await spend(await derive(master, 'res master', t8), (full) => label(full, 'pair digits', 8)), async (b) =>
        String(new DataView(b.buffer).getBigUint64(0) % BigInt(1_000_000)).padStart(6, '0'));
}

/** DESK_AUTH 를 확인하고 PC 의 공개 키와 `T5` 를 준다. 차례는 풀기, 공개 키, 서명, 마침 확인 */
export async function readDesk(desk: Uint8Array, t2: Uint8Array, auth: Uint8Array, isDesk: IsDesk) {
    const lane = await Lane.of(desk);
    const plain = await lane.open(KIND.deskAuth, auth).finally(() => lane.close());
    need(plain.length === 161, 'auth');
    const key = plain.slice(0, 65);
    const signature = plain.slice(65, 129);
    need(await isDesk(key), 'key');
    const t3 = cat(t2, key);
    need(await isSigned(key, signature, await signedText('desk', t3)), 'signature');
    need(await isFinished(desk, cat(t3, signature), plain.slice(129)), 'finished');
    return { key, t5: cat(t2, plain) };
}

/** 방향마다의 열쇠로 바꾸고, 그것을 뽑은 비밀은 지운다 */
const laneOf = (secrets: Secrets, traffic: Uint8Array): Promise<Lane> =>
    spend(traffic, async () => secrets.keep(await Lane.of(traffic)));

/** 부른 쪽의 비밀을 가져온다. 부른 쪽의 것은 그 자리에서 지운다 */
function taken(secret: Uint8Array): Uint8Array {
    const own = secret.slice();
    secret.fill(0);
    return own;
}

/** PHONE_HELLO 를 보내고 PC 의 답을 기다리는 폰 */
export class PhoneWaiting {
    /** 보낼 첫 묶음 */
    readonly hello: Bytes;

    private constructor(
        /** 이 맺기의 비밀 모두. 맺으면 연결이 이어받는다 */
        private secrets: Secrets,
        private left: { hello: Bytes; early: Bytes; isDesk: IsDesk; isPair: boolean; who: Identity; once: CryptoKey | null } | null,
        hello: Bytes,
    ) {
        this.hello = hello.slice();
    }

    /** 부른 쪽이 준 것은 첫 `await` 앞에서 모두 베끼고 길이를 본다. 그 뒤에 바꿔도 맺기는 달라지지 않는다 */
    static async start(purpose: Purpose, identity: Identity): Promise<PhoneWaiting> {
        const secrets = new Secrets();
        try {
            const { mode } = purpose;
            const secret = purpose.mode === PAIR ? secrets.keep(taken(purpose.secret)) : new Uint8Array(32);
            need(secret.length === 32, 'secret');
            const room = exact(purpose.room, 16, 'room');
            const known = exact(purpose.desk, mode === PAIR ? 32 : 65, 'key');
            need(mode === PAIR || isPoint(known), 'key');
            const isDesk: IsDesk = async (key) => same(mode === PAIR ? await sha256(key) : key, known);
            const who = await takeIdentity(identity);
            const early = secrets.keep(await spend(secret, earlySecret));
            const hand = await newHand();
            const hello = await phoneHello(mode, room, hand, early);
            return new PhoneWaiting(secrets, { hello, early, isDesk, isPair: mode === PAIR, who, once: hand.once }, hello);
        } catch (e) {
            secrets.close();
            throw e;
        }
    }

    /** 기다리기를 그만둔다. 맺는 중이면 그것도 어긋난다. 이미 맺은 연결은 건드리지 않는다 */
    close(): void {
        this.left = null;
        this.secrets.close();
    }

    /** PC 의 두 묶음으로 맺는다. 한 번만 된다. `auth` 는 보낼 PHONE_AUTH 이고, 보낸 뒤에 `session` 을 쓴다 */
    async finish(deskHello: Uint8Array, deskAuth: Uint8Array): Promise<{ auth: Bytes; session: PhoneSession }> {
        const { left, secrets } = this;
        this.left = null;
        need(left !== null, 'spent');
        try {
            const made = await this.agreed(left, secrets, deskHello.slice(), deskAuth.slice());
            need(!secrets.closed, 'spent');
            this.secrets = new Secrets();
            return made;
        } catch (e) {
            secrets.close();
            const where = e instanceof RemoteError ? e.where : 'crypto';
            throw new RemoteError(where, where === 'key' || where === 'signature');
        }
    }

    private async agreed(left: NonNullable<PhoneWaiting['left']>, secrets: Secrets, deskHello: Bytes, deskAuth: Bytes) {
        const { who } = left;
        const from = body(deskHello, KIND.deskHello);
        need(from.length === 97 && left.once !== null, 'hello');
        const t2 = cat(left.hello, deskHello);
        const shared = secrets.keep(await agree(left.once, from.slice(32)));
        left.once = null;
        const keys = await helloKeys(secrets, left.early, shared, t2);
        const desk = await spend(keys.desk, () => readDesk(keys.desk, t2, deskAuth, left.isDesk));
        const t6 = cat(desk.t5, who.publicKey);
        const t7 = cat(t6, await signAs(who, await signedText('phone', t6)));
        const t8 = cat(t7, await finished(keys.phone, t7));
        const hello = await laneOf(secrets, keys.phone);
        const auth = await hello.seal(KIND.phoneAuth, t8.slice(desk.t5.length));
        hello.close();

        const { app, digits } = await spend(keys.master, async () => ({
            digits: left.isPair ? await sixDigits(keys.master, t8) : null,
            app: await appKeys(secrets, keys.master, desk.t5),
        }));
        const [sends, opens] = await Promise.all([laneOf(secrets, app.phone), laneOf(secrets, app.desk)]);
        return { auth, session: new PhoneSession({ sends, opens }, secrets, await sha256(t8), desk.key, digits) };
    }
}
