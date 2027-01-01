/**
 * 묶음의 속글(규격 4.1). 첫 바이트가 갈래다. 길이가 정해진 것은 딱 맞아야 하고, 남는 바이트가 있으면 거절한다.
 */
import { type Bytes, cat, ID_MAX, int, isText, lp, need, Reader, RemoteError, text, utf8 } from './bytes';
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
    | { kind: 'json'; value: unknown }
    | { kind: 'approve'; id: number; n: Uint8Array; answer: Answer }
    | { kind: 'deny'; id: number; n: Uint8Array }
    /** 그렸다. `shown` 은 받은 바이트 그대로 */
    | { kind: 'drawn'; id: number; n: Uint8Array; shown: Uint8Array }
    | { kind: 'enrolled'; n: Uint8Array; auth: Uint8Array; client: Uint8Array }
    | { kind: 'unlock'; n: Uint8Array; answer: Answer }
    | { kind: 'paired_ok' };

const ANSWER: readonly (readonly [keyof Answer, number])[] =
    [['credential', 1023], ['auth', 37], ['client', 4096], ['signature', 72], ['user', 64]];
const MADE_AUTH = 1155;
const MADE_CLIENT = 4096;

/** 주고받아도 되는 JSON 값인가. 정수는 0 이상 `ID_MAX` 이하이고, 글은 UTF-8 로 적을 수 있어야 한다 */
function isSendable(value: unknown): boolean {
    const left: unknown[] = [value];
    while (left.length > 0) {
        const x = left.pop();
        if (typeof x === 'number') {
            if (!Number.isFinite(x) || (Number.isInteger(x) && (x < 0 || x > ID_MAX))) return false;
        } else if (typeof x === 'string') {
            if (!isText(x)) return false;
        } else if (typeof x === 'object' && x !== null) {
            for (const [name, inner] of Object.entries(x)) left.push(name, inner);
        }
    }
    return true;
}

function readJson(data: Uint8Array): unknown {
    let value: unknown;
    try {
        value = JSON.parse(text(data, 'json'));
    } catch {
        throw new RemoteError('json');
    }
    need(isSendable(value), 'json');
    return value;
}

/** 보낼 JSON. `NaN` 처럼 글로 적으면 말없이 바뀌는 수도 거절한다 */
function writeJson(value: unknown): Bytes {
    const said: string | undefined = JSON.stringify(value);
    need(said !== undefined && isSendable(value), 'json');
    return utf8(said);
}

export function readToPhone(plain: Uint8Array): ToPhone {
    const r = new Reader(plain);
    const kind = r.take(1, 'kind')[0];
    const got = ((): ToPhone => {
        switch (kind) {
            case 0x01: return { kind: 'json', value: readJson(r.rest()) };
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
    need(Number.isSafeInteger(id) && id >= 0, 'id');
    return cat(int(id, 8), once(n));
}

function once(n: Uint8Array): Uint8Array {
    need(n.length === 32, 'n');
    return n;
}

function upTo(most: number, x: Uint8Array, where: string): Bytes {
    need(x.length <= most, where);
    return lp(x);
}

const answerBytes = (answer: Answer): Bytes => cat(...ANSWER.map(([name, most]) => upTo(most, answer[name], name)));

export async function writeToDesk(m: ToDesk): Promise<Bytes> {
    switch (m.kind) {
        case 'json': return cat([0x01], writeJson(m.value));
        case 'approve': return cat([0x03], idAndN(m.id, m.n), answerBytes(m.answer));
        case 'deny': return cat([0x04], idAndN(m.id, m.n));
        case 'drawn': return cat([0x05], idAndN(m.id, m.n), await sha256(m.shown));
        case 'enrolled': return cat([0x30], once(m.n), upTo(MADE_AUTH, m.auth, 'auth'), upTo(MADE_CLIENT, m.client, 'client'));
        case 'unlock': return cat([0x31], once(m.n), answerBytes(m.answer));
        case 'paired_ok': return cat([0x32]);
    }
}
