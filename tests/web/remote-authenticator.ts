/** 시험의 기기 잠금 — 묻지 않고 바로 확인하되, 답은 진짜 인증기와 같은 바이트이고 서명도 진짜다 */
import { createHash, generateKeyPairSync, type KeyObject, randomBytes, sign } from 'node:crypto';
import type { Passkey } from '../../apps/web/app/remote/passkey';

const [UP, UV, AT] = [0x01, 0x04, 0x40];
const sha = (x: string | Uint8Array) => createHash('sha256').update(x).digest();

/** `origin` 은 화면을 내준 서버의 출처다. 브라우저가 적는 것이라 화면이 고를 수 없다 */
export class Authenticator implements Passkey {
    private made: { id: Buffer; key: KeyObject; user: Uint8Array } | null = null;
    private count = 0;
    constructor(private readonly origin: string) {}

    isReady = async () => true;

    private client = (what: 'create' | 'get', challenge: BufferSource) => new Uint8Array(Buffer.from(JSON.stringify({
        type: `webauthn.${what}`, challenge: Buffer.from(challenge as Uint8Array).toString('base64url'), origin: this.origin, crossOrigin: false,
    })));
    private head(rpId: string, flags: number): Buffer {
        const count = Buffer.alloc(4);
        count.writeUInt32BE(++this.count);
        return Buffer.concat([sha(rpId), Buffer.from([flags]), count]);
    }

    create: Passkey['create'] = async (o) => {
        const { privateKey: key, publicKey } = generateKeyPairSync('ec', { namedCurve: 'P-256' });
        const jwk = publicKey.export({ format: 'jwk' });
        const [x, y] = [jwk.x!, jwk.y!].map((n) => Buffer.from(n, 'base64url'));
        const id = randomBytes(32);
        // COSE: EC2, ES256, P-256, X, Y
        const cose = Buffer.concat([Buffer.from('a5010203262001215820', 'hex'), x, Buffer.from('225820', 'hex'), y]);
        const auth = Buffer.concat([this.head(o.rp.id!, UP | UV | AT), Buffer.alloc(16), Buffer.from([0, id.length]), id, cose]);
        this.made = { id, key, user: new Uint8Array(o.user.id as Uint8Array) };
        return { credential: new Uint8Array(id), auth: new Uint8Array(auth), client: this.client('create', o.challenge) };
    };

    get: Passkey['get'] = async (o) => {
        const { made } = this;
        if (!made || !o.allowCredentials?.some((c) => made.id.equals(c.id as Uint8Array))) throw new DOMException('없음', 'NotAllowedError');
        const auth = this.head(o.rpId!, UP | UV);
        const client = this.client('get', o.challenge);
        const signature = sign('sha256', Buffer.concat([auth, sha(client)]), made.key);
        return { credential: new Uint8Array(made.id), auth: new Uint8Array(auth), client, signature: new Uint8Array(signature), user: made.user };
    };
}
