/**
 * 주소를 고정하는 전달 프록시 — 자체 네트워크 스택을 가진 프로그램(헤드리스 브라우저)의 모든 연결을 SSRF 가드에 태운다.
 *
 * 브라우저가 스스로 이름을 풀면 가드의 조회와 브라우저의 조회 사이에 답을 바꿔(DNS rebinding) 내부 주소로 갈 수 있다.
 * 이 프록시는 목적지마다 이름을 **한 번만** 풀어 모든 주소를 검사하고, 검사한 그 주소로 연결한다. TLS 는 CONNECT
 * 터널로 그대로 지나가므로 SNI·인증서 검증은 브라우저가 원래 호스트 이름으로 한다.
 *
 * 127.0.0.1 의 임시 포트에만 열고, 쓰는 쪽이 `close()` 로 닫는다(열린 연결도 함께 끊는다).
 *
 * @module security/pinned-forward-proxy
 */

import http from 'node:http';
import net from 'node:net';
import type { Duplex } from 'node:stream';
import { SSRF_LIMITS } from '../config/security';
import { createLogger } from '../utils/logger';
import { effectivePort, resolveOutboundUrl, type DnsResolver } from './ssrf-guard';

const logger = createLogger('PinnedForwardProxy');

const LOOPBACK_ADDRESS = '127.0.0.1';
/** CONNECT 대상은 `호스트:포트` 뿐이다 — 경로·계정이 섞인 값은 받지 않는다 */
const CONNECT_AUTHORITY = /^[^\s/@?#\\]+:\d{1,5}$/;
/** 프록시 구간에만 뜻이 있는 헤더 — 목적지·브라우저로 넘기지 않는다 */
const HOP_BY_HOP_HEADERS = ['connection', 'proxy-connection', 'keep-alive', 'proxy-authorization', 'proxy-authenticate', 'upgrade'];

export interface PinnedForwardProxy {
    /** 브라우저에 줄 프록시 주소 (`http://127.0.0.1:<포트>`) */
    url: string;
    close(): Promise<void>;
}

function withoutHopByHop(headers: http.IncomingHttpHeaders): http.OutgoingHttpHeaders {
    const out: http.OutgoingHttpHeaders = { ...headers };
    for (const name of HOP_BY_HOP_HEADERS) delete out[name];
    return out;
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** 평문 HTTP 요청(절대 주소 형식)을 검사한 주소로 전달한다. */
async function forwardRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    resolver: DnsResolver | undefined,
    track: (socket: Duplex) => void,
): Promise<void> {
    const rawUrl = req.url ?? '';
    // https 는 CONNECT 로만 온다 — 평문으로 넘겨 달라는 https 요청은 받지 않는다
    if (!rawUrl.toLowerCase().startsWith('http://')) {
        res.writeHead(400).end();
        return;
    }
    const { url, address } = await resolveOutboundUrl(rawUrl, resolver);
    if (res.destroyed) return;

    const upstream = http.request({
        host: address,
        port: effectivePort(url),
        method: req.method,
        path: `${url.pathname}${url.search}`,
        headers: { ...withoutHopByHop(req.headers), host: url.host },
        setHost: false,
        agent: false,
        timeout: SSRF_LIMITS.REQUEST_TIMEOUT_MS,
    });
    upstream.on('socket', track);
    upstream.on('timeout', () => upstream.destroy(new Error('upstream timeout')));
    upstream.on('response', (response) => {
        res.writeHead(response.statusCode ?? 502, withoutHopByHop(response.headers));
        response.on('error', () => res.destroy());
        response.pipe(res);
    });
    upstream.on('error', () => {
        if (res.headersSent) res.destroy();
        else res.writeHead(502).end();
    });
    res.on('close', () => upstream.destroy());
    req.pipe(upstream);
}

/** CONNECT 터널을 검사한 주소로 잇는다. */
async function openTunnel(
    authority: string,
    client: Duplex,
    head: Buffer,
    resolver: DnsResolver | undefined,
    track: (socket: Duplex) => void,
): Promise<void> {
    if (!CONNECT_AUTHORITY.test(authority)) {
        client.end('HTTP/1.1 400 Bad Request\r\n\r\n');
        return;
    }
    const { url, address } = await resolveOutboundUrl(`https://${authority}/`, resolver);
    if (client.destroyed) return;

    const upstream = net.connect({ host: address, port: Number(effectivePort(url)) });
    track(upstream);
    upstream.setTimeout(SSRF_LIMITS.REQUEST_TIMEOUT_MS, () => upstream.destroy());
    let connected = false;
    upstream.on('connect', () => {
        connected = true;
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length > 0) upstream.write(head);
        upstream.pipe(client);
        client.pipe(upstream);
    });
    upstream.on('error', () => {
        if (connected) client.destroy();
        else client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
    });
    upstream.on('close', () => client.end());
    client.on('close', () => upstream.destroy());
}

/** 프록시를 띄운다. 목적지 이름은 `resolver`(기본: 시스템 조회)로 연결마다 한 번만 푼다. */
export async function startPinnedForwardProxy(resolver?: DnsResolver): Promise<PinnedForwardProxy> {
    const sockets = new Set<Duplex>();
    const track = (socket: Duplex): void => {
        sockets.add(socket);
        socket.once('close', () => sockets.delete(socket));
    };

    const server = http.createServer((req, res) => {
        forwardRequest(req, res, resolver, track).catch((error: unknown) => {
            logger.warn(`요청 차단: ${errorMessage(error)}`);
            if (!res.headersSent) res.writeHead(403);
            res.end();
        });
    });
    server.on('connection', track);
    server.on('connect', (req: http.IncomingMessage, client: Duplex, head: Buffer) => {
        // 끊긴 브라우저 소켓의 오류가 프로세스 예외로 번지지 않게 먼저 받아 둔다
        client.on('error', () => client.destroy());
        openTunnel(req.url ?? '', client, head, resolver, track).catch((error: unknown) => {
            logger.warn(`연결 차단: ${errorMessage(error)}`);
            client.end('HTTP/1.1 403 Forbidden\r\n\r\n');
        });
    });

    await new Promise<void>((resolve, reject) => {
        server.once('error', reject);
        server.listen(0, LOOPBACK_ADDRESS, () => {
            server.off('error', reject);
            resolve();
        });
    });
    const { port } = server.address() as net.AddressInfo;

    return {
        url: `http://${LOOPBACK_ADDRESS}:${port}`,
        close: () => new Promise<void>((resolve) => {
            server.close(() => resolve());
            for (const socket of sockets) socket.destroy();
        }),
    };
}
