/**
 * 주소를 고정하는 전달 프록시 — 스크래퍼 브라우저의 모든 연결이 지나는 자리다.
 * 실제 로컬 서버에 붙여 본다: 이름은 시험용 리졸버로만 풀리므로, 프록시가 이름으로 연결하면 실패한다.
 */
import * as http from 'node:http';
import * as net from 'node:net';
import type { AddressInfo } from 'node:net';
import { startPinnedForwardProxy, type PinnedForwardProxy } from '../pinned-forward-proxy';
import type { DnsResolver } from '../ssrf-guard';

const PUBLIC_IP = '93.184.216.34';
const allowedBefore = process.env.SSRF_ALLOWED_HOSTS;

let target: http.Server;
let targetPort = 0;
let seen: Array<{ url: string; host: string; proxyHeader: boolean }> = [];
let proxy: PinnedForwardProxy | undefined;

beforeAll(async () => {
    target = http.createServer((req, res) => {
        seen.push({
            url: req.url ?? '',
            host: String(req.headers.host),
            proxyHeader: 'proxy-connection' in req.headers || 'proxy-authorization' in req.headers,
        });
        res.writeHead(200, { 'content-type': 'text/plain' });
        res.end('target-body');
    });
    await new Promise<void>((resolve) => target.listen(0, '127.0.0.1', () => resolve()));
    targetPort = (target.address() as AddressInfo).port;
});

beforeEach(() => {
    seen = [];
    // 시험 서버는 루프백에 있으므로 이 이름·포트만 허용목록에 넣는다
    process.env.SSRF_ALLOWED_HOSTS = `allowed.example:${targetPort}`;
});

afterEach(async () => {
    await proxy?.close();
    proxy = undefined;
});

afterAll(async () => {
    if (allowedBefore === undefined) delete process.env.SSRF_ALLOWED_HOSTS;
    else process.env.SSRF_ALLOWED_HOSTS = allowedBefore;
    await new Promise<void>((resolve) => target.close(() => resolve()));
});

/** 프록시에 절대 주소 형식으로 GET 을 보낸다 — 브라우저가 평문 HTTP 를 보내는 방식 */
function getThroughProxy(proxyUrl: string, url: string): Promise<{ status: number; body: string }> {
    const { hostname, port } = new URL(proxyUrl);
    return new Promise((resolve, reject) => {
        const req = http.request({
            host: hostname, port, path: url, headers: { host: new URL(url).host, 'proxy-connection': 'keep-alive' },
        }, (res) => {
            let body = '';
            res.on('data', (chunk: Buffer) => { body += chunk.toString(); });
            res.on('end', () => resolve({ status: res.statusCode ?? 0, body }));
        });
        req.on('error', reject);
        req.end();
    });
}

/** CONNECT 를 보내고, 열리면 터널 안에서 GET 을 한 번 한다 */
function connectThroughProxy(proxyUrl: string, authority: string): Promise<{ status: number; body: string }> {
    const { hostname, port } = new URL(proxyUrl);
    return new Promise((resolve, reject) => {
        const socket = net.connect(Number(port), hostname, () => {
            socket.write(`CONNECT ${authority} HTTP/1.1\r\nHost: ${authority}\r\n\r\n`);
        });
        let text = '';
        let asked = false;
        socket.on('data', (chunk) => {
            text += chunk.toString();
            if (!asked && text.startsWith('HTTP/1.1 200')) {
                asked = true;
                socket.write(`GET /tunnel HTTP/1.1\r\nHost: ${authority}\r\nConnection: close\r\n\r\n`);
            }
        });
        socket.on('close', () => resolve({ status: Number(text.split(' ')[1] ?? 0), body: text }));
        socket.on('error', reject);
    });
}

const answers = (...addresses: string[]): DnsResolver => async () => addresses.map((address) => ({ address }));

describe('허용한 목적지', () => {
    it('평문 요청을 검사한 주소로 전달하고, 프록시 헤더는 넘기지 않는다', async () => {
        proxy = await startPinnedForwardProxy(answers('127.0.0.1'));
        const result = await getThroughProxy(proxy.url, `http://allowed.example:${targetPort}/page?q=1`);
        expect(result).toEqual({ status: 200, body: 'target-body' });
        expect(seen).toEqual([{ url: '/page?q=1', host: `allowed.example:${targetPort}`, proxyHeader: false }]);
    });

    it('CONNECT 터널을 검사한 주소로 잇는다', async () => {
        proxy = await startPinnedForwardProxy(answers('127.0.0.1'));
        const result = await connectThroughProxy(proxy.url, `allowed.example:${targetPort}`);
        expect(result.status).toBe(200);
        expect(result.body).toContain('target-body');
        expect(seen.map((entry) => entry.url)).toEqual(['/tunnel']);
    });

    it('이름은 연결마다 한 번만 풀고, 두 번째 답이 달라도 첫 검사 주소로 연결한다', async () => {
        let calls = 0;
        const rebinding: DnsResolver = async () => {
            calls += 1;
            return [{ address: calls === 1 ? '127.0.0.1' : '169.254.169.254' }];
        };
        proxy = await startPinnedForwardProxy(rebinding);
        expect((await connectThroughProxy(proxy.url, `allowed.example:${targetPort}`)).status).toBe(200);
        expect(calls).toBe(1);
        expect(seen).toHaveLength(1);
        // 다음 연결은 새로 풀어 검사하므로 바뀐 답이 여기서 걸린다
        expect((await connectThroughProxy(proxy.url, `other.example:${targetPort}`)).status).toBe(403);
    });
});

describe('막는 목적지', () => {
    it.each([
        ['루프백', '127.0.0.1'],
        ['CGNAT·오버레이', '100.64.0.7'],
        ['CGNAT·오버레이 끝', '100.127.255.254'],
        ['메타데이터', '169.254.169.254'],
        ['IPv6 루프백', '::1'],
    ])('%s 로 풀리는 이름은 요청도 터널도 403', async (_label, address) => {
        proxy = await startPinnedForwardProxy(answers(address));
        expect((await getThroughProxy(proxy.url, `http://rebind.example:${targetPort}/`)).status).toBe(403);
        expect((await connectThroughProxy(proxy.url, `rebind.example:${targetPort}`)).status).toBe(403);
        expect(seen).toEqual([]);
    });

    it.each([
        ['뒤에 섞임', [PUBLIC_IP, '127.0.0.1']],
        ['앞에 섞임', ['10.0.0.5', PUBLIC_IP]],
        ['IPv6 로 섞임', [PUBLIC_IP, 'fd00::1']],
    ])('여러 주소 가운데 하나라도 내부면 403 — %s', async (_label, addresses) => {
        proxy = await startPinnedForwardProxy(answers(...addresses));
        expect((await connectThroughProxy(proxy.url, 'mixed.example:443')).status).toBe(403);
        expect((await getThroughProxy(proxy.url, 'http://mixed.example/')).status).toBe(403);
    });

    it('주소가 하나도 없으면 403', async () => {
        proxy = await startPinnedForwardProxy(answers());
        expect((await connectThroughProxy(proxy.url, 'empty.example:443')).status).toBe(403);
    });

    it('CONNECT 대상이 호스트:포트 꼴이 아니거나 평문 http 가 아닌 요청은 400', async () => {
        const resolver = jest.fn(answers('127.0.0.1'));
        proxy = await startPinnedForwardProxy(resolver);
        expect((await connectThroughProxy(proxy.url, `user@allowed.example:${targetPort}`)).status).toBe(400);
        expect((await getThroughProxy(proxy.url, 'ftp://allowed.example/')).status).toBe(400);
        expect(resolver).not.toHaveBeenCalled();
    });
});

it('close 는 열린 터널까지 끊고 포트를 닫는다', async () => {
    proxy = await startPinnedForwardProxy(answers('127.0.0.1'));
    const { hostname, port } = new URL(proxy.url);
    const socket = net.connect(Number(port), hostname);
    await new Promise<void>((resolve) => socket.on('connect', () => resolve()));
    socket.write(`CONNECT allowed.example:${targetPort} HTTP/1.1\r\n\r\n`);
    await new Promise<void>((resolve) => socket.once('data', () => resolve()));
    const closed = new Promise<void>((resolve) => socket.on('close', () => resolve()));
    socket.on('error', () => undefined);
    await proxy.close();
    await closed;
    await expect(getThroughProxy(proxy.url, `http://allowed.example:${targetPort}/`)).rejects.toThrow('ECONNREFUSED');
    proxy = undefined;
});
