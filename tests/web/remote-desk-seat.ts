/** 벡터의 신원을 가진 가짜 PC 와, 그 PC 가 진짜 소켓으로 중계에 앉는 자리 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { WebSocket } from 'ws';
import type { RelayLine } from '../../apps/web/app/remote/relay';
import { FakeDesk, hex } from './remote-desk';

const INPUTS = new Map(readFileSync('tests/web/remote-vectors/inputs.txt', 'utf8').trim().split('\n').map((l) => l.split('=') as [string, string]));
export const v = (name: string) => new Uint8Array(Buffer.from(INPUTS.get(name)!, 'hex'));

export async function vectorDesk(): Promise<FakeDesk> {
    const b64 = (b: Uint8Array) => Buffer.from(b).toString('base64url');
    const pub = v('d_id_pub');
    const [x, y] = [b64(pub.slice(1, 33)), b64(pub.slice(33))];
    const key = (more: object, use: KeyUsage) =>
        crypto.subtle.importKey('jwk', { kty: 'EC', crv: 'P-256', x, y, ...more }, { name: 'ECDSA', namedCurve: 'P-256' }, true, [use]);
    const desk = await FakeDesk.make({ privateKey: await key({ d: b64(v('d_id')) }, 'sign'), publicKey: await key({}, 'verify') });
    desk.publicKey = pub;
    return desk;
}

/** 진짜 소켓으로 중계에 앉는 PC. 맺고 말하는 것은 가짜 PC 가 하고, 여기서는 묶음만 나른다 */
export class Seat {
    /** 폰이 떠난 수와, 이 자리가 닫힌 번호 */
    away = 0;
    code = 0;
    private phone: RelayLine | null = null;
    private constructor(private readonly ws: WebSocket) {}

    static async take(url: string, key: string, desk: FakeDesk, room: Uint8Array): Promise<Seat> {
        if (!desk.seats.has(hex(room))) desk.seats.set(hex(room), undefined);
        const ws = new WebSocket(url, { headers: { authorization: `Bearer ${key}` } });
        const seat = new Seat(ws);
        ws.on('close', (code) => { seat.code = code; });
        ws.on('message', (data: Buffer) => {
            if (data[1] !== 0x81) return seat.phone!.send(new Uint8Array(data));
            seat.phone?.close();
            seat.phone = null;
            if (data[6] === 0) { seat.away += 1; return; }
            seat.phone = desk.dial(room, { peer: () => undefined, frame: (x) => ws.send(x), closed: (c) => assert.fail(`PC 가 닫음 ${c}`) });
        });
        await new Promise((go, no) => { ws.on('open', go); ws.on('error', no); });
        ws.send(Buffer.from([1, 0x80, 0, 0, 0, 16, ...room]));
        return seat;
    }

    /** 폰의 자리를 비운다 */
    drop = () => this.ws.send(Buffer.from([1, 0x82, 0, 0, 0, 0]));
    leave = () => this.ws.close();
    end = () => this.ws.terminate();
}
