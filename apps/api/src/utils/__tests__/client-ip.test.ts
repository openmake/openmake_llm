import { addressBlock, clientIpFrom } from '../client-ip';

describe('clientIpFrom', () => {
    const CF = { 'cf-connecting-ip': '203.0.113.7' };

    it('이 컴퓨터에서 온 것이면 앞단이 적은 접속 주소를 쓴다', () => {
        for (const peer of ['::1', '127.0.0.1', '::ffff:127.0.0.1']) expect(clientIpFrom(peer, CF)).toBe('203.0.113.7');
        expect(clientIpFrom('::1', { 'true-client-ip': ' 2001:db8::7 ' })).toBe('2001:db8::7');
    });

    it('다른 데서 온 것이면 머리말을 보지 않는다', () => {
        for (const peer of ['198.51.100.1', '10.0.0.3', '2001:db8::1', 'unknown']) expect(clientIpFrom(peer, CF)).toBe(peer);
    });

    it('주소의 꼴이 아니거나 없으면 온 데를 쓴다', () => {
        for (const bad of ['', 'x', '203.0.113.7, 198.51.100.1', '1'.repeat(46)]) expect(clientIpFrom('::1', { 'cf-connecting-ip': bad })).toBe('::1');
        expect(clientIpFrom('::1', {})).toBe('::1');
    });
});

describe('addressBlock', () => {
    it.each([
        ['2001:db8:1:2::1', '2001:db8:1:2::/64'],
        ['2001:DB8:0001:2:ffff:ffff:ffff:ffff', '2001:db8:1:2::/64'],
        ['2001:db8::1', '2001:db8:0:0::/64'],
        ['2001:db8:0:0:1:2:3:4', '2001:db8:0:0::/64'],
        ['2001:db8:1:3::1', '2001:db8:1:3::/64'],
        ['fe80::1%en0', 'fe80:0:0:0::/64'],
        ['::1', '0:0:0:0::/64'],
    ])('IPv6 는 /64 로 묶는다: %s', (ip, block) => expect(addressBlock(ip)).toBe(block));

    it('/48 로도 묶는다. IPv4 는 그대로 하나씩이다', () => {
        for (const ip of ['2001:db8:1:2::1', '2001:DB8:0001:ffff::']) expect(addressBlock(ip, 48)).toBe('2001:db8:1::/48');
        expect(addressBlock('2001:db8:2:2::1', 48)).toBe('2001:db8:2::/48');
        for (const ip of ['203.0.113.7', '::ffff:203.0.113.7']) expect(addressBlock(ip, 48)).toBe('203.0.113.7');
    });

    it('IPv4 는 IPv6 로 적었어도 하나씩이다', () => {
        for (const ip of ['203.0.113.7', '::ffff:203.0.113.7', '::FFFF:cb00:7107', '0:0:0:0:0:ffff:203.0.113.7']) expect(addressBlock(ip)).toBe('203.0.113.7');
        expect(addressBlock('::ffff:203.0.113.8')).toBe('203.0.113.8');
    });

    it('주소가 아닌 글은 그대로 둔다', () => {
        for (const x of ['unknown', '', 'a:b', '2001:db8::1, x']) expect(addressBlock(x)).toBe(x);
    });
});
