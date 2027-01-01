/**
 * 패스키에 넣을 값(규격 2.4, 5.2, 5.3). 부르는 것(`navigator.credentials`)은 여기서 하지 않는다.
 * 받은 것은 첫 `await` 앞에서 모두 읽고, 길이와 범위를 여기서 본다.
 */
import { type Bytes, cat, exact, idBytes, lp, need, utf8 } from './bytes';
import { sha256 } from './keys';
import { type Ask, ASK_MAX, CREDENTIAL_MAX } from './messages';

const TIMEOUT = 60_000;
/** 답은 이 하나뿐이다 — 이번 한 번 허락 */
const ALLOW_ONCE = 0x01;

/** 서명하는 글의 앞 — 무엇을 하는 글인지와 연결의 이름표 */
const said = (what: string, conn: Uint8Array): Bytes => cat(lp(utf8(`omk-remote v1 ${what}`)), exact(conn, 32, 'conn'));

export const enrollText = (conn: Uint8Array, n: Uint8Array): Bytes => cat(said('enroll', conn), exact(n, 32, 'n'));
export const unlockText = (conn: Uint8Array, n: Uint8Array): Bytes => cat(said('unlock', conn), exact(n, 32, 'n'));
export async function approveText(conn: Uint8Array, ask: Ask): Promise<Bytes> {
    const session = utf8(ask.session);
    const shown = cat(ask.shown);
    need(session.length > 0 && session.length + shown.length <= ASK_MAX, 'session');
    const before = cat(said('approve', conn), lp(session), idBytes(ask.id));
    const after = cat([ALLOW_ONCE], exact(ask.n, 32, 'n'));
    return cat(before, await sha256(shown), after);
}

/** `navigator.credentials.create` 의 `publicKey`. `host` 는 서버의 호스트 이름 그대로 */
export async function enrollOptions(
    host: string, conn: Uint8Array, asked: { n: Uint8Array; user: Uint8Array },
): Promise<PublicKeyCredentialCreationOptions> {
    const user = exact(asked.user, 16, 'user');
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

async function getOptions(
    host: string, credential: Uint8Array, text: () => Bytes | Promise<Bytes>,
): Promise<PublicKeyCredentialRequestOptions> {
    const id = cat(credential);
    need(id.length > 0 && id.length <= CREDENTIAL_MAX, 'credential');
    return {
        challenge: await sha256(await text()),
        rpId: host,
        allowCredentials: [{ type: 'public-key', id }],
        userVerification: 'required',
        timeout: TIMEOUT,
    };
}

/** 이 물음을 허락하는 `navigator.credentials.get` 의 `publicKey` */
export const approveOptions = (host: string, credential: Uint8Array, conn: Uint8Array, ask: Ask) =>
    getOptions(host, credential, () => approveText(conn, ask));

/** 잠금을 푸는 `navigator.credentials.get` 의 `publicKey` */
export const unlockOptions = (host: string, credential: Uint8Array, conn: Uint8Array, n: Uint8Array) =>
    getOptions(host, credential, () => unlockText(conn, n));
