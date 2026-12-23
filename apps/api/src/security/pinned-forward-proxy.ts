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
import type { Duplex, Readable } from 'node:stream';
import { PINNED_PROXY_LIMITS, SSRF_LIMITS } from '../config/security';
import { createLogger } from '../utils/logger';
import { effectivePort, resolveOutboundUrl, type DnsResolver } from './ssrf-guard';

const logger = createLogger('PinnedForwardProxy');

const LOOPBACK_ADDRESS = '127.0.0.1';
/** CONNECT 대상은 `호스트:포트` 뿐이다 — 경로·계정이 섞인 값은 받지 않는다 */
const CONNECT_AUTHORITY = /^[^\s/@?#\\]+:\d{1,5}$/;
/** 프록시 구간에만 뜻이 있는 헤더 — 목적지·브라우저로 넘기지 않는다 */
const HOP_BY_HOP_HEADERS = ['connection', 'proxy-connection', 'keep-alive', 'proxy-authorization', 'proxy-authenticate', 'te', 'trailer', 'upgrade'];
/** 이보다 작으면 최종 응답이 아니다 — 1xx 는 Node 가 따로 넘기고, 100 미만은 쓰면 던진다 */
const MIN_FINAL_STATUS = 200;

export type PinnedForwardProxyLimits = Readonly<Record<keyof typeof PINNED_PROXY_LIMITS, number>>;

/** 소켓이나 나가는 요청 */
interface Destroyable {
    destroy(): unknown;
    once(event: 'close', listener: () => void): unknown;
}

export interface PinnedForwardProxy {
    /** 브라우저에 줄 프록시 주소 (`http://127.0.0.1:<포트>`) */
    url: string;
    close(): Promise<void>;
}

/** 프록시 하나가 여는 연결과 주고받은 바이트 — 상한을 넘으면 열린 연결을 모두 끊고 더 받지 않는다 */
class Traffic {
    private readonly open = new Set<Destroyable>();
    private readonly upstreams = new Set<Destroyable>();
    private bytes = 0;
    private exhausted = false;

    constructor(private readonly limits: PinnedForwardProxyLimits) {}

    /** 프록시와 함께 닫을 연결 */
    track(connection: Destroyable): void {
        if (this.exhausted) { connection.destroy(); return; }
        this.open.add(connection);
        connection.once('close', () => this.open.delete(connection));
    }

    /** 목적지로 여는 연결의 자리가 있는지 — 한 브라우저 연결에 요청을 이어 보낼 수 있어 브라우저 연결 수로는 막히지 않는다 */
    hasRoom(): boolean { return this.upstreams.size < this.limits.MAX_CONNECTIONS; }

    trackUpstream(connection: Destroyable): void {
        this.upstreams.add(connection);
        connection.once('close', () => this.upstreams.delete(connection));
        this.track(connection);
    }

    /** 이 흐름을 지나는 바이트를 센다 */
    meter(stream: Readable): void {
        stream.on('data', (chunk: Buffer) => {
            this.bytes += chunk.length;
            if (this.exhausted || this.bytes <= this.limits.MAX_TOTAL_BYTES) return;
            this.exhausted = true;
            logger.warn(`주고받은 바이트가 상한(${this.limits.MAX_TOTAL_BYTES})을 넘어 연결을 모두 끊는다`);
            this.destroyAll();
        });
    }

    destroyAll(): void { for (const connection of [...this.open]) connection.destroy(); }
}

/**
 * 넘길 수 있는 헤더만 남긴다 — 프록시 구간의 헤더와 `Connection` 이 지목한 헤더, 쓸 수 없는 이름·값은 뺀다.
 * 그대로 쓰면 던지는 값이 있다(예: 길이가 있는 응답의 `Trailer`).
 */
export function forwardableHeaders(headers: http.IncomingHttpHeaders): http.OutgoingHttpHeaders {
    const named = (headers.connection ?? '').toLowerCase().split(',').map((name) => name.trim());
    const dropped = new Set([...HOP_BY_HOP_HEADERS, ...named]);
    const out: http.OutgoingHttpHeaders = {};
    for (const [name, value] of Object.entries(headers)) {
        if (value === undefined || dropped.has(name.toLowerCase())) continue;
        try {
            http.validateHeaderName(name);
            for (const item of Array.isArray(value) ? value : [value]) http.validateHeaderValue(name, item);
            out[name] = value;
        } catch {
            // 이 헤더만 싣지 않는다
        }
    }
    return out;
}

function errorMessage(error: unknown): string {
    return error instanceof Error ? error.message : String(error);
}

/** 이 요청만 오류로 끝낸다 — 이미 답을 보내기 시작했으면 연결을 끊는다. 어떤 상태에서 불러도 던지지 않는다 */
function failResponse(res: http.ServerResponse, status: number): void {
    try {
        if (res.headersSent) res.destroy();
        else res.writeHead(status).end();
    } catch {
        res.destroy();
    }
}

/** 평문 HTTP 요청(절대 주소 형식)을 검사한 주소로 전달한다. */
async function forwardRequest(
    req: http.IncomingMessage,
    res: http.ServerResponse,
    resolver: DnsResolver | undefined,
    traffic: Traffic,
): Promise<void> {
    const rawUrl = req.url ?? '';
    // https 는 CONNECT 로만 온다 — 평문으로 넘겨 달라는 https 요청은 받지 않는다
    if (!rawUrl.toLowerCase().startsWith('http://')) {
        failResponse(res, 400);
        return;
    }
    const { url, address } = await resolveOutboundUrl(rawUrl, resolver);
    if (res.destroyed) return;
    if (!traffic.hasRoom()) {
        failResponse(res, 503);
        return;
    }

    const upstream = http.request({
        host: address,
        port: effectivePort(url),
        method: req.method,
        path: `${url.pathname}${url.search}`,
        headers: { ...forwardableHeaders(req.headers), host: url.host },
        setHost: false,
        agent: false,
        timeout: SSRF_LIMITS.REQUEST_TIMEOUT_MS,
    });
    upstream.on('error', () => failResponse(res, 502));
    traffic.trackUpstream(upstream);
    upstream.on('timeout', () => upstream.destroy(new Error('upstream timeout')));
    upstream.on('response', (response) => {
        response.on('error', () => res.destroy());
        // 리스너 안에서 던지면 forwardRequest 의 catch 가 아니라 프로세스로 올라간다 — 이 요청만 끝낸다
        try {
            const status = response.statusCode ?? 0;
            if (status < MIN_FINAL_STATUS) throw new Error(`최종 응답이 아닌 상태 코드: ${status}`);
            res.writeHead(status, forwardableHeaders(response.headers));
            traffic.meter(response);
            response.pipe(res);
        } catch (error) {
            logger.warn(`응답을 전달하지 못했다: ${errorMessage(error)}`);
            upstream.destroy();
            failResponse(res, 502);
        }
    });
    // 응답도 오류도 없이 닫힐 수 있다(요청하지 않은 업그레이드 등) — 답하지 않은 요청을 남기지 않는다
    upstream.on('close', () => { if (!res.headersSent) failResponse(res, 502); });
    res.on('close', () => upstream.destroy());
    traffic.meter(req);
    req.pipe(upstream);
}

/** CONNECT 터널을 검사한 주소로 잇는다. */
async function openTunnel(
    authority: string,
    client: Duplex,
    head: Buffer,
    resolver: DnsResolver | undefined,
    traffic: Traffic,
): Promise<void> {
    if (!CONNECT_AUTHORITY.test(authority)) {
        client.end('HTTP/1.1 400 Bad Request\r\n\r\n');
        return;
    }
    const { url, address } = await resolveOutboundUrl(`https://${authority}/`, resolver);
    if (client.destroyed) return;
    if (!traffic.hasRoom()) {
        client.end('HTTP/1.1 503 Service Unavailable\r\n\r\n');
        return;
    }

    const upstream = net.connect({ host: address, port: Number(effectivePort(url)) });
    let connected = false;
    upstream.on('error', () => {
        if (connected) client.destroy();
        else client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
    });
    traffic.trackUpstream(upstream);
    upstream.setTimeout(SSRF_LIMITS.REQUEST_TIMEOUT_MS, () => upstream.destroy());
    upstream.on('connect', () => {
        connected = true;
        client.write('HTTP/1.1 200 Connection Established\r\n\r\n');
        if (head.length > 0) upstream.write(head);
        traffic.meter(upstream);
        traffic.meter(client);
        upstream.pipe(client);
        client.pipe(upstream);
    });
    upstream.on('close', () => client.end());
    client.on('close', () => upstream.destroy());
}

/**
 * 프록시를 띄운다. 목적지 이름은 `resolver`(기본: 시스템 조회)로 연결마다 한 번만 푼다.
 * 원격 서버나 브라우저가 무엇을 보내든 그 연결만 끝난다 — 예외와 `error` 이벤트가 프로세스로 올라가지 않는다.
 */
export async function startPinnedForwardProxy(
    resolver?: DnsResolver,
    limits: PinnedForwardProxyLimits = PINNED_PROXY_LIMITS,
): Promise<PinnedForwardProxy> {
    const traffic = new Traffic(limits);
    const server = http.createServer((req, res) => {
        req.on('error', () => res.destroy());
        res.on('error', () => res.destroy());
        forwardRequest(req, res, resolver, traffic).catch((error: unknown) => {
            logger.warn(`요청 차단: ${errorMessage(error)}`);
            failResponse(res, 403);
        });
    });
    server.maxConnections = limits.MAX_CONNECTIONS;
    server.on('connection', (socket) => traffic.track(socket));
    server.on('connect', (req: http.IncomingMessage, client: Duplex, head: Buffer) => {
        // 끊긴 브라우저 소켓의 오류가 프로세스 예외로 번지지 않게 먼저 받아 둔다
        client.on('error', () => client.destroy());
        openTunnel(req.url ?? '', client, head, resolver, traffic).catch((error: unknown) => {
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
    // 연 뒤의 오류(연결을 받다 파일 수 한도에 걸림 등)는 그 연결만 잃는다
    server.on('error', (error) => logger.warn(`프록시 서버 오류: ${errorMessage(error)}`));
    const { port } = server.address() as net.AddressInfo;

    return {
        url: `http://${LOOPBACK_ADDRESS}:${port}`,
        close: () => new Promise<void>((resolve) => {
            server.close(() => resolve());
            traffic.destroyAll();
        }),
    };
}
