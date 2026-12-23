/**
 * 이름이 여러 주소로 풀릴 때의 허용목록(보안 점검 H-6) — `localhost` 는 `127.0.0.1` 과 `::1` 을 함께 낸다.
 * 허용목록이 연 주소로만 연결하고, 열지 않은 주소로는 어떤 순서로 와도 연결하지 않는다.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import { createPinnedFetch, resolveOutboundUrl, safeFetch, validateOutboundUrl, type DnsResolver } from '../security/ssrf-guard';

const ORIGINAL = process.env.SSRF_ALLOWED_HOSTS;
const resolvesTo = (...addresses: string[]): DnsResolver => async () => addresses.map((address) => ({ address }));
const pinned = async (allowed: string, url: string, ...addresses: string[]): Promise<string> => {
    process.env.SSRF_ALLOWED_HOSTS = allowed;
    return (await resolveOutboundUrl(url, resolvesTo(...addresses))).address;
};

afterEach(() => {
    if (ORIGINAL === undefined) delete process.env.SSRF_ALLOWED_HOSTS;
    else process.env.SSRF_ALLOWED_HOSTS = ORIGINAL;
});

describe('허용한 주소가 있고 나머지가 막힌 주소면 허용한 주소로만 고정한다', () => {
    it.each([
        ['127.0.0.1:9100', 'http://localhost:9100/mcp', ['127.0.0.1', '::1'], '127.0.0.1'],
        ['127.0.0.1:9100', 'http://localhost:9100/mcp', ['::1', '127.0.0.1'], '127.0.0.1'],
        ['127.0.0.1', 'http://localhost:8080/', ['::1', '127.0.0.1'], '127.0.0.1'],
        ['10.1.0.0/16', 'http://rag.internal/', ['fd00::5', '10.1.2.3'], '10.1.2.3'],
        ['192.168.0.45', 'http://nas.internal/', ['10.0.0.9', '192.168.0.45'], '192.168.0.45'],
    ])('%s 로 %s', async (allowed, url, addresses, expected) => {
        await expect(pinned(allowed, url, ...addresses)).resolves.toBe(expected);
    });

    it('이름으로 허용하면 종전대로 모든 주소를 허용하고 첫 주소로 고정한다', async () => {
        await expect(pinned('localhost:9100', 'http://localhost:9100/', '::1', '127.0.0.1')).resolves.toBe('::1');
        await expect(pinned('rag.internal', 'http://rag.internal/', '10.0.0.5', 'fd00::5')).resolves.toBe('10.0.0.5');
    });
});

describe('열지 않은 것은 그대로 거절한다', () => {
    it.each([
        ['허용목록 없이 공인·사설이 섞인 이름', '', 'http://mixed.example/', ['93.184.216.34', '127.0.0.1']],
        ['허용한 주소 말고 허용하지 않은 공인 주소까지 섞인 이름', '127.0.0.1', 'http://mixed.example/', ['93.184.216.34', '127.0.0.1', '10.0.0.5']],
        ['허용한 포트가 아닌 요청', '127.0.0.1:9100', 'http://localhost:5432/', ['127.0.0.1', '::1']],
        ['허용한 주소가 하나도 없는 이름', '127.0.0.1:9100', 'http://localhost:9100/', ['::1']],
        ['이름 항목의 포트가 다른 요청', 'localhost:9100', 'http://localhost:6379/', ['127.0.0.1', '::1']],
    ])('%s', async (_name, allowed, url, addresses) => {
        await expect(pinned(allowed, url, ...addresses)).rejects.toThrow('resolved to blocked IP range');
    });
});

describe('실제 연결', () => {
    const servers: http.Server[] = [];
    const listen = (host: string, port: number, body: string): Promise<number> => new Promise((resolve, reject) => {
        const server = http.createServer((_req, res) => { res.end(body); });
        servers.push(server);
        server.once('error', reject);
        server.listen(port, host, () => resolve((server.address() as AddressInfo).port));
    });
    afterEach(async () => {
        await Promise.all(servers.splice(0).map((server) => new Promise((resolve) => { server.closeAllConnections(); server.close(resolve); })));
    });

    it('허용하지 않은 ::1 에 같은 포트의 서버가 있어도 127.0.0.1 로만 간다', async () => {
        const port = await listen('127.0.0.1', 0, '허용한 서버');
        await listen('::1', port, '막힌 서버');
        process.env.SSRF_ALLOWED_HOSTS = `127.0.0.1:${port}`;
        const url = `http://localhost:${port}/`;
        const resolver = resolvesTo('::1', '127.0.0.1');
        await expect(safeFetch(url, undefined, resolver).then((r) => r.text())).resolves.toBe('허용한 서버');
        await expect(createPinnedFetch(resolver)(url).then((r) => r.text())).resolves.toBe('허용한 서버');
        await expect(validateOutboundUrl(url, resolver)).resolves.toBeInstanceOf(URL);
    });

    it('시스템 조회로 푼 localhost 도 통과한다', async () => {
        const port = await listen('127.0.0.1', 0, '허용한 서버');
        process.env.SSRF_ALLOWED_HOSTS = `127.0.0.1:${port}`;
        await expect(safeFetch(`http://localhost:${port}/`).then((r) => r.text())).resolves.toBe('허용한 서버');
    });
});
