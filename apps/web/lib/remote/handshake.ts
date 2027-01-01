/**
 * 맺기 — 폰의 차례(규격 3절).
 *
 * 폰의 신원은 PC 의 공개 키·서명·마침 확인을 모두 본 뒤에만 나간다.
 * 비밀은 마지막으로 쓴 그 자리에서 0 으로 덮고 놓는다(규격 3.7). 브라우저가 옮겨 둔 사본까지 지운다는 보증은 없다.
 */
import { type Bytes, body, cat, frame, KIND, need, RemoteError, spend } from './bytes';
import {
    agree, derive, finished, type Hand, type Identity, isFinished, isSigned, label, Lane, mac, newHand, sha256, signAs, signedText,
} from './keys';
import { PhoneSession } from './session';

export const PAIR = 1;
export const RESUME = 2;
const BINDER = 32;

/** 무엇으로 맺나. 짝짓기는 QR 의 비밀, 다시 잇기는 저장한 PC 의 공개 키 */
export type Purpose =
    | { mode: typeof PAIR; room: Uint8Array; secret: Uint8Array; isDesk: (key: Uint8Array) => Promise<boolean> }
    | { mode: typeof RESUME; room: Uint8Array; isDesk: (key: Uint8Array) => Promise<boolean> };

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
export async function helloKeys(early: Uint8Array, shared: Uint8Array, t2: Uint8Array) {
    const secret = await spend(shared, async () =>
        spend(await spend(early, () => derive(early, 'derived')), (salt) => mac(salt, shared)));
    return spend(secret, async () => ({
        phone: await derive(secret, 'p hs traffic', t2),
        desk: await derive(secret, 'd hs traffic', t2),
        master: await spend(await derive(secret, 'derived'), (salt) => mac(salt, new Uint8Array(32))),
    }));
}

/** 맺은 뒤의 열쇠. `t5` 는 PC 의 마침 확인까지 */
export const appKeys = async (master: Uint8Array, t5: Uint8Array) => ({
    phone: await derive(master, 'p ap traffic', t5),
    desk: await derive(master, 'd ap traffic', t5),
});

/** 견줄 여섯 자리. `t8` 은 폰의 마침 확인까지 */
export async function sixDigits(master: Uint8Array, t8: Uint8Array): Promise<string> {
    const b = await spend(await derive(master, 'res master', t8), (full) => label(full, 'pair digits', 8));
    return String(new DataView(b.buffer).getBigUint64(0) % BigInt(1_000_000)).padStart(6, '0');
}

/** DESK_AUTH 를 확인하고 PC 의 공개 키와 `T5` 를 준다. 차례는 풀기, 공개 키, 서명, 마침 확인 */
export async function readDesk(desk: Uint8Array, t2: Uint8Array, auth: Uint8Array, isDesk: Purpose['isDesk']) {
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
const laneOf = (traffic: Uint8Array): Promise<Lane> => spend(traffic, () => Lane.of(traffic));

/** PHONE_HELLO 를 보내고 PC 의 답을 기다리는 폰 */
export class PhoneWaiting {
    private constructor(
        /** 보낼 첫 묶음 */
        readonly hello: Bytes,
        private left: { early: Bytes; purpose: Purpose; who: Identity; once: CryptoKey | null } | null,
    ) {}

    static async start(purpose: Purpose, who: Identity): Promise<PhoneWaiting> {
        const early = purpose.mode === PAIR ? await spend(purpose.secret, earlySecret) : await earlySecret();
        try {
            need(purpose.room.length === 16, 'room');
            const hand = await newHand();
            return new PhoneWaiting(await phoneHello(purpose.mode, purpose.room, hand, early), { early, purpose, who, once: hand.once });
        } catch (e) {
            early.fill(0);
            throw e;
        }
    }

    /** 기다리기를 그만둔다 */
    close(): void {
        this.left?.early.fill(0);
        this.left = null;
    }

    /** PC 의 두 묶음으로 맺는다. 한 번만 된다. `auth` 는 보낼 PHONE_AUTH 이고, 보낸 뒤에 `session` 을 쓴다 */
    async finish(deskHello: Uint8Array, deskAuth: Uint8Array): Promise<{ auth: Bytes; session: PhoneSession }> {
        const { left } = this;
        this.left = null;
        need(left !== null, 'spent');
        try {
            return await this.agreed(left, deskHello.slice(), deskAuth.slice());
        } catch (e) {
            const where = e instanceof RemoteError ? e.where : 'crypto';
            throw new RemoteError(where, where === 'key' || where === 'signature');
        } finally {
            // 끝까지 갔으면 이미 지워졌다
            left.early.fill(0);
        }
    }

    private async agreed(left: NonNullable<PhoneWaiting['left']>, deskHello: Bytes, deskAuth: Bytes) {
        const { purpose, who } = left;
        const from = body(deskHello, KIND.deskHello);
        need(from.length === 97 && left.once !== null, 'hello');
        const t2 = cat(this.hello, deskHello);
        const shared = await agree(left.once, from.slice(32));
        left.once = null;
        const keys = await helloKeys(left.early, shared, t2);
        const lanes: Lane[] = [];
        try {
            const desk = await spend(keys.desk, () => readDesk(keys.desk, t2, deskAuth, purpose.isDesk));
            const t6 = cat(desk.t5, who.publicKey);
            const t7 = cat(t6, await signAs(who, await signedText('phone', t6)));
            const t8 = cat(t7, await finished(keys.phone, t7));
            const hello = await laneOf(keys.phone);
            lanes.push(hello);
            const auth = await hello.seal(KIND.phoneAuth, t8.slice(desk.t5.length));
            hello.close();

            const { app, digits } = await spend(keys.master, async () => ({
                digits: purpose.mode === PAIR ? await sixDigits(keys.master, t8) : null,
                app: await appKeys(keys.master, desk.t5),
            }));
            lanes.push(...await Promise.all([laneOf(app.phone), laneOf(app.desk)]));
            const [, sends, opens] = lanes;
            return { auth, session: new PhoneSession({ sends, opens }, await sha256(t8), desk.key, digits) };
        } catch (e) {
            for (const secret of [keys.phone, keys.desk, keys.master]) secret.fill(0);
            for (const lane of lanes) lane.close();
            throw e;
        }
    }
}
