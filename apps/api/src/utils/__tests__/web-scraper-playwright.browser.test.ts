/**
 * 스크래퍼 브라우저의 내부망 접근 차단 — 실제 Chrome 으로 본다(Chrome 이 없거나 CI 면 그 시험만 건너뛴다).
 * 가드와 프록시가 이어진 길은 브라우저 자리에 요청만 보내는 대역을 넣어 CI 에서도 본다.
 *
 * `localhost` 는 브라우저가 스스로 루프백으로 푸는 이름이다. 가드의 조회에는 공개 주소를 답해, 두 조회 사이에
 * 답이 바뀌는 DNS rebinding 과 같은 상황을 만든다. 내부 서버에 요청이 하나도 닿지 않아야 한다.
 */
import * as dgram from 'node:dgram';
import * as http from 'node:http';
import * as net from 'node:net';
import type { AddressInfo } from 'node:net';
import type { LaunchOptions } from 'playwright-core';
import { findChrome } from '@openmake/local-bridge-core';

const PUBLIC_IP = '93.184.216.34';
const lookup = jest.fn();
jest.mock('node:dns/promises', () => ({ __esModule: true, default: { lookup: (...args: unknown[]) => lookup(...args) } }));
/** 정해 두면 Chrome 대신 이것을 띄운다 */
let mockLaunch: ((options: LaunchOptions) => Promise<unknown>) | undefined;
// 제품은 playwright 가 받아 둔 브라우저를 쓴다 — 시험은 이 장비의 Chrome 으로 바꿔 띄운다
jest.mock('playwright-core', () => ({
    chromium: {
        launch: (options: LaunchOptions) => mockLaunch?.(options) ?? jest.requireActual('playwright-core').chromium.launch({
            ...options, executablePath: jest.requireActual('@openmake/local-bridge-core').findChrome(),
        }),
    },
}));

import { renderPageHtml } from '../web-scraper-playwright';

const itIfChrome = findChrome() && process.env.CI !== 'true' ? it : it.skip;
const allowedBefore = process.env.SSRF_ALLOWED_HOSTS;
const RENDER_TIMEOUT_MS = 15_000;

interface RouteStub { request(): { url(): string }; abort(): Promise<void>; continue(): Promise<void> }

/** 주어진 프록시에 GET 을 보낸다 — 이름은 풀지 않고 절대 주소 그대로 넘긴다 */
function getThroughProxy(proxyServer: string, url: string): Promise<{ status?: number; location?: string; body: string }> {
    const { hostname, port } = new URL(proxyServer);
    return new Promise((resolve, reject) => {
        http.get({ hostname, port, path: url, headers: { host: new URL(url).host }, agent: false }, (res) => {
            let body = '';
            res.setEncoding('utf8').on('data', (chunk) => { body += chunk; });
            res.on('end', () => resolve({ status: res.statusCode, location: res.headers.location, body }));
        }).on('error', reject);
    });
}

/**
 * Chrome 자리에 넣는 대역 — 실행 설정의 프록시로만 요청하고, Chrome 처럼 문서와 `src` 는 요청 가드를 거치되
 * 리다이렉트 목적지는 거치지 않는다. 프록시로 보낸 요청과 받은 상태를 `sent` 에 적는다.
 */
function launchRequestOnlyBrowser(sent: Array<{ url: string; status?: number }>) {
    return async (options: LaunchOptions): Promise<unknown> => {
        const send = async (url: string) => {
            const response = await getThroughProxy(options.proxy?.server ?? '', url);
            sent.push({ url, status: response.status });
            return response;
        };
        let guard = async (_route: RouteStub): Promise<void> => undefined;
        const allowed = async (url: string): Promise<boolean> => {
            let passed = false;
            await guard({ request: () => ({ url: () => url }), abort: async () => undefined, continue: async () => { passed = true; } });
            return passed;
        };
        let current = '';
        let html = '';
        const page = {
            routeWebSocket: async () => undefined,
            route: async (_pattern: string, handler: typeof guard) => { guard = handler; },
            goto: async (url: string) => {
                current = url;
                if (!(await allowed(url))) throw new Error('blocked by route guard');
                let response = await send(url);
                if (response.location) {
                    current = response.location;
                    response = await send(current);
                }
                html = response.body;
                for (const [, src] of html.matchAll(/src="([^"]+)"/g)) if (await allowed(src)) await send(src);
            },
            url: () => current,
            content: async () => html,
        };
        return { newContext: async () => ({ newPage: async () => page }), close: async () => undefined };
    };
}

describe('스크래퍼 브라우저의 내부망 접근 차단', () => {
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
        mockLaunch = undefined;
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

    itIfChrome('실제 Chrome — 허용한 페이지는 프록시를 지나 그대로 렌더링한다', async () => {
        const html = await renderPageHtml(`http://site.example:${sitePort}/plain`, RENDER_TIMEOUT_MS);
        expect(html).toContain('render-ok');
    }, 30_000);

    itIfChrome('실제 Chrome — 내부 주소로 가는 리다이렉트가 내부 서버에 닿지 않는다', async () => {
        // 리다이렉트 목적지는 요청 가드를 거치지 않는다 — 프록시의 첫 조회부터 내부 주소가 되게 한다
        lookups.set('localhost', 1);
        await renderPageHtml(`http://site.example:${sitePort}/redirect`, RENDER_TIMEOUT_MS).catch(() => undefined);
        expect(internalHits).toEqual([]);
    }, 30_000);

    itIfChrome('실제 Chrome — iframe·이미지·fetch 가 가드를 통과한 뒤 이름이 내부로 바뀌어도 내부 서버에 닿지 않는다', async () => {
        const html = await renderPageHtml(`http://site.example:${sitePort}/iframe`, RENDER_TIMEOUT_MS);
        expect(html).toContain('outer');
        expect(internalHits).toEqual([]);
    }, 30_000);

    itIfChrome('실제 Chrome — WebRTC 가 프록시를 비켜 내부로 UDP 를 보내거나 TCP 로 잇지 않는다', async () => {
        const html = await renderPageHtml(`http://site.example:${sitePort}/webrtc`, RENDER_TIMEOUT_MS);
        expect(html).toContain('rtc-done');
        expect({ udpPackets, tcpConnections }).toEqual({ udpPackets: 0, tcpConnections: 0 });
    }, 30_000);

    // 아래 둘은 CI 에서도 돈다 — dev 병합 검사는 바뀐 시험 파일마다 통과한 단언을 하나 이상 요구한다
    it('요청 가드를 통과한 뒤 내부로 바뀐 이름을 프록시가 막고, 허용한 페이지는 그대로 준다', async () => {
        const sent: Array<{ url: string; status?: number }> = [];
        mockLaunch = launchRequestOnlyBrowser(sent);
        const html = await renderPageHtml(`http://site.example:${sitePort}/iframe`, RENDER_TIMEOUT_MS);
        expect(html).toContain('outer');
        // `localhost` 는 가드를 지나 프록시까지 갔다가 막히고, 주소를 그대로 쓴 `127.0.0.1` 은 가드에서 끊긴다
        expect(sent).toEqual([
            { url: `http://site.example:${sitePort}/iframe`, status: 200 },
            { url: `http://localhost:${internalPort}/iframe`, status: 403 },
        ]);
        expect(internalHits).toEqual([]);
    });

    it('가드를 거치지 않는 리다이렉트 목적지도 프록시가 막는다', async () => {
        const sent: Array<{ url: string; status?: number }> = [];
        mockLaunch = launchRequestOnlyBrowser(sent);
        lookups.set('localhost', 1);
        await expect(renderPageHtml(`http://site.example:${sitePort}/redirect`, RENDER_TIMEOUT_MS)).rejects.toThrow();
        expect(sent).toEqual([
            { url: `http://site.example:${sitePort}/redirect`, status: 302 },
            { url: `http://localhost:${internalPort}/redirected`, status: 403 },
        ]);
        expect(internalHits).toEqual([]);
    });
});
