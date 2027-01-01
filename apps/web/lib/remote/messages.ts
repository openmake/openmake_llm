/**
 * 묶음의 속글(규격 4.1). 첫 바이트가 갈래다. 길이가 정해진 것은 딱 맞아야 하고, 남는 바이트가 있으면 거절한다.
 */
import { type Bytes, cat, exact, idBytes, lp, need, PLAIN_MAX, Reader, RemoteError, text, utf8 } from './bytes';
import { readJson } from './json';
import { sha256 } from './keys';

/** PC 가 낸 물음 하나. `shown` 은 받은 바이트 그대로이고, 허락의 서명은 이 바이트를 덮는다 */
export interface Ask {
    readonly kind: 'ask';
    readonly id: number;
    readonly n: Bytes;
    readonly session: string;
    readonly shown: Bytes;
}

/** PC 가 보내는 것 */
export type ToPhone =
    | { kind: 'json'; value: unknown }
    | Ask
    | { kind: 'ready' }
    | { kind: 'locked'; n: Bytes }
    | { kind: 'enroll'; n: Bytes; user: Bytes }
    | { kind: 'paired'; room: Bytes }
    | { kind: 'result'; id: number; n: Bytes; taken: boolean };

/** 패스키의 인증 답. `navigator.credentials.get` 이 준 바이트 그대로다 */
export interface Answer {
    readonly credential: Uint8Array;
    readonly auth: Uint8Array;
    readonly client: Uint8Array;
    readonly signature: Uint8Array;
    /** 오지 않았으면 빈 것 */
    readonly user: Uint8Array;
}

/** 폰이 보내는 것 */
export type ToDesk =
    /** `text` 는 이미 JSON 인 글이다. 값을 받아 글로 바꾸지 않는다 — 부른 쪽의 `toJSON` 이 여기서 돌게 된다 */
    | { kind: 'json'; text: string }
    | { kind: 'approve'; id: number; n: Uint8Array; answer: Answer }
    | { kind: 'deny'; id: number; n: Uint8Array }
    /** 그렸다. `shown` 은 받은 바이트 그대로 */
    | { kind: 'drawn'; id: number; n: Uint8Array; shown: Uint8Array }
    | { kind: 'enrolled'; n: Uint8Array; auth: Uint8Array; client: Uint8Array }
    | { kind: 'unlock'; n: Uint8Array; answer: Answer }
    | { kind: 'paired_ok' };

/** 폰이 보내는 것의 첫 바이트 */
export const SAYS = { json: 0x01, approve: 0x03, deny: 0x04, drawn: 0x05, enrolled: 0x30, unlock: 0x31, paired_ok: 0x32 } as const;

/** 패스키의 자격 ID 의 상한(규격 2.4) */
export const CREDENTIAL_MAX = 1023;
const ANSWER: readonly (readonly [keyof Answer, number])[] =
    [['credential', CREDENTIAL_MAX], ['auth', 37], ['client', 4096], ['signature', 72], ['user', 64]];
/** ASK 의 세션 이름과 보인 것을 뺀 나머지 — 갈래, 물음 번호, `n`, 세션 이름의 길이 */
const ASK_REST = 1 + 8 + 32 + 4;
/** 세션 이름과 보인 것을 더한 상한. 물음은 묶음 하나로 온다 */
export const ASK_MAX = PLAIN_MAX - ASK_REST;
const MADE_AUTH = 1155;
const MADE_CLIENT = 4096;
/** DRAWN 의 해시 앞 — 갈래, 물음 번호, `n` */
const DRAWN_HEAD = 1 + 8 + 32;

export function readToPhone(plain: Uint8Array): ToPhone {
    const r = new Reader(plain);
    const kind = r.take(1, 'kind')[0];
    const got = ((): ToPhone => {
        switch (kind) {
            case 0x01: return { kind: 'json', value: readJson(text(r.rest(), 'json')) };
            case 0x02: {
                const ask: Ask = { kind: 'ask', id: r.id(), n: r.take(32, 'n'), session: text(r.long('session'), 'session'), shown: r.rest() };
                need(ask.session !== '', 'session');
                return ask;
            }
            case 0x20: return { kind: 'ready' };
            case 0x21: return { kind: 'locked', n: r.take(32, 'n') };
            case 0x22: return { kind: 'enroll', n: r.take(32, 'n'), user: r.take(16, 'user') };
            case 0x23: return { kind: 'paired', room: r.take(16, 'room') };
            case 0x24: {
                const [id, n, taken] = [r.id(), r.take(32, 'n'), r.take(1, 'taken')[0]];
                need(taken <= 1, 'taken');
                return { kind: 'result', id, n, taken: taken === 1 };
            }
            default: throw new RemoteError('kind');
        }
    })();
    r.end();
    return got;
}

function idAndN(id: number, n: Uint8Array): Bytes {
    return cat(idBytes(id), once(n));
}

const once = (n: Uint8Array): Bytes => exact(n, 32, 'n');

function upTo(most: number, x: Uint8Array, where: string): Bytes {
    need(x.length <= most, where);
    return lp(x);
}

const answerBytes = (answer: Answer): Bytes => cat(...ANSWER.map(([name, most]) => upTo(most, answer[name], name)));

/**
 * 보낼 것을 한 번에 적는다. 차례를 보는 것도 잠그는 것도 이 바이트만 쓰므로, 부른 쪽이 그 뒤에 무엇을 바꾸든 검사한 것이 나간다.
 * DRAWN 은 해시가 들 자리에 `shown` 을 그대로 적고, `plainOf` 가 바꾼다 — 해시는 기다려야 나온다.
 */
export function writeToDesk(m: ToDesk): Bytes {
    switch (m.kind) {
        case 'json': {
            const { text: said } = m;
            need(typeof said === 'string', 'json');
            readJson(said);
            return cat([SAYS.json], utf8(said));
        }
        case 'approve': return cat([SAYS.approve], idAndN(m.id, m.n), answerBytes(m.answer));
        case 'deny': return cat([SAYS.deny], idAndN(m.id, m.n));
        case 'drawn': return cat([SAYS.drawn], idAndN(m.id, m.n), m.shown);
        case 'enrolled': return cat([SAYS.enrolled], once(m.n), upTo(MADE_AUTH, m.auth, 'auth'), upTo(MADE_CLIENT, m.client, 'client'));
        case 'unlock': return cat([SAYS.unlock], once(m.n), answerBytes(m.answer));
        case 'paired_ok': return cat([SAYS.paired_ok]);
    }
}

/** 적은 것에서 잠글 속글을 낸다 */
export const plainOf = async (said: Bytes): Promise<Bytes> =>
    (said[0] === SAYS.drawn ? cat(said.subarray(0, DRAWN_HEAD), await sha256(said.subarray(DRAWN_HEAD))) : said);
