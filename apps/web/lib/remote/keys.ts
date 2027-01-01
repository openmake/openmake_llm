/**
 * 열쇠 — 갈라내기(규격 1.4), 신원과 서명(3.4), 한 번 쓰는 열쇠, 방향마다의 잠그기(4절).
 * 암호는 모두 WebCrypto 가 한다. HKDF 는 Extract 와 Expand 를 따로 쓰므로 HMAC 으로 둘을 만든다.
 */
import { type Bytes, type Kind, body, cat, frame, head, HEAD, int, need, RemoteError, spend, utf8 } from './bytes';

const subtle = globalThis.crypto.subtle;
const POINT = 65;
const ECDSA = { name: 'ECDSA', namedCurve: 'P-256' } as const;
const ECDSA_SHA256 = { name: 'ECDSA', hash: 'SHA-256' } as const;
const ECDH = { name: 'ECDH', namedCurve: 'P-256' } as const;
const NONE = new Uint8Array(0);

/** 연결마다, 방향마다 나르는 묶음의 수. 번호는 0 부터 이것에서 하나 뺀 것까지다 */
export const COUNT_MAX = 2 ** 20;
const TAG = 16;

export const sha256 = async (data: Uint8Array): Promise<Bytes> => new Uint8Array(await subtle.digest('SHA-256', cat(data)));

const macKey = (key: Uint8Array, use: 'sign' | 'verify') =>
    spend(cat(key), (raw) => subtle.importKey('raw', raw as Bytes, { name: 'HMAC', hash: 'SHA-256' }, false, [use]));

/** HMAC-SHA256. HKDF-Extract(salt, ikm) 이기도 하다 — `data` 도 비밀일 수 있어 베낀 것을 지운다 */
export const mac = async (key: Uint8Array, data: Uint8Array): Promise<Bytes> => {
    const made = await macKey(key, 'sign');
    return spend(cat(data), async (raw) => new Uint8Array(await subtle.sign('HMAC', made, raw as Bytes)));
};

/** Expand-Label. 이 규격이 뽑는 것은 모두 32바이트 이하라 HKDF-Expand 의 첫 덩이면 된다 */
export async function label(secret: Uint8Array, name: string, size: 8 | 12 | 32, context: Uint8Array = NONE): Promise<Bytes> {
    const full = utf8(`omk-remote v1 ${name}`);
    const info = cat(int(size, 2), [full.length], full, [context.length], context);
    const whole = await mac(secret, cat(info, [1]));
    return size === 32 ? whole : spend(whole, async () => whole.slice(0, size));
}

export const derive = async (secret: Uint8Array, name: string, messages: Uint8Array = NONE): Promise<Bytes> =>
    label(secret, name, 32, await sha256(messages));

/** 마침 확인. 바인더도 같은 꼴이다 */
export const finished = async (secret: Uint8Array, messages: Uint8Array): Promise<Bytes> =>
    spend(await label(secret, 'finished', 32), async (key) => mac(key, await sha256(messages)));

export const isFinished = async (secret: Uint8Array, messages: Uint8Array, got: Uint8Array): Promise<boolean> =>
    spend(await label(secret, 'finished', 32), async (key) =>
        subtle.verify('HMAC', await macKey(key, 'verify'), cat(got), await sha256(messages)));

/** 신원 열쇠로 서명하는 글 */
export const signedText = async (who: 'desk' | 'phone', messages: Uint8Array): Promise<Bytes> =>
    cat(new Uint8Array(64).fill(0x20), utf8(`omk-remote v1, ${who} handshake signature`), [0], await sha256(messages));

/** 누르지 않은 점 65바이트인가. 곡선 위의 점인지는 WebCrypto 가 열쇠를 들일 때 본다 */
export const isPoint = (key: Uint8Array): boolean => key.length === POINT && key[0] === 0x04;

/** 폰의 신원. 비밀 열쇠는 꺼낼 수 없다. IndexedDB 에 그대로 넣을 수 있다 */
export interface Identity {
    readonly secret: CryptoKey;
    readonly publicKey: Uint8Array;
}

/** 바로 확인할 수 있는 꼴인가 — 누르지 않은 점 65바이트와, 꺼낼 수 없는 P-256 서명 열쇠 */
function looksRight({ secret, publicKey }: Identity): boolean {
    return publicKey instanceof Uint8Array && isPoint(publicKey) && secret instanceof CryptoKey
        // 이 곡선으로 서명할 수 있는 열쇠는 ECDSA 의 개인 열쇠뿐이다
        && secret.usages.includes('sign') && !secret.extractable && (secret.algorithm as EcKeyAlgorithm).namedCurve === ECDSA.namedCurve;
}

/** 밖에서 받은 신원을 베껴 쓴다. `makeIdentity` 가 낸 꼴이 아니거나 공개 키가 곡선 위의 점이 아니면 쓰지 않는다 */
export async function takeIdentity({ secret, publicKey }: Identity): Promise<Identity> {
    need(looksRight({ secret, publicKey }), 'identity');
    const who = { secret, publicKey: publicKey.slice() };
    await pointKey(who.publicKey, 'identity');
    return who;
}

/** 확인용 공개 키. 들일 때 WebCrypto 가 곡선 위의 점인지 본다 */
const pointKey = (point: Uint8Array, where: string): Promise<CryptoKey> =>
    subtle.importKey('raw', cat(point), ECDSA, false, ['verify']).catch(() => { throw new RemoteError(where); });

export async function makeIdentity(): Promise<Identity> {
    const pair = await subtle.generateKey(ECDSA, false, ['sign', 'verify']);
    return { secret: pair.privateKey, publicKey: new Uint8Array(await subtle.exportKey('raw', pair.publicKey)) };
}

export async function isSigned(publicKey: Uint8Array, signature: Uint8Array, data: Uint8Array): Promise<boolean> {
    need(isPoint(publicKey), 'key');
    return subtle.verify(ECDSA_SHA256, await pointKey(publicKey, 'key'), cat(signature), cat(data));
}

/** 맺기마다 새로 만드는 것. 만드는 곳은 `newHand` 하나이고, 넘겨받는 곳은 없다 */
export interface Hand {
    readonly random: Uint8Array;
    readonly once: CryptoKey;
    readonly oncePublic: Uint8Array;
}

/** 신원의 서명 */
export const signAs = async (who: Identity, data: Bytes): Promise<Bytes> =>
    new Uint8Array(await subtle.sign(ECDSA_SHA256, who.secret, data));

export async function newHand(): Promise<Hand> {
    const once = await subtle.generateKey(ECDH, false, ['deriveBits']);
    return {
        random: globalThis.crypto.getRandomValues(new Uint8Array(32)),
        once: once.privateKey,
        oncePublic: new Uint8Array(await subtle.exportKey('raw', once.publicKey)),
    };
}

/** 열쇠 합의. 결과는 x 좌표 32바이트 */
export async function agree(once: CryptoKey, peer: Uint8Array): Promise<Bytes> {
    need(isPoint(peer), 'once');
    const key = await subtle.importKey('raw', cat(peer), ECDH, false, [])
        .catch(() => { throw new RemoteError('once'); });
    return new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: key }, once, 256));
}

/** 한 방향의 열쇠와 다음 번호. 어긋난 뒤에 이어 쓰지 않게 하는 것은 쥔 쪽의 일이다 */
export class Lane {
    next = 0;
    private constructor(private key: CryptoKey | null, private readonly iv: Uint8Array) {}

    static async of(traffic: Uint8Array): Promise<Lane> {
        const key = await spend(await label(traffic, 'key', 32), (raw) =>
            subtle.importKey('raw', raw as Bytes, 'AES-GCM', false, ['encrypt', 'decrypt']));
        return new Lane(key, await label(traffic, 'iv', 12));
    }

    /** 열쇠를 버린다. 그 뒤로는 잠그지도 풀지도 못한다 */
    close(): void {
        this.key = null;
        this.iv.fill(0);
    }

    /** 이 번호의 nonce. 번호를 iv 의 뒤 8바이트에 섞는다 */
    nonce(n: number): Bytes {
        const count = cat([0, 0, 0, 0], int(n, 8));
        return this.iv.map((x, i) => x ^ count[i]) as Bytes;
    }

    /** 번호를 잡고, 하나 올리고, 잡은 번호로 잠근다. 잠그지 못해도 번호를 되돌리지 않는다 */
    async seal(kind: Kind, plain: Uint8Array): Promise<Bytes> {
        const additionalData = head(kind, plain.length + TAG);
        need(this.key !== null, 'spent');
        need(this.next < COUNT_MAX, 'count');
        const iv = this.nonce(this.next++);
        return frame(kind, new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv, additionalData }, this.key, cat(plain))));
    }

    /** 지금 번호로 푼다. 번호가 상한에 닿았으면 풀어 보지 않는다 */
    async open(kind: Kind, data: Uint8Array): Promise<Bytes> {
        const sealed = body(data, kind);
        need(this.key !== null, 'spent');
        need(this.next < COUNT_MAX, 'count');
        const iv = this.nonce(this.next);
        const plain = await subtle.decrypt({ name: 'AES-GCM', iv, additionalData: data.slice(0, HEAD) }, this.key, sealed)
            .catch(() => { throw new RemoteError('open'); });
        this.next++;
        return new Uint8Array(plain);
    }
}
