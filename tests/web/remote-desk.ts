/**
 * 폰 화면 시험의 PC — 가짜 중계에 앉아 규격대로 맺고, 말하고, 폰의 말을 푼다.
 * 패스키의 답은 서명 대신 폰이 확인받은 글(challenge)을 그대로 담아, PC 가 기다리는 글과 같은지 본다.
 */
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { type Identity, type Answer } from '@/lib/remote';
import { cat, frame, int, KIND, lp, Secrets, utf8 } from '@/lib/remote/bytes';
import { appKeys, earlySecret, helloKeys, sixDigits } from '@/lib/remote/handshake';
import { agree, finished, Lane, sha256, signedText } from '@/lib/remote/keys';
import { approveText, enrollText, unlockText } from '@/lib/remote/passkey';
import type { Passkey } from '../../apps/web/app/remote/passkey';
import type { Dial, RelayEvents } from '../../apps/web/app/remote/relay';
import type { Pair, Store } from '../../apps/web/app/remote/store';

const subtle = globalThis.crypto.subtle;
export const hex = (b: Uint8Array) => Buffer.from(b).toString('hex');
export const fill = (size: number, x: number) => new Uint8Array(size).fill(x);
const SAYS: Record<number, string> = { 1: 'json', 3: 'approve', 4: 'deny', 5: 'drawn', 0x30: 'enrolled', 0x31: 'unlock', 0x32: 'paired_ok' };
export const CREDENTIAL = fill(20, 0xcc);

/** 폰이 한 말 */
export interface Heard { kind: string; id?: number; n?: string; rest: Uint8Array; json?: unknown }

type Keys = { privateKey: CryptoKey; publicKey: CryptoKey };
export interface AskSaid { id: number; n: Uint8Array; session: string; shown: Uint8Array }

/** 물음의 글. 시안의 명령 물음 */
export const commandAsk = (id: number, text: string, over: object = {}) => ({
    v: 1, id, title: '명령을 돌리려고 합니다', body: '', detail: null,
    command: { text, notes: [], skill: null, folder: '/work/omk', sandbox: true, sandboxNote: '네트워크 없음' }, ...over,
});

export class FakeDesk {
    readonly heard: Heard[] = [];
    /** 폰이 앉은 방. 붙을 때마다 하나씩 */
    readonly dialed: string[] = [];
    readonly closes: string[] = [];
    digits = '';
    conn = new Uint8Array(0);
    /** PC 가 앉은 방과, 짝짓기면 그 비밀 */
    readonly seats = new Map<string, Uint8Array | undefined>();
    /** 맺으면 바로 할 말 */
    first: (() => Promise<void>) | null = null;
    /** 자리를 말하지 않는 중계, 맺기에 답하지 않는 PC */
    isSeatless = false;
    isMute = false;
    private on: RelayEvents | null = null;
    private mine: Lane | null = null;
    private theirs: Lane | null = null;
    private count = 0;

    private constructor(private who: Keys, public publicKey: Uint8Array) {}

    /** `own` 은 정해 둔 신원(벡터의 열쇠). 없으면 새로 만든다 */
    static async make(own?: Keys): Promise<FakeDesk> {
        const who = own ?? await subtle.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, false, ['sign', 'verify']);
        return new FakeDesk(who, new Uint8Array(await subtle.exportKey('raw', who.publicKey)));
    }

    /** 짝짓기 QR 의 `#` 뒤 */
    async qr(room: Uint8Array, secret: Uint8Array): Promise<string> {
        this.seats.set(hex(room), secret);
        return `omk1.${Buffer.from(cat([1], room, await sha256(this.publicKey), secret)).toString('base64url')}`;
    }

    readonly dial: Dial = (room, on) => {
        const at = hex(room);
        this.dialed.push(at);
        let isOver = false;
        const safe: RelayEvents = {
            peer: (x) => { if (!isOver) on.peer(x); }, frame: (x) => { if (!isOver) on.frame(x); },
            closed: (x) => { if (!isOver) { isOver = true; on.closed(x); } },
        };
        queueMicrotask(() => {
            if (!this.seats.has(at)) return safe.closed(4404);
            this.on = safe;
            this.mine = this.theirs = null;
            if (!this.isSeatless) safe.peer(true);
        });
        let work = Promise.resolve();
        return {
            send: (data) => { work = work.then(() => this.take(data, this.seats.get(at))); },
            close: () => { if (!isOver) this.closes.push(at); isOver = true; },
        };
    };

    private finish: ((auth: Uint8Array) => Promise<void>) | null = null;

    private async take(data: Uint8Array, secret?: Uint8Array): Promise<void> {
        const body = data.slice();
        if (body[1] === KIND.phoneHello) return this.isMute ? undefined : this.greet(body, secret);
        if (body[1] === KIND.phoneAuth) return this.finish?.(body);
        const plain = await this.theirs!.open(KIND.sealed, body);
        const kind = SAYS[plain[0]];
        const hasId = ['approve', 'deny', 'drawn'].includes(kind);
        const at = hasId ? 9 : 1;
        this.heard.push({
            kind, rest: plain.slice(kind === 'json' ? 1 : at + 32),
            ...(hasId ? { id: Number(Buffer.from(plain).readBigUInt64BE(1)) } : {}),
            ...(kind === 'json' ? { json: JSON.parse(Buffer.from(plain.slice(1)).toString()) } : { n: hex(plain.slice(at, at + 32)) }),
        });
    }

    private async greet(hello: Uint8Array, secret?: Uint8Array): Promise<void> {
        const once = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits']);
        const deskHello = frame(KIND.deskHello, cat(fill(32, 0), new Uint8Array(await subtle.exportKey('raw', once.publicKey))));
        const t2 = cat(hello, deskHello);
        const keys = await helloKeys(new Secrets(), await earlySecret(secret?.slice()), await agree(once.privateKey, hello.slice(55, 120)), t2);
        const t3 = cat(t2, this.publicKey);
        const sig = new Uint8Array(await subtle.sign({ name: 'ECDSA', hash: 'SHA-256' }, this.who.privateKey, await signedText('desk', t3)));
        const t5 = cat(t3, sig, await finished(keys.desk, cat(t3, sig)));
        const app = await appKeys(new Secrets(), keys.master, t5);
        const auth = await (await Lane.of(keys.desk)).seal(KIND.deskAuth, t5.slice(t2.length));
        const phone = await Lane.of(keys.phone);
        this.finish = async (data) => {
            const t8 = cat(t5, await phone.open(KIND.phoneAuth, data));
            const made = [await sha256(t8), await sixDigits(keys.master, t8), await Lane.of(app.desk), await Lane.of(app.phone)] as const;
            // 한 번에 얹는다 — `conn` 이나 숫자가 보이면 이미 말하고 들을 수 있다
            [this.conn, this.digits, this.mine, this.theirs] = made;
            await this.first?.();
        };
        this.on!.frame(deskHello);
        this.on!.frame(auth);
    }

    async say(plain: Uint8Array): Promise<void> {
        const { on } = this;
        on!.frame(await this.mine!.seal(KIND.sealed, plain));
    }
    raw = (data: Uint8Array) => this.on!.frame(data);
    once = () => fill(32, ++this.count);
    json = (value: unknown) => this.say(cat([1], utf8(typeof value === 'string' ? value : JSON.stringify(value))));
    ready = () => this.say(new Uint8Array([0x20]));
    async locked(): Promise<Uint8Array> { const n = this.once(); await this.say(cat([0x21], n)); return n; }
    async enroll(): Promise<Uint8Array> { const n = this.once(); await this.say(cat([0x22], n, fill(16, 9))); return n; }
    paired = (room: Uint8Array) => this.say(cat([0x23], room));
    async ask(shown: { id: number }, session = 's-1'): Promise<AskSaid> {
        const said = { id: shown.id, n: this.once(), session, shown: utf8(JSON.stringify(shown)) };
        await this.say(cat([2], int(said.id, 8), said.n, lp(utf8(session)), said.shown));
        return said;
    }
    result = (ask: AskSaid, isTaken: boolean) => this.say(cat([0x24], int(ask.id, 8), ask.n, [isTaken ? 1 : 0]));
    now = (over: object = {}) => this.json({ type: 'now', session: 's-1', asks: [], deskOnly: [], untold: 0, ...over });
    /** 중계가 닫는다 */
    drop = (code: number) => this.on!.closed(code);
    sit = () => this.on!.peer(true);
    leave = () => this.on!.peer(false);

    of = (kind: string) => this.heard.filter((h) => h.kind === kind);

    /** 폰이 기기 잠금으로 확인한 글이 이 글인가 */
    private confirmed(h: Heard, wanted: Uint8Array): void {
        const challenge = createHash('sha256').update(wanted).digest('base64url');
        assert.ok(Buffer.from(h.rest).includes(challenge), `${h.kind}: 다른 글을 확인했다`);
    }
    approved = async (h: Heard, ask: AskSaid) => this.confirmed(h, await approveText(this.conn, { kind: 'ask', ...ask }));
    enrolled = (h: Heard, n: Uint8Array) => this.confirmed(h, enrollText(this.conn, n));
    unlocked = (h: Heard, n: Uint8Array) => this.confirmed(h, unlockText(this.conn, n));
    drew(h: Heard, ask: AskSaid): void {
        assert.deepEqual([h.id, h.n, hex(h.rest)], [ask.id, hex(ask.n), createHash('sha256').update(ask.shown).digest('hex')]);
    }
}

/** 시험이 답을 쥐고 있는 기기 잠금 */
export class FakePasskey implements Passkey {
    ready = true;
    readonly hosts: (string | undefined)[] = [];
    readonly signals: AbortSignal[] = [];
    /** 'ok' 면 바로 확인되고, 'no' 면 그만둔 것, 'wait' 면 `release` 를 부를 때까지 기다린다 */
    mode: 'ok' | 'no' | 'wait' = 'ok';
    release: () => void = () => undefined;

    isReady = async () => this.ready;
    private async check(signal: AbortSignal): Promise<void> {
        this.signals.push(signal);
        if (this.mode === 'wait') await new Promise<void>((go) => { this.release = go; });
        if (this.mode === 'no') throw new DOMException('no', 'NotAllowedError');
    }
    private static client = (challenge: BufferSource) => utf8(JSON.stringify({ challenge: Buffer.from(challenge as Uint8Array).toString('base64url') }));
    create: Passkey['create'] = async (o, signal) => {
        this.hosts.push(o.rp.id);
        await this.check(signal);
        return { credential: CREDENTIAL, auth: fill(64, 1), client: FakePasskey.client(o.challenge) };
    };
    get: Passkey['get'] = async (o, signal): Promise<Answer> => {
        this.hosts.push(o.rpId);
        assert.deepEqual(o.allowCredentials?.map((c) => hex(c.id as Uint8Array)), [hex(CREDENTIAL)]);
        await this.check(signal);
        return { credential: CREDENTIAL, auth: fill(37, 1), client: FakePasskey.client(o.challenge), signature: fill(70, 2), user: fill(16, 9) };
    };
}

export class FakeStore implements Store {
    pair: Pair | null = null;
    isBroken = false;
    saves = 0;
    load = async () => { if (this.isBroken) throw new Error('막힘'); return this.pair; };
    /** 적는 데 걸리는 동안 */
    slow: Promise<void> | null = null;
    save = async (pair: Pair) => { await this.slow; if (this.isBroken) throw new Error('막힘'); this.saves++; this.pair = pair; };
    clear = async (room: Uint8Array) => { if (this.pair && hex(this.pair.room) === hex(room)) this.pair = null; };
    /** 이미 짝지은 폰 */
    keep(identity: Identity, desk: FakeDesk, room: Uint8Array): void {
        this.pair = { identity, desk: desk.publicKey, credential: CREDENTIAL, room };
        desk.seats.set(hex(room), undefined);
    }
}
