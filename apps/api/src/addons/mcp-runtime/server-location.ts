/**
 * 원격(HTTP/SSE) MCP 서버가 이 장비 밖에서 도는지 — 경로 인자를 그대로 넘길지 정하는 데 쓴다(external-client).
 *
 * 판단은 설정의 글자가 아니라 연결에 쓰는 주소로 한다. 허용목록(SSRF_ALLOWED_HOSTS)으로 연 이 장비의 주소에서 도는
 * 서버는 이 장비의 파일을 보므로 "밖"이 아니다. 주소를 알 수 없으면 "밖"이라고 하지 않는다.
 *
 * @module mcp/server-location
 */
import { BlockList, isIP } from 'net';
import { networkInterfaces } from 'os';

const family = (address: string): 'ipv4' | 'ipv6' => (isIP(address) === 6 ? 'ipv6' : 'ipv4');

/** 이 장비를 가리키는 주소 — loopback·미지정 주소와 지금 붙어 있는 네트워크 장치의 주소. 장치는 바뀔 수 있어 매번 읽는다. */
function ownAddresses(): BlockList {
    const own = new BlockList();
    own.addSubnet('127.0.0.0', 8, 'ipv4');
    own.addSubnet('0.0.0.0', 8, 'ipv4');
    own.addAddress('::1', 'ipv6');
    own.addAddress('::', 'ipv6');
    for (const list of Object.values(networkInterfaces())) {
        for (const { address } of list ?? []) {
            const plain = address.split('%')[0];
            if (isIP(plain)) own.addAddress(plain, family(plain));
        }
    }
    return own;
}

const isAnotherHost = (address: string, own: BlockList): boolean => isIP(address) !== 0 && !own.check(address, family(address));

/**
 * 다른 장비로 보고 연결한 서버의 요청마다, 실제로 연결할 주소가 여전히 다른 장비인지 본다. 아니면 throw — 그 요청은 나가지 않는다.
 */
export function assertAnotherHost(address: string): void {
    if (!isAnotherHost(address, ownAddresses())) {
        throw new Error('서버 주소가 연결할 때와 달라져 요청을 보내지 않았습니다 — 서버를 다시 연결하세요.');
    }
}

/**
 * 이 URL 의 서버가 다른 장비에서 도는가. 풀지 못하면 false.
 * 이름이 풀린 주소가 **모두** 다른 장비일 때만 참이다. 참인 연결은 요청마다 assertAnotherHost 도 지난다.
 * @param resolveUrl 연결과 같은 규칙으로 주소를 푸는 함수(Base ssrf-guard 의 resolveOutboundUrl)
 */
export async function runsOnAnotherHost(rawUrl: string, resolveUrl: (rawUrl: string) => Promise<{ addresses: readonly string[] }>): Promise<boolean> {
    try {
        const { addresses } = await resolveUrl(rawUrl);
        const own = ownAddresses();
        return addresses.length > 0 && addresses.every((address) => isAnotherHost(address, own));
    } catch {
        return false;
    }
}
