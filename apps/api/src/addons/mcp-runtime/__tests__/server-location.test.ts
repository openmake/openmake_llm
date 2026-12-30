/** 원격 MCP 서버가 이 장비 밖에서 도는지 — 연결에 쓰는 주소로 정한다. */
const mockInterfaces = jest.fn(() => ({ en0: [{ address: '10.0.0.5' }, { address: 'fe80::1%en0' }] }));
jest.mock('os', () => ({ ...jest.requireActual('os'), networkInterfaces: () => mockInterfaces() }));

import { runsOnAnotherHost as judge } from '../server-location';
import { resolveOutboundUrl, type DnsResolver } from '../../../security/ssrf-guard';

/** 연결과 같은 규칙(ssrf-guard)으로 풀되 DNS 답만 정해 준다 */
const runsOnAnotherHost = (url: string, dns?: DnsResolver) => judge(url, (u) => resolveOutboundUrl(u, dns));
const at = (address: string) => async () => [{ address }];

describe('runsOnAnotherHost', () => {
    const before = process.env.SSRF_ALLOWED_HOSTS;
    afterEach(() => {
        if (before === undefined) delete process.env.SSRF_ALLOWED_HOSTS;
        else process.env.SSRF_ALLOWED_HOSTS = before;
    });

    it('공개 주소의 서버는 다른 장비다', async () => {
        expect(await runsOnAnotherHost('https://mcp.example.com/mcp', at('93.184.216.34'))).toBe(true);
    });

    it('허용목록으로 연 같은 망의 다른 장비도 다른 장비다', async () => {
        process.env.SSRF_ALLOWED_HOSTS = '10.0.0.0/24';
        expect(await runsOnAnotherHost('http://mcp.internal:9000/mcp', at('10.0.0.9'))).toBe(true);
    });

    it.each([
        ['loopback', '127.0.0.1'],
        ['loopback(다른 자리)', '127.8.8.8'],
        ['loopback(IPv6)', '::1'],
        ['IPv4 를 담은 IPv6', '::ffff:127.0.0.1'],
        ['미지정 주소', '0.0.0.0'],
        ['이 장비의 네트워크 주소', '10.0.0.5'],
        ['이 장비의 네트워크 주소(IPv6)', 'fe80::1'],
    ])('허용목록으로 열었어도 이 장비의 주소면 아니다 — %s', async (_label, address) => {
        process.env.SSRF_ALLOWED_HOSTS = 'mcp.internal';
        expect(await runsOnAnotherHost('http://mcp.internal:9000/mcp', at(address))).toBe(false);
    });

    it.each<[string, string[], boolean]>([
        ['모두 다른 장비', ['93.184.216.34', '10.0.0.9'], true],
        ['뒤에 이 장비의 loopback', ['93.184.216.34', '::1'], false],
        ['앞에 이 장비의 loopback', ['127.0.0.1', '93.184.216.34'], false],
        ['뒤에 이 장비의 네트워크 주소', ['10.0.0.9', '10.0.0.5'], false],
    ])('여러 주소로 풀리는 이름은 모두 다른 장비일 때만 다른 장비다 — %s', async (_label, addresses, expected) => {
        process.env.SSRF_ALLOWED_HOSTS = 'mcp.internal';
        const dns = async () => addresses.map((address) => ({ address }));
        expect(await runsOnAnotherHost('http://mcp.internal:9000/mcp', dns)).toBe(expected);
    });

    it('주소를 풀지 못하거나 잘못된 URL 이면 아니다', async () => {
        expect(await runsOnAnotherHost('https://mcp.example.com/mcp', async () => { throw new Error('ENOTFOUND'); })).toBe(false);
        expect(await runsOnAnotherHost('https://mcp.example.com/mcp', async () => [])).toBe(false);
        expect(await runsOnAnotherHost('not a url')).toBe(false);
    });
});
