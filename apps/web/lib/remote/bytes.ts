/**
 * 바이트와 묶음의 틀(규격 1절). 정수는 모두 큰 쪽이 먼저다.
 */

/** 묶음 하나의 상한. 앞머리까지 */
export const FRAME_MAX = 262_144;
/** 물음 번호와 JSON 정수의 상한. 넘으면 JavaScript 의 수가 말없이 다른 값이 된다 */
export const ID_MAX = Number.MAX_SAFE_INTEGER;

const VERSION = 1;
export const HEAD = 6;

/** 잠근 것에 붙는 꼬리 */
export const TAG = 16;
/** 묶음 하나에 들어가는 속글의 상한 */
export const PLAIN_MAX = FRAME_MAX - HEAD - TAG;

export const KIND = { phoneHello: 0x01, deskHello: 0x02, deskAuth: 0x03, phoneAuth: 0x04, sealed: 0x10 } as const;
export type Kind = (typeof KIND)[keyof typeof KIND];

/** WebCrypto 가 받는 꼴. 함께 쓰는 메모리 위의 것은 아니다 */
export type Bytes = Uint8Array<ArrayBuffer>;

/**
 * 맺기나 메시지가 어긋났다. 글은 언제나 같다. `where` 는 처음 어긋난 곳의 이름이고, 값은 담지 않는다.
 * 이것이 나오면 그 연결은 끝이다.
 */
export class RemoteError extends Error {
    constructor(
        readonly where: string,
        /** 맺은 상대가 짝지은 PC 가 아니다. 그냥 끊긴 것과 달리 저절로 다시 잇지 않고, 짝을 다시 짓게 한다(규격 3.8) */
        readonly isOtherDesk = false,
    ) {
        super('맺지 못함');
        this.name = 'RemoteError';
    }
}

export function need(ok: boolean, where: string): asserts ok {
    if (!ok) throw new RemoteError(where);
}

export function cat(...parts: readonly (Uint8Array | readonly number[])[]): Bytes {
    const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
    let at = 0;
    for (const p of parts) {
        out.set(p, at);
        at += p.length;
    }
    return out;
}

/** `size` 바이트로 적은 정수 */
export function int(n: number, size: 2 | 4 | 8): Bytes {
    const out = new Uint8Array(8);
    new DataView(out.buffer).setBigUint64(0, BigInt(n));
    return out.slice(8 - size);
}

/** 길이(u32)를 앞에 붙인다 */
export const lp = (x: Uint8Array): Bytes => cat(int(x.length, 4), x);

/** 길이가 딱 `size` 인 것의 사본. 비밀에는 쓰지 않는다 — 사본이 남는다 */
export function exact(x: Uint8Array, size: number, where: string): Bytes {
    const own = cat(x);
    need(own.length === size, where);
    return own;
}

/** 물음 번호(u64). 0 이상 `ID_MAX` 이하의 정수 */
export function idBytes(id: number): Bytes {
    need(Number.isSafeInteger(id) && id >= 0, 'id');
    return int(id, 8);
}

/** 비밀을 `work` 에만 쓰고, 어떻게 끝나든 0 으로 덮는다 */
export async function spend<T>(secret: Uint8Array, work: (secret: Uint8Array) => Promise<T>): Promise<T> {
    try {
        return await work(secret);
    } finally {
        secret.fill(0);
    }
}

/**
 * 연결 하나에서 생긴 비밀을 모두 적어 두는 곳. 비밀은 생긴 자리에서 `keep` 에 넣고, 마지막으로 쓴 자리에서 `spend` 로 지운다.
 * 도중에 어긋나거나 그만두면 `close` 하나가 남은 것을 모두 지운다. 그 뒤에 늦게 생긴 것은 넣는 자리에서 지운다.
 */
export class Secrets {
    private kept: (Uint8Array | { close(): void })[] = [];
    private over = false;

    keep<T extends Uint8Array | { close(): void }>(made: T): T {
        this.kept.push(made);
        if (this.over) this.close();
        need(!this.over, 'spent');
        return made;
    }

    close(): void {
        this.over = true;
        for (const x of this.kept) {
            if (x instanceof Uint8Array) x.fill(0);
            else x.close();
        }
        this.kept = [];
    }

    get closed(): boolean {
        return this.over;
    }
}

export const same = (a: Uint8Array, b: Uint8Array): boolean => a.length === b.length && a.every((x, i) => x === b[i]);

/** 홀로 남은 대리 글자는 UTF-8 로 적을 수 없다. 그대로 적으면 말없이 다른 글이 된다 */
export const isText = (s: string): boolean => !/\p{Surrogate}/u.test(s);

export function utf8(s: string): Bytes {
    need(isText(s), 'text');
    return cat(new TextEncoder().encode(s));
}

/** 받은 UTF-8. 다시 적으면 받은 바이트와 같다 — 앞의 BOM 도 떼지 않는다 */
export function text(b: Uint8Array, where: string): string {
    try {
        return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(b);
    } catch {
        throw new RemoteError(where);
    }
}

/** 묶음의 앞머리. `size` 는 뒤에 오는 바이트 수 */
export function head(kind: Kind, size: number): Bytes {
    need(HEAD + size <= FRAME_MAX, 'size');
    return cat([VERSION, kind], int(size, 4));
}

export const frame = (kind: Kind, body: Uint8Array): Bytes => cat(head(kind, body.length), body);

/** 받은 묶음의 몸통. 크기와 판과 종류와 길이를 본다 */
export function body(data: Uint8Array, kind: Kind): Bytes {
    need(data.length <= FRAME_MAX, 'size');
    need(data.length >= HEAD && data[0] === VERSION, 'frame');
    need(data[1] === kind, 'kind');
    const rest = data.slice(HEAD);
    need(same(data.subarray(2, HEAD), int(rest.length, 4)), 'frame');
    return rest;
}

/** 속글을 앞에서부터 읽는다. 모자라거나 남으면 거절한다 */
export class Reader {
    private at = 0;
    constructor(private readonly data: Uint8Array) {}

    take(size: number, where: string): Bytes {
        need(size <= this.data.length - this.at, where);
        this.at += size;
        return this.data.slice(this.at - size, this.at);
    }
    /** 길이를 앞에 붙인 것 */
    long(where: string): Bytes {
        return this.take(new DataView(this.take(4, where).buffer).getUint32(0), where);
    }
    id(): number {
        const id = new DataView(this.take(8, 'id').buffer).getBigUint64(0);
        need(id <= BigInt(ID_MAX), 'id');
        return Number(id);
    }
    rest(): Bytes {
        return this.take(this.data.length - this.at, 'rest');
    }
    end(): void {
        need(this.at === this.data.length, 'rest');
    }
}
