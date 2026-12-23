/**
 * 스크래퍼 브라우저의 내부망 접근 차단 — 실제 Chrome 으로 본다(Chrome 이 없거나 CI 면 건너뛴다).
 *
 * `localhost` 는 브라우저가 스스로 루프백으로 푸는 이름이다. 가드의 조회에는 공개 주소를 답해, 두 조회 사이에
 * 답이 바뀌는 DNS rebinding 과 같은 상황을 만든다. 내부 서버에 요청이 하나도 닿지 않아야 한다.
 */
import * as dgram from 'node:dgram';
import * as http from 'node:http';
import * as net from 'node:net';
import type { AddressInfo } from 'node:net';
import { findChrome } from '@openmake/local-bridge-core';

const PUBLIC_IP = '93.184.216.34';
const lookup = jest.fn();
jest.mock('node:dns/promises', () => ({ __esModule: true, default: { lookup: (...args: unknown[]) => lookup(...args) } }));
// 제품은 playwright 가 받아 둔 브라우저를 쓴다 — 시험은 이 장비의 Chrome 으로 바꿔 띄운다
jest.mock('playwright-core', () => {
    const actual = jest.requireActual('playwright-core');
    return {
        chromium: {
            launch: (options: Record<string, unknown>) => actual.chromium.launch({
                ...options, executablePath: jest.requireActual('@openmake/local-bridge-core').findChrome(),
            }),
        },
    };
});

import { renderPageHtml } from '../web-scraper-playwright';

const describeIfChrome = findChrome() && process.env.CI !== 'true' ? describe : describe.skip;
const allowedBefore = process.env.SSRF_ALLOWED_HOSTS;
const RENDER_TIMEOUT_MS = 15_000;

describeIfChrome('스크래퍼 브라우저 — 실제 Chrome', () => {
    let site: http.Server;
    let internal: http.Server;
    let udp: dgram.Socket;
    let sitePort = 0;
    let internalPort = 0;
    let tcp: net.Server;
    let udpPort = 0;
    let tcpPort = 0;
    let internalHits: string[] = [];
    let udpPackets = 0;
    let tcpConnections = 0;
    let lookups = new Map<string, number>();

    const pages: Record<string, () => string> = {
        '/plain': () => '<title>ok</title><p>render-ok</p>',
        '/iframe': () => `<p>outer</p><iframe src="http://localhost:${internalPort}/iframe"></iframe>`
            + `<img src="http://127.0.0.1:${internalPort}/img">`
            + `<script>fetch('http://localhost:${internalPort}/fetch', { mode: 'no-cors' }).catch(() => {});</script>`,
        '/webrtc': () => `<p>rtc</p><script>
            const pc = new RTCPeerConnection({ iceServers: [
                { urls: 'stun:127.0.0.1:${udpPort}' },
                { urls: 'turn:127.0.0.1:${tcpPort}?transport=tcp', username: 'u', credential: 'c' },
            ] });
            pc.createDataChannel('x');
            pc.createOffer().then((offer) => pc.setLocalDescription(offer));
            setTimeout(() => { document.title = 'rtc-done'; }, 1500);
            fetch('/slow');
        </script>`,
    };

    beforeAll(async () => {
        internal = http.createServer((req, res) => {
            internalHits.push(req.url ?? '');
            res.writeHead(200, { 'content-type': 'text/html' }).end('internal-secret');
        });
        site = http.createServer((req, res) => {
            if (req.url === '/redirect') {
                res.writeHead(302, { location: `http://localhost:${internalPort}/redirected` }).end();
                return;
            }
            if (req.url === '/slow') {
                setTimeout(() => res.writeHead(200).end('slow'), 2000);
                return;
            }
            const body = pages[req.url ?? '']?.();
            res.writeHead(body ? 200 : 404, { 'content-type': 'text/html' }).end(body ?? '');
        });
        udp = dgram.createSocket('udp4');
        udp.on('message', () => { udpPackets += 1; });
        tcp = net.createServer((socket) => { tcpConnections += 1; socket.destroy(); });
        await Promise.all([
            new Promise<void>((resolve) => tcp.listen(0, '127.0.0.1', () => resolve())),
            new Promise<void>((resolve) => internal.listen(0, '127.0.0.1', () => resolve())),
            new Promise<void>((resolve) => site.listen(0, '127.0.0.1', () => resolve())),
            new Promise<void>((resolve) => udp.bind(0, '127.0.0.1', () => resolve())),
        ]);
        sitePort = (site.address() as AddressInfo).port;
        internalPort = (internal.address() as AddressInfo).port;
        udpPort = udp.address().port;
        tcpPort = (tcp.address() as AddressInfo).port;
        process.env.SSRF_ALLOWED_HOSTS = `site.example:${sitePort}`;
    });

    beforeEach(() => {
        internalHits = [];
        udpPackets = 0;
        tcpConnections = 0;
        lookups = new Map();
        lookup.mockImplementation(async (hostname: string) => {
            const count = (lookups.get(hostname) ?? 0) + 1;
            lookups.set(hostname, count);
            if (hostname === 'site.example') return [{ address: '127.0.0.1' }];
            // 첫 조회에는 공개 주소, 다음부터는 내부 주소 — 가드 사이의 답이 바뀌는 상황
            if (hostname === 'localhost') return [{ address: count === 1 ? PUBLIC_IP : '127.0.0.1' }];
            return [{ address: hostname }];
        });
    });

    afterAll(async () => {
        if (allowedBefore === undefined) delete process.env.SSRF_ALLOWED_HOSTS;
        else process.env.SSRF_ALLOWED_HOSTS = allowedBefore;
        udp.close();
        await Promise.all([site, internal, tcp].map((server) => new Promise<void>((resolve) => server.close(() => resolve()))));
    });

    it('허용한 페이지는 프록시를 지나 그대로 렌더링한다', async () => {
        const html = await renderPageHtml(`http://site.example:${sitePort}/plain`, RENDER_TIMEOUT_MS);
        expect(html).toContain('render-ok');
    }, 30_000);

    it('내부 주소로 가는 리다이렉트가 내부 서버에 닿지 않는다', async () => {
        // 리다이렉트 목적지는 요청 가드를 거치지 않는다 — 프록시의 첫 조회부터 내부 주소가 되게 한다
        lookups.set('localhost', 1);
        await renderPageHtml(`http://site.example:${sitePort}/redirect`, RENDER_TIMEOUT_MS).catch(() => undefined);
        expect(internalHits).toEqual([]);
    }, 30_000);

    it('iframe·이미지·fetch 가 가드를 통과한 뒤 이름이 내부로 바뀌어도 내부 서버에 닿지 않는다', async () => {
        const html = await renderPageHtml(`http://site.example:${sitePort}/iframe`, RENDER_TIMEOUT_MS);
        expect(html).toContain('outer');
        expect(internalHits).toEqual([]);
    }, 30_000);

    it('WebRTC 가 프록시를 비켜 내부로 UDP 를 보내거나 TCP 로 잇지 않는다', async () => {
        const html = await renderPageHtml(`http://site.example:${sitePort}/webrtc`, RENDER_TIMEOUT_MS);
        expect(html).toContain('rtc-done');
        expect({ udpPackets, tcpConnections }).toEqual({ udpPackets: 0, tcpConnections: 0 });
    }, 30_000);
});
