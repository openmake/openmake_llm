/**
 * 접속한 쪽의 주소 — REST 레이트리밋과 원격 화면 중계가 같은 규칙으로 정한다.
 *
 * @module utils/client-ip
 */
import type { IncomingHttpHeaders } from 'http';
import { isIPv6 } from 'net';

/** 키로 쓸 수 있는 IP 형태인지 — 헤더 원문을 그대로 키에 넣지 않기 위한 최소 검증. */
function isPlausibleIP(v: string): boolean {
    return v.length > 0 && v.length <= 45 && /^[0-9a-fA-F:.]+$/.test(v);
}

function isLoopbackPeer(ip: string): boolean {
    return ip === '::1' || ip === '127.0.0.1' || ip.startsWith('::ffff:127.');
}

/**
 * ⚠️ 운영 실측(2026-08-26): Cloudflare Tunnel → cloudflared → Caddy → Express 경로에서
 * `req.ip` 가 항상 루프백(`::1`)이라 **외부 사용자 전원이 IP 버킷 하나를 공유**했다
 * (X-Forwarded-For 를 넣어도 무시됨 — Caddy 가 신뢰하지 않는 peer 의 XFF 를 덮어쓴다).
 * Cloudflare 가 붙이는 `CF-Connecting-IP` 는 그 경로에서 살아남으므로, **peer 가 루프백일
 * 때만** 이 헤더를 채택한다. 외부 클라이언트는 Cloudflare 가 값을 덮어쓰므로 위조할 수 없고,
 * LAN 직결(:33000)만 위조 여지가 있는데 그 경로는 내부 전용이다.
 *
 * @param peer 믿는 앞단을 거슬러 읽은 주소(Express 의 `req.ip` 와 같은 뜻)
 */
export function clientIpFrom(peer: string, headers: IncomingHttpHeaders): string {
    if (isLoopbackPeer(peer)) {
        const raw = headers['cf-connecting-ip'] ?? headers['true-client-ip'];
        const cf = (Array.isArray(raw) ? raw[0] : raw)?.trim();
        if (cf && isPlausibleIP(cf)) return cf;
    }
    return peer;
}

/**
 * 수를 셀 때의 칸. IPv6 는 한 집이 `/64` 를 통째로 받으므로 그것을 하나로 본다.
 * IPv4 와, IPv6 로 적은 IPv4(`::ffff:a.b.c.d`)는 주소 하나가 한 칸이다.
 * @param prefix 48 이면 더 크게 묶는다. 한 곳이 `/48` 을 받으면 `/64` 가 65,536개다
 */
export function addressBlock(ip: string, prefix: 48 | 64 = 64): string {
    const address = ip.split('%', 1)[0];
    if (!isIPv6(address)) return ip;
    // URL 이 표기를 하나로 맞춘다(소문자, 앞의 0 없음, 점으로 적은 끝도 16진수로)
    const [left, right] = new URL(`http://[${address}]`).hostname.slice(1, -1).split('::')
        .map((part) => part.split(':').filter(Boolean));
    const groups = right ? [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right] : left;
    if (groups.slice(0, 6).join(':') === '0:0:0:0:0:ffff') {
        return groups.slice(6).flatMap((g) => [parseInt(g, 16) >> 8, parseInt(g, 16) & 255]).join('.');
    }
    return `${groups.slice(0, prefix / 16).join(':')}::/${prefix}`;
}
