/**
 * 폰의 브라우저가 PC 의 OpenMake Code 와 맺는 길 — 짝짓기, 다시 잇기, 묶음 잠그기, 패스키에 넣을 값.
 *
 * 화면도 소켓도 시계도 저장도 없다. 언제까지 기다릴지, 무엇을 저장할지는 부르는 쪽의 일이다.
 * 밖에서는 이 파일만 쓴다(eslint 가 본다). 한 번 쓰는 열쇠와 난수는 라이브러리가 만들고, 넘겨받는 함수는 안쪽에도 없다.
 */
import { type Bytes, need, same } from './bytes';
import { PAIR, PhoneWaiting, RESUME } from './handshake';
import { type Identity, isPoint, sha256 } from './keys';

export { FRAME_MAX, RemoteError } from './bytes';
export type { PhoneWaiting } from './handshake';
export { type Identity, makeIdentity } from './keys';
export type { Answer, Ask, ToDesk, ToPhone } from './messages';
export { approveOptions, enrollOptions, unlockOptions } from './passkey';
export type { PhoneSession } from './session';
export { readShown, type Shown } from './shown';

/** QR 에 실린 것. 비밀은 맺기를 시작하면 지워진다 */
export interface PairingQr {
    readonly room: Bytes;
    /** PC 신원 공개 키의 SHA-256 */
    readonly desk: Bytes;
    readonly secret: Bytes;
}

/** 주소의 `#` 뒤(`omk1.…`)를 읽는다. 108글자는 81바이트와 딱 맞아 같은 것을 적는 다른 꼴이 없다 */
export function readQr(fragment: string): PairingQr {
    const said = /^omk1\.([A-Za-z0-9_-]{108})$/.exec(fragment)?.[1];
    need(said !== undefined, 'qr');
    const b = Uint8Array.from(atob(said.replaceAll('-', '+').replaceAll('_', '/')), (c) => c.charCodeAt(0));
    try {
        need(b[0] === 1, 'qr');
        return { room: b.slice(1, 17), desk: b.slice(17, 49), secret: b.slice(49) };
    } finally {
        b.fill(0);
    }
}

/** 짝짓기를 시작한다. PC 는 QR 에 든 해시로 확인한다 */
export async function pair(qr: PairingQr, who: Identity): Promise<PhoneWaiting> {
    const known = qr.desk.slice();
    const isDesk = async (key: Uint8Array) => same(await sha256(key), known);
    return PhoneWaiting.start({ mode: PAIR, room: qr.room, secret: qr.secret, isDesk }, who);
}

/** 다시 잇는다. PC 는 저장한 공개 키로 확인한다 */
export async function resume(room: Uint8Array, desk: Uint8Array, who: Identity): Promise<PhoneWaiting> {
    need(isPoint(desk), 'key');
    const known = desk.slice();
    return PhoneWaiting.start({ mode: RESUME, room, isDesk: async (key) => same(key, known) }, who);
}
