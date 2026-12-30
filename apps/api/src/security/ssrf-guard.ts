import dns from 'node:dns/promises';
import { isIP } from 'node:net';
// Agent 와 fetch 를 **같은 undici 패키지**에서 가져온다 — Node 내장 fetch(내부 undici)에 npm undici 의 Agent 를
// dispatcher 로 넘기면 메이저가 다를 때 UND_ERR_INVALID_ARG 로 모든 연결이 실패한다(undici 8 업그레이드, 2026-09-23).
import { Agent, fetch as undiciFetch } from 'undici';
import { createLogger } from '../utils/logger';
import { SSRF_BLOCKED_PREFIX, SSRF_LIMITS } from '../config/security';

const logger = createLogger('SSRFGuard');

/** 로그용 URL — 쿼리스트링·fragment 제거(서명 토큰·API 키가 provider URL 쿼리에 실리는 경우 노출 방지). */
function redactUrlForLog(u: string): string {
    try { const p = new URL(u); return `${p.origin}${p.pathname}${p.search ? '?[redacted]' : ''}`; } catch { return u.split('?')[0]; }
}

const BLOCKED_IPV4_CIDRS = [
    '10.0.0.0/8',
    '172.16.0.0/12',
    '192.168.0.0/16',
    '127.0.0.0/8',
    '169.254.0.0/16',
    '0.0.0.0/8',
    '100.64.0.0/10',   // CGNAT (RFC6598) — 캐리어 NAT·사설 오버레이 네트워크 대역
    '192.0.0.0/24',    // IETF protocol assignments (RFC6890)
    '198.18.0.0/15',   // 벤치마킹 (RFC2544)
    '224.0.0.0/3'      // 멀티캐스트(224/4) + 예약(240/4)
];

const REDIRECT_STATUS_CODES = new Set([301, 302, 303, 307, 308]);

/** 이름 → 주소. 여러 주소를 돌려주면 전부 검사한다(하나라도 차단 대역이면 거절 — 허용목록 예외는 resolveAllowedAddress). */
/** 연결을 고정하기로 한 주소를 호출자가 한 번 더 본다 — 받아들이지 않으면 throw 하고, 그 요청은 나가지 않는다. */
export type PinnedAddressCheck = (address: string) => void;

export type DnsResolver = (hostname: string) => Promise<{ address: string } | readonly { address: string }[]>;

/** 기본 조회 — 첫 주소만 보면 공개 주소와 내부 주소를 함께 내는 이름이 통과하므로 모든 주소를 받는다. */
const lookupAllAddresses: DnsResolver = (hostname) => dns.lookup(hostname, { all: true });

function ipToNumber(ip: string): number {
    const octets = ip.split('.').map(part => Number(part));
    if (octets.length !== 4 || octets.some(octet => !Number.isInteger(octet) || octet < 0 || octet > 255)) {
        throw new Error(`Invalid IPv4 address: ${ip}`);
    }

    return ((((octets[0] << 24) >>> 0) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>> 0);
}

function parseCIDR(cidr: string): { base: number; prefixLength: number } {
    const [network, prefixPart] = cidr.split('/');
    const prefixLength = Number(prefixPart);

    if (!network || !Number.isInteger(prefixLength) || prefixLength < 0 || prefixLength > 32) {
        throw new Error(`Invalid CIDR block: ${cidr}`);
    }

    return {
        base: ipToNumber(network),
        prefixLength
    };
}

function isInIPv4CIDR(ipNum: number, cidr: string): boolean {
    const { base, prefixLength } = parseCIDR(cidr);
    const mask = prefixLength === 0 ? 0 : ((0xffffffff << (32 - prefixLength)) >>> 0);
    return (ipNum & mask) === (base & mask);
}

/**
 * IPv6 주소를 16바이트 배열로 전개한다 (:: 압축·IPv4 점표기 tail 지원).
 * 유효하지 않으면 null. 호출 전 isIP()===6 으로 검증된 주소를 가정하되 방어적으로 파싱.
 */
function ipv6ToBytes(address: string): number[] | null {
    const addr = address.toLowerCase().split('%')[0];
    const halves = addr.split('::');
    if (halves.length > 2) {
        return null;
    }

    const parseGroups = (segment: string): number[] | null => {
        if (!segment) {
            return [];
        }
        const bytes: number[] = [];
        const groups = segment.split(':');
        for (let i = 0; i < groups.length; i += 1) {
            const group = groups[i];
            if (group.includes('.')) {
                // 마지막 그룹만 IPv4 점표기 허용 (예: ::ffff:127.0.0.1)
                if (i !== groups.length - 1 || isIP(group) !== 4) {
                    return null;
                }
                for (const octet of group.split('.')) {
                    bytes.push(Number(octet));
                }
            } else {
                if (!/^[0-9a-f]{1,4}$/.test(group)) {
                    return null;
                }
                const value = Number.parseInt(group, 16);
                bytes.push((value >> 8) & 0xff, value & 0xff);
            }
        }
        return bytes;
    };

    if (halves.length === 2) {
        const head = parseGroups(halves[0]);
        const tail = parseGroups(halves[1]);
        if (head === null || tail === null) {
            return null;
        }
        const missing = 16 - head.length - tail.length;
        if (missing < 0) {
            return null;
        }
        return [...head, ...new Array(missing).fill(0), ...tail];
    }

    const all = parseGroups(addr);
    return all && all.length === 16 ? all : null;
}

/**
 * IPv4-mapped(::ffff:0:0/96) 또는 IPv4-compatible(::/96) IPv6 에서 내장 IPv4 를 추출.
 * 점표기(::ffff:127.0.0.1)와 URL 파서가 정규화하는 hex 압축형(::ffff:7f00:1) 을 모두 처리한다.
 */
function extractIPv4FromMappedIPv6(address: string): string | null {
    if (isIP(address) !== 6) {
        return null;
    }
    const bytes = ipv6ToBytes(address);
    if (!bytes) {
        return null;
    }

    const first10Zero = bytes.slice(0, 10).every(b => b === 0);
    if (!first10Zero) {
        return null;
    }
    const isMapped = bytes[10] === 0xff && bytes[11] === 0xff;
    const isCompat = bytes[10] === 0 && bytes[11] === 0;
    if (!isMapped && !isCompat) {
        return null;
    }

    return `${bytes[12]}.${bytes[13]}.${bytes[14]}.${bytes[15]}`;
}

function isBlockedIPv4(address: string): boolean {
    const ipNumber = ipToNumber(address);
    return BLOCKED_IPV4_CIDRS.some(cidr => isInIPv4CIDR(ipNumber, cidr));
}

export function isBlockedIP(address: string): boolean {
    const mappedIPv4 = extractIPv4FromMappedIPv6(address);
    if (mappedIPv4) {
        return isBlockedIPv4(mappedIPv4);
    }

    const version = isIP(address);

    if (version === 4) {
        return isBlockedIPv4(address);
    }

    if (version === 6) {
        const bytes = ipv6ToBytes(address.toLowerCase());
        if (!bytes) {
            return true; // 파싱 불가 — fail-closed
        }

        // 미지정(::)·루프백(::1)
        if (bytes.slice(0, 15).every(b => b === 0) && (bytes[15] === 0 || bytes[15] === 1)) {
            return true;
        }

        // NAT64 well-known prefix(64:ff9b::/96) — 내장 IPv4 를 추출해 v4 대역으로 재검사
        if (bytes[0] === 0x00 && bytes[1] === 0x64 && bytes[2] === 0xff && bytes[3] === 0x9b
            && bytes.slice(4, 12).every(b => b === 0)) {
            return isBlockedIPv4(`${bytes[12]}.${bytes[13]}.${bytes[14]}.${bytes[15]}`);
        }

        // 6to4(2002::/16) — 내장 IPv4(2~5바이트)를 추출해 v4 대역으로 재검사
        if (bytes[0] === 0x20 && bytes[1] === 0x02) {
            return isBlockedIPv4(`${bytes[2]}.${bytes[3]}.${bytes[4]}.${bytes[5]}`);
        }

        const firstSegment = ((bytes[0] ?? 0) << 8) | (bytes[1] ?? 0);

        // Teredo(2001::/32) — 내장 IPv4 가 XOR 난독화돼 있어 디코딩 대신 전면 차단
        if (firstSegment === 0x2001 && bytes[2] === 0x00 && bytes[3] === 0x00) {
            return true;
        }
        // 문서화 대역(2001:db8::/32) — 실주소 아님
        if (firstSegment === 0x2001 && bytes[2] === 0x0d && bytes[3] === 0xb8) {
            return true;
        }
        // discard-only(100::/64)
        if (firstSegment === 0x0100 && bytes.slice(2, 8).every(b => b === 0)) {
            return true;
        }
        // ULA(fc00::/7)
        if (firstSegment >= 0xfc00 && firstSegment <= 0xfdff) {
            return true;
        }
        // link-local(fe80::/10) + deprecated site-local(fec0::/10)
        if (firstSegment >= 0xfe80 && firstSegment <= 0xfeff) {
            return true;
        }
        // multicast(ff00::/8)
        if (firstSegment >= 0xff00) {
            return true;
        }

        return false;
    }

    return true;
}

/**
 * 신뢰 호스트 허용목록 (SSRF_ALLOWED_HOSTS).
 *
 * 셀프호스팅 환경에서 사내 RAG 서버·LAN 의 vLLM 처럼 사설망 대역에 있는 "신뢰" 서비스를
 * 외부 프로바이더 base_url / MCP 서버 URL 로 등록할 수 있도록, 차단 대상 IP 라도 명시적으로
 * 허용목록에 있으면 통과시킨다.
 *
 * 형식: 콤마 구분. 각 항목은 ① hostname(정확 일치) ② IPv4 ③ IPv4 CIDR ④ ①·②에 `:port` 부착.
 *   예) SSRF_ALLOWED_HOSTS=rag.internal,192.168.0.45,10.1.0.0/16,127.0.0.1:9100
 *
 * `:port` 를 붙이면 그 포트로 향하는 요청만 허용한다 — loopback 의 특정 로컬 서비스
 * (예: 사용자가 띄운 streamable-http MCP)만 열고 나머지 내부 포트(DB·Redis·게이트웨이)는
 * 계속 막기 위한 최소 권한 형태. 포트를 생략하면 종전대로 모든 포트를 허용한다.
 *
 * ⚠️ 미설정(빈 값) 시 항상 false — 기존 차단 동작과 100% 동일(fail-closed). 즉 이 기능은
 *    opt-in 이며, 설정하지 않는 한 기본 보안 경계는 변하지 않는다.
 */
type AllowlistEntry =
    | { kind: 'hostname'; value: string; port?: string }
    | { kind: 'ipv4'; value: string; port?: string }
    | { kind: 'cidr'; value: string };

let allowlistCache: { raw: string; entries: AllowlistEntry[] } | null = null;

function parseAllowlist(): AllowlistEntry[] {
    const raw = process.env.SSRF_ALLOWED_HOSTS ?? '';
    if (allowlistCache && allowlistCache.raw === raw) {
        return allowlistCache.entries;
    }

    const entries: AllowlistEntry[] = [];
    for (const tokenRaw of raw.split(',')) {
        const token = tokenRaw.trim();
        if (!token) {
            continue;
        }
        if (token.includes('/')) {
            try {
                parseCIDR(token); // 유효성 검증 (실패 시 throw)
                entries.push({ kind: 'cidr', value: token });
            } catch {
                logger.warn('SSRF allowlist: invalid CIDR ignored', { token });
            }
        } else {
            // host:port 형태 지원 — IPv6 리터럴은 대상이 아니므로 콜론 1개만 인정
            const parts = token.split(':');
            const hasPort = parts.length === 2 && /^\d{1,5}$/.test(parts[1]);
            const host = hasPort ? parts[0] : token;
            const port = hasPort ? parts[1] : undefined;
            if (isIP(host) === 4) {
                entries.push({ kind: 'ipv4', value: host, port });
            } else {
                entries.push({ kind: 'hostname', value: host.toLowerCase(), port });
            }
        }
    }

    allowlistCache = { raw, entries };
    return entries;
}

/**
 * URL 의 hostname 또는 resolved 주소가 SSRF_ALLOWED_HOSTS 허용목록에 있으면 true.
 * 미설정 시 항상 false (fail-closed).
 */
/** URL 의 실제 포트 — 생략 시 스킴 기본값(http 80 / https 443). */
export function effectivePort(url: URL): string {
    if (url.port) return url.port;
    return url.protocol === 'https:' ? '443' : '80';
}

export function isAllowlistedHost(hostname: string, address: string, port?: string): boolean {
    const entries = parseAllowlist();
    if (entries.length === 0) {
        return false;
    }

    const host = hostname.toLowerCase();
    // 엔트리가 포트를 명시했으면 요청 포트까지 일치해야 한다 (미명시는 전 포트 허용).
    const portMatches = (entry: AllowlistEntry): boolean =>
        entry.kind === 'cidr' || !entry.port || entry.port === (port ?? '');
    const addressIsIPv4 = isIP(address) === 4;
    const hostnameIsIPv4 = isIP(hostname) === 4;

    for (const entry of entries) {
        if (!portMatches(entry)) {
            continue;
        }
        if (entry.kind === 'hostname') {
            if (host === entry.value) {
                return true;
            }
        } else if (entry.kind === 'ipv4') {
            if (address === entry.value || hostname === entry.value) {
                return true;
            }
        } else {
            try {
                if (addressIsIPv4 && isInIPv4CIDR(ipToNumber(address), entry.value)) {
                    return true;
                }
                if (hostnameIsIPv4 && isInIPv4CIDR(ipToNumber(hostname), entry.value)) {
                    return true;
                }
            } catch {
                // 파싱 실패는 매칭 실패로 취급 (fail-closed)
            }
        }
    }

    return false;
}

/**
 * 스킴과 해석된 **모든** 주소를 검사하고, 연결을 고정할 주소를 돌려준다. 하나라도 차단 대역이면(허용목록 예외 제외)
 * 던진다 — 공개 주소와 내부 주소를 함께 내는 이름은 믿지 않는다.
 *
 * 허용목록이 연 주소가 있고 나머지가 **모두** 차단 대역이면 거절하지 않고 연 주소로만 고정한다(H-6) — `localhost` 는
 * `127.0.0.1` 과 `::1` 을 함께 내는데 허용목록의 IPv4·CIDR 항목은 `::1` 에 걸리지 않는다. 열지 않은 주소로는 연결하지 않는다.
 */
async function resolveAllowedAddress(url: URL, rawUrl: string, resolver: DnsResolver): Promise<{ address: string; addresses: string[] }> {
    if (url.protocol !== 'http:' && url.protocol !== 'https:') {
        const message = `${SSRF_BLOCKED_PREFIX}: scheme not allowed: ${url.protocol}`;
        logger.warn(message, { rawUrl: redactUrlForLog(rawUrl) });
        throw new Error(message);
    }

    const resolved = await resolver(url.hostname);
    const addresses = (Array.isArray(resolved) ? resolved : [resolved]).map((entry: { address: string }) => entry.address);
    if (addresses.length === 0) {
        const message = `${SSRF_BLOCKED_PREFIX}: no address resolved`;
        logger.warn(message, { rawUrl: redactUrlForLog(rawUrl), hostname: url.hostname });
        throw new Error(message);
    }
    const listed = addresses.filter((address) => isAllowlistedHost(url.hostname, address, effectivePort(url)));
    const blocked = addresses.filter((address) => isBlockedIP(address) && !listed.includes(address));
    if (blocked.length > 0 && (listed.length === 0 || listed.length + blocked.length < addresses.length)) {
        const message = `${SSRF_BLOCKED_PREFIX}: resolved to blocked IP range: ${blocked[0]}`;
        logger.warn(message, { rawUrl: redactUrlForLog(rawUrl), hostname: url.hostname, address: blocked[0] });
        throw new Error(message);
    }
    const address = blocked.length > 0 ? listed[0] : addresses[0];
    if (isBlockedIP(address)) {
        logger.info('SSRF allowlist bypass: host explicitly allowed', { rawUrl: redactUrlForLog(rawUrl), hostname: url.hostname, address });
    }
    return { address, addresses };
}

export async function validateOutboundUrl(rawUrl: string, resolver: DnsResolver = lookupAllAddresses): Promise<URL> {
    return (await resolveOutboundUrl(rawUrl, resolver)).url;
}

/**
 * validateOutboundUrl 과 같은 검사를 하고 검사에 쓴 주소를 함께 돌려준다 — 호출자가 그 주소로 연결을
 * 고정할 수 있게 한다(예: 스크래퍼 브라우저의 대상 호스트 고정). `addresses` 는 이름이 풀린 주소 전부다 —
 * 요청마다 다시 푸는 연결(safeFetch)은 그중 다른 것을 고를 수 있어, 어디로 갈지 미리 볼 때는 이것을 본다.
 */
export async function resolveOutboundUrl(
    rawUrl: string,
    resolver: DnsResolver = lookupAllAddresses,
): Promise<{ url: URL; address: string; addresses: string[] }> {
    const url = new URL(rawUrl);
    return { url, ...(await resolveAllowedAddress(url, rawUrl, resolver)) };
}

/**
 * undici Agent with pinned connect.lookup — DNS Rebinding 방어.
 *
 * URL의 hostname은 유지되어 TLS SNI/인증서 검증이 정상 동작하며,
 * 실제 connect() 시점에만 고정 IP를 사용해 TOCTOU 공격을 차단한다.
 *
 * @internal
 */
function createPinnedAgent(pinnedAddress: string, ipFamily: 4 | 6): Agent {
    return new Agent({
        connect: {
            lookup: (_hostname, options, callback) => {
                // Node 24 undici는 happy-eyeballs 연결을 위해 all:true 로 lookup 을
                // 호출하고 LookupAddress 배열을 기대한다 — 단일 (address, family) 형태로만
                // 응답하면 "Invalid IP address: undefined" 로 모든 연결이 실패한다.
                if (options?.all) {
                    callback(null, [{ address: pinnedAddress, family: ipFamily }], ipFamily);
                } else {
                    callback(null, pinnedAddress, ipFamily);
                }
            },
        },
    });
}

/** 리다이렉트로 origin 이 바뀔 때 제거하는 자격증명·세션 헤더 (소문자 비교) */
const CREDENTIAL_HEADER_NAMES: ReadonlySet<string> = new Set([
    'authorization', 'proxy-authorization', 'cookie', 'x-api-key', 'api-key', 'x-goog-api-key', 'x-auth-token',
]);

export function stripCredentialHeaders(headers: HeadersInit): Record<string, string> {
    const out: Record<string, string> = {};
    const entries: Array<[string, string]> = headers instanceof Headers
        ? [...headers.entries()]
        : Array.isArray(headers) ? headers.map(([k, v]) => [k, v] as [string, string]) : Object.entries(headers);
    for (const [k, v] of entries) {
        if (!CREDENTIAL_HEADER_NAMES.has(k.toLowerCase())) out[k] = v;
    }
    return out;
}

/**
 * hop 마다 SSRF 검증(스킴·DNS·차단 IP·허용목록)과 IP 고정을 한 뒤 요청한다. 기본은 3xx 를 직접 따라간다.
 * `init.redirect` 가 'manual' 이면 3xx 를 그대로 돌려주고 'error' 면 거부한다 — 자체 리다이렉트 정책을 가진
 * 클라이언트(MCP SDK 의 same-origin 정책)가 우회되지 않게 하기 위함이다.
 * @param checkAddress 주면 hop 마다 고정할 주소를 넘겨 묻는다 — 위 검증을 통과한 주소에 호출자의 조건을 더할 때 쓴다
 */
export async function safeFetch(
    rawUrl: string,
    init?: RequestInit,
    resolver: DnsResolver = lookupAllAddresses,
    checkAddress?: PinnedAddressCheck,
): Promise<Response> {
    let currentUrl = rawUrl;

    for (let redirectCount = 0; redirectCount < SSRF_LIMITS.MAX_REDIRECTS; redirectCount += 1) {
        const url = new URL(currentUrl);
        const { address } = await resolveAllowedAddress(url, currentUrl, resolver);
        checkAddress?.(address);

        // DNS Rebinding 방어: undici Agent의 connect.lookup으로 resolved IP를 고정.
        // URL hostname이 보존되므로 HTTPS SNI/인증서 검증이 정상 동작.
        const ipFamily: 4 | 6 = isIP(address) === 6 ? 6 : 4;
        const dispatcher = createPinnedAgent(address, ipFamily);

        // undici 의 fetch 는 DOM 타입과 선언이 달라 호출 경계에서만 맞춘다 — 런타임 객체는 표준 Fetch API 와 같다
        const response = await undiciFetch(currentUrl, {
            ...(init as Parameters<typeof undiciFetch>[1]),
            redirect: 'manual',
            dispatcher,
        }) as unknown as Response;

        const location = response.headers.get('location');
        // 호출자가 redirect:'manual' 이면 3xx 를 그대로 돌려준다 — MCP SDK 처럼 자체 리다이렉트 정책(same-origin)을
        // 가진 클라이언트가 판단하고, 다시 요청하면 그 hop 도 여기서 재검증된다
        if (REDIRECT_STATUS_CODES.has(response.status) && location && init?.redirect !== 'manual') {
            // 리다이렉트 응답 본문은 쓰지 않는다 — 연결을 바로 놓는다
            await response.body?.cancel().catch(() => undefined);
            if (init?.redirect === 'error') {
                const message = `${SSRF_BLOCKED_PREFIX}: redirect not allowed (redirect: error)`;
                logger.warn(message, { rawUrl: redactUrlForLog(currentUrl), location: redactUrlForLog(location) });
                throw new Error(message);
            }
            const nextUrl = new URL(location, currentUrl);
            // https → http 다운그레이드 리다이렉트는 거부 (자격증명·본문 평문 노출)
            if (url.protocol === 'https:' && nextUrl.protocol === 'http:') {
                const message = `${SSRF_BLOCKED_PREFIX}: redirect downgrades https to http`;
                logger.warn(message, { rawUrl: redactUrlForLog(currentUrl), location: redactUrlForLog(location) });
                throw new Error(message);
            }
            // cross-origin 리다이렉트엔 자격증명 헤더를 넘기지 않는다 (동일 origin 302 → 외부 origin 으로 키 전달 차단)
            if (nextUrl.origin !== url.origin && init?.headers) {
                init = { ...init, headers: stripCredentialHeaders(init.headers) };
            }
            currentUrl = nextUrl.toString();
            continue;
        }

        return response;
    }

    const message = `${SSRF_BLOCKED_PREFIX}: too many redirects`;
    logger.warn(message, { rawUrl: redactUrlForLog(rawUrl), maxRedirects: SSRF_LIMITS.MAX_REDIRECTS });
    throw new Error(message);
}

/**
 * SSRF-safe 한 `fetch` 구현체를 만든다 — OpenAI SDK / MCP SSE·streamable-http transport 처럼
 * 자체적으로 DNS 를 재조회해 `safeFetch` 를 우회하는 클라이언트에 주입한다.
 *
 * 왜 필요한가: base_url / MCP URL 은 등록 시점(`validateOutboundUrl`)에만 1회 검증되므로,
 * 공격자가 등록 후 DNS 를 사설/메타데이터 IP 로 rebinding 하면 런타임 호출이 내부망에 도달한다
 * (TOCTOU). 이 fetch 는 매 요청마다 재검증 + resolved IP 고정으로 그 갭을 닫는다.
 *
 * 반환 시그니처는 MCP SDK 의 `FetchLike` 및 OpenAI SDK 의 `Fetch` 와 호환된다.
 * MCP SDK 는 이 fetch 를 redirect:'manual' 로 불러 same-origin 리다이렉트만 따라간다 — `safeFetch` 가 그 값을 존중한다.
 */
export function createPinnedFetch(
    resolver: DnsResolver = lookupAllAddresses,
    checkAddress?: PinnedAddressCheck,
): (input: string | URL | Request, init?: RequestInit) => Promise<Response> {
    return async (input, init) => {
        if (typeof input === 'string' || input instanceof URL) {
            return safeFetch(input.toString(), init, resolver, checkAddress);
        }
        // Request 객체로 호출되는 드문 경로 — url/method/headers/body 를 init 로 승격해 위임.
        const req = input;
        const merged: RequestInit = {
            method: req.method,
            headers: req.headers,
            ...(req.body ? { body: req.body, duplex: 'half' } as RequestInit : {}),
            ...init,
        };
        return safeFetch(req.url, merged, resolver, checkAddress);
    };
}
