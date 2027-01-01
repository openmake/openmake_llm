/**
 * 패스키에 넣을 값(규격 2.4, 5.2, 5.3). 부르는 것(`navigator.credentials`)은 여기서 하지 않는다.
 * 받은 것은 첫 `await` 앞에서 모두 읽는다.
 */
import { type Bytes, cat, int, lp, need, utf8 } from './bytes';
import { sha256 } from './keys';
import type { Ask } from './messages';

const TIMEOUT = 60_000;
/** 답은 이 하나뿐이다 — 이번 한 번 허락 */
const ALLOW_ONCE = 0x01;

export const enrollText = (conn: Uint8Array, n: Uint8Array): Bytes => cat(lp(utf8('omk-remote v1 enroll')), conn, n);
export const unlockText = (conn: Uint8Array, n: Uint8Array): Bytes => cat(lp(utf8('omk-remote v1 unlock')), conn, n);
export async function approveText(conn: Uint8Array, ask: Ask): Promise<Bytes> {
    const before = cat(lp(utf8('omk-remote v1 approve')), conn, lp(utf8(ask.session)), int(ask.id, 8));
    const after = cat([ALLOW_ONCE], ask.n);
    return cat(before, await sha256(ask.shown), after);
}

/** `navigator.credentials.create` 의 `publicKey`. `host` 는 서버의 호스트 이름 그대로 */
export async function enrollOptions(
    host: string, conn: Uint8Array, asked: { n: Uint8Array; user: Uint8Array },
): Promise<PublicKeyCredentialCreationOptions> {
    const user = cat(asked.user);
    need(user.length === 16, 'user');
    return {
        challenge: await sha256(enrollText(conn, asked.n)),
        rp: { id: host, name: 'OpenMake Code' },
        user: { id: user, name: 'OpenMake Code', displayName: 'OpenMake Code' },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
        authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' },
        attestation: 'none',
        timeout: TIMEOUT,
    };
}

async function getOptions(host: string, credential: Uint8Array, said: Bytes | Promise<Bytes>): Promise<PublicKeyCredentialRequestOptions> {
    const id = cat(credential);
    return {
        challenge: await sha256(await said),
        rpId: host,
        allowCredentials: [{ type: 'public-key', id }],
        userVerification: 'required',
        timeout: TIMEOUT,
    };
}

/** 이 물음을 허락하는 `navigator.credentials.get` 의 `publicKey` */
export const approveOptions = (host: string, credential: Uint8Array, conn: Uint8Array, ask: Ask) =>
    getOptions(host, credential, approveText(conn, ask));

/** 잠금을 푸는 `navigator.credentials.get` 의 `publicKey` */
export const unlockOptions = (host: string, credential: Uint8Array, conn: Uint8Array, n: Uint8Array) =>
    getOptions(host, credential, unlockText(conn, n));
