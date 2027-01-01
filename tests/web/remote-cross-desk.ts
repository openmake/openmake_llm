/** 진짜 PC 없이 `remote-cross-phone.ts` 를 볼 때의 가짜 PC — 같은 파일로 약속하고, 패스키의 서명까지 확인한다 */
import assert from 'node:assert/strict';
import { createHash, createPublicKey, randomBytes, verify } from 'node:crypto';
import { setTimeout as rest } from 'node:timers/promises';
import { approveText, enrollText, unlockText } from '@/lib/remote/passkey';
import { put, type RelayFile, wait } from './remote-cross-files';
import { type AskSaid, commandAsk, type Heard } from './remote-desk';
import { Seat, v, vectorDesk } from './remote-desk-seat';

const sha = (x: string | Uint8Array) => createHash('sha256').update(x).digest();
const late = performance.now() + 60_000;
const isLate = () => performance.now() > late;
async function until(cond: () => boolean, what: string): Promise<void> {
    while (!cond()) {
        assert.ok(!isLate(), `되지 않음: ${what}`);
        await rest(10);
    }
}

/** 길이(u32)와 바이트가 이어진 것 */
function parts(b: Uint8Array): Buffer[] {
    const all = Buffer.from(b);
    const out: Buffer[] = [];
    for (let at = 0; at < all.length; at += 4 + out.at(-1)!.length) out.push(all.subarray(at + 4, at + 4 + all.readUInt32BE(at)));
    return out;
}

async function main(): Promise<void> {
    const said = await wait('relay.json', isLate);
    assert.ok(said, 'relay.json 이 없다');
    const { url, key, site } = JSON.parse(said) as RelayFile;
    const desk = await vectorDesk();
    const heard = async (kind: string, n = 1): Promise<Heard> => {
        await until(() => desk.of(kind).length >= n, `${kind} ${n}`);
        return desk.of(kind)[n - 1];
    };
    await assert.rejects(Seat.take(url, `${key}0`, desk, v('room')), /401/); // 다른 키는 받지 않는다

    const check = (client: Buffer, auth: Buffer, what: string, text: Uint8Array, flags: number) => {
        assert.deepEqual(JSON.parse(client.toString()), { type: `webauthn.${what}`, challenge: sha(text).toString('base64url'), origin: site, crossOrigin: false });
        assert.ok(auth.subarray(0, 32).equals(sha(new URL(site).hostname)) && auth[32] === flags, '인증기의 글');
    };

    // 짝짓기
    const first = await Seat.take(url, key, desk, v('room'));
    put('qr.txt', `${site}/remote#${await desk.qr(v('room'), v('psk'))}`);
    const digits = await wait('digits.txt', isLate);
    await until(() => desk.digits !== '', '맺음');
    assert.equal(digits, desk.digits);
    const n = await desk.enroll();
    const [auth, client] = parts((await heard('enrolled')).rest);
    check(client, auth, 'create', enrollText(desk.conn, n), 0x45);
    const cose = auth.subarray(-77);
    assert.equal(auth.length, 37 + 16 + 2 + 32 + 77);
    const passkey = createPublicKey({ format: 'jwk', key: { kty: 'EC', crv: 'P-256', x: cose.subarray(10, 42).toString('base64url'), y: cose.subarray(45).toString('base64url') } });
    const confirmed = (h: Heard, text: Uint8Array) => {
        const [id, auth, client, signature, user] = parts(h.rest);
        check(client, auth, 'get', text, 0x05);
        assert.deepEqual([id.length, auth.length, user.length], [32, 37, 16]);
        assert.ok(verify('sha256', Buffer.concat([auth, sha(client)]), passkey, signature), '서명');
    };

    const room = new Uint8Array(randomBytes(16));
    await desk.paired(room);
    await heard('paired_ok');
    let isOn = false;
    desk.first = async () => { await desk.ready(); isOn = true; };
    const seat = await Seat.take(url, key, desk, room);
    await until(() => first.code === 4409, '앞의 방이 닫힘');

    // 대화와 물음
    await until(() => isOn, '새 방에서 맺음');
    await desk.now({ asks: [] });
    const asked = (await heard('json')).json as { type: string; since: number };
    assert.deepEqual([asked.type, asked.since], ['chat', 0]);
    await desk.json({ type: 'chat', session: 's-1', chat: null });
    const ask = async (id: number, text: string): Promise<AskSaid> => {
        const it = await desk.ask(commandAsk(id, text));
        desk.drew(await heard('drawn', id), it);
        return it;
    };
    const ls = await ask(1, 'ls');
    confirmed(await heard('approve'), await approveText(desk.conn, { kind: 'ask', ...ls }));
    await desk.result(ls, true);
    const rm = await ask(2, 'rm x');
    await heard('deny');
    await desk.result(rm, true);

    // 잠금과 풀기
    const lock = await desk.locked();
    confirmed(await heard('unlock'), unlockText(desk.conn, lock));
    await desk.ready();
    await rest(300);
    seat.leave();
    console.log('가짜 PC: 모두 맞았다');
}

main().catch((e: unknown) => {
    console.error(e);
    process.exit(1);
});
