/**
 * 패스키에 넣을 값(규격 2.4, 5.2, 5.3). 부르는 것(`navigator.credentials`)은 여기서 하지 않는다.
 */
import { type Bytes, cat, int, lp, need, utf8 } from './bytes';
import { sha256 } from './keys';
import type { Ask } from './messages';

const TIMEOUT = 60_000;
/** 답은 이 하나뿐이다 — 이번 한 번 허락 */
const ALLOW_ONCE = 0x01;

export const enrollText = (conn: Uint8Array, n: Uint8Array): Bytes => cat(lp(utf8('omk-remote v1 enroll')), conn, n);
export const unlockText = (conn: Uint8Array, n: Uint8Array): Bytes => cat(lp(utf8('omk-remote v1 unlock')), conn, n);
export const approveText = async (conn: Uint8Array, ask: Ask): Promise<Bytes> =>
    cat(lp(utf8('omk-remote v1 approve')), conn, lp(utf8(ask.session)), int(ask.id, 8), await sha256(ask.shown), [ALLOW_ONCE], ask.n);

/** `navigator.credentials.create` 의 `publicKey`. `host` 는 서버의 호스트 이름 그대로 */
export async function enrollOptions(
    host: string, conn: Uint8Array, asked: { n: Uint8Array; user: Uint8Array },
): Promise<PublicKeyCredentialCreationOptions> {
    need(asked.user.length === 16, 'user');
    return {
        challenge: await sha256(enrollText(conn, asked.n)),
        rp: { id: host, name: 'OpenMake Code' },
        user: { id: cat(asked.user), name: 'OpenMake Code', displayName: 'OpenMake Code' },
        pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
        authenticatorSelection: { authenticatorAttachment: 'platform', userVerification: 'required', residentKey: 'discouraged' },
        attestation: 'none',
        timeout: TIMEOUT,
    };
}

async function getOptions(host: string, credential: Uint8Array, said: Bytes): Promise<PublicKeyCredentialRequestOptions> {
    return {
        challenge: await sha256(said),
        rpId: host,
        allowCredentials: [{ type: 'public-key', id: cat(credential) }],
        userVerification: 'required',
        timeout: TIMEOUT,
    };
}

/** 이 물음을 허락하는 `navigator.credentials.get` 의 `publicKey` */
export const approveOptions = async (host: string, credential: Uint8Array, conn: Uint8Array, ask: Ask) =>
    getOptions(host, credential, await approveText(conn, ask));

/** 잠금을 푸는 `navigator.credentials.get` 의 `publicKey` */
export const unlockOptions = (host: string, credential: Uint8Array, conn: Uint8Array, n: Uint8Array) =>
    getOptions(host, credential, unlockText(conn, n));
