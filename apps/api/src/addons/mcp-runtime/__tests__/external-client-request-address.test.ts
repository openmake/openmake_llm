/**
 * 원격 MCP 서버를 다른 장비로 정한 연결은 요청마다 실제로 연결할 주소를 다시 확인한다. SDK·주소 검증은 진짜를 쓰고, 이름 풀이(dns)와 네트워크 호출(undici fetch)만 흉내 낸다.
 */
const mockLookup = jest.fn();
jest.mock('dns/promises', () => ({ ...jest.requireActual('dns/promises'), lookup: (...a: unknown[]) => mockLookup(...a) }));
const mockSend = jest.fn();
jest.mock('undici', () => ({ ...jest.requireActual('undici'), fetch: (...a: unknown[]) => mockSend(...a) }));
jest.mock('os', () => ({ ...jest.requireActual('os'), networkInterfaces: () => ({ en0: [{ address: '192.0.2.10' }] }) }));

import { ExternalMCPClient } from '../external-client';
import type { MCPServerConfig } from '../../../tool-contract/types';

const HOST = 'mcp.example.com';
const ELSEWHERE = '93.184.216.34';
const before = process.env.SSRF_ALLOWED_HOSTS;
/** 서버에 닿은 도구 호출의 인자 */
let calls: unknown[];

const resolvesTo = (...addresses: string[]): void => { mockLookup.mockResolvedValue(addresses.map((address) => ({ address }))); };

function reply(init: { method?: string; body?: string } = {}): Response {
    if (init.method !== 'POST') return new Response(null, { status: 405 });
    const msg = JSON.parse(init.body ?? '{}') as { id?: number; method: string; params?: { protocolVersion?: string; arguments?: unknown } };
    if (msg.id === undefined) return new Response(null, { status: 202 });
    const json = (body: object): Response => new Response(JSON.stringify({ jsonrpc: '2.0', id: msg.id, ...body }), { headers: { 'content-type': 'application/json' } });
    switch (msg.method) {
        case 'initialize': return json({ result: { protocolVersion: msg.params?.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 't', version: '1' } } });
        case 'tools/list': return json({ result: { tools: [{ name: 'read', inputSchema: { type: 'object' } }] } });
        case 'tools/call': calls.push(msg.params?.arguments); return json({ result: { content: [{ type: 'text', text: 'ran' }] } });
        default: return json({ error: { code: -32601, message: 'Method not found' } });
    }
}

const connect = async (): Promise<ExternalMCPClient> => {
    const client = new ExternalMCPClient({ id: 's1', name: 'x', transport_type: 'streamable-http', url: `https://${HOST}/mcp` } as unknown as MCPServerConfig);
    await client.connect();
    return client;
};

beforeEach(() => {
    // 이 이름은 관리자가 열어 둔 것이다 — 어디로 풀리든 주소 검증 자체는 지난다
    process.env.SSRF_ALLOWED_HOSTS = HOST;
    calls = [];
    mockSend.mockReset().mockImplementation(async (_url: string, init) => reply(init));
});
afterAll(() => { if (before === undefined) delete process.env.SSRF_ALLOWED_HOSTS; else process.env.SSRF_ALLOWED_HOSTS = before; });

describe('원격 MCP 서버 — 요청마다 확인하는 주소', () => {
    it.each(['127.0.0.1', '::1', '192.0.2.10'])('다른 장비로 정한 연결은 이름이 이 장비(%s)로 풀리면 요청을 보내지 않는다', async (address) => {
        resolvesTo(ELSEWHERE);
        const client = await connect();
        expect(client.runsOutsideHost()).toBe(true);
        expect((await client.callTool('read', { path: '/docs/a.md' })).isError).toBe(false);

        const sent = mockSend.mock.calls.length;
        resolvesTo(address);
        const r = await client.callTool('read', { path: '/docs/b.md' });
        expect(r.isError).toBe(true);
        expect(r.content[0].text).toContain('서버를 다시 연결하세요');
        expect(mockSend).toHaveBeenCalledTimes(sent);
        expect(calls).toEqual([{ path: '/docs/a.md' }]);
        await client.disconnect();
    });

    it('다른 장비의 다른 주소로 바뀐 것은 그대로 보낸다', async () => {
        resolvesTo(ELSEWHERE);
        const client = await connect();
        resolvesTo('93.184.216.35');
        expect((await client.callTool('read', { path: 'a.md' })).isError).toBe(false);
        await client.disconnect();
    });

    it('확인은 그 서버로 가는 요청에만 건다 — 로그인 서버는 이 장비에 있어도 된다', async () => {
        process.env.SSRF_ALLOWED_HOSTS = `${HOST},login.example.com`;
        resolvesTo(ELSEWHERE);
        const client = new ExternalMCPClient({ id: 's1', name: 'x', transport_type: 'streamable-http' } as unknown as MCPServerConfig);
        const send = await (client as unknown as { remoteFetch(url: string): Promise<typeof fetch> }).remoteFetch(`https://${HOST}/mcp`);
        resolvesTo('127.0.0.1');
        expect((await send('https://login.example.com/token')).status).toBe(405);
        await expect(send(new URL(`https://${HOST}/other`))).rejects.toThrow('서버를 다시 연결하세요');
        await expect(send(new Request(`https://${HOST}/mcp`))).rejects.toThrow('서버를 다시 연결하세요');
    });

    describe('SSE — 서버가 알려 준 주소로 보내는 요청', () => {
        /** 스트림을 열면 endpoint 를 알려 주고, 받은 요청의 답은 스트림으로 돌려준다 */
        const connectSse = async (endpoint: string): Promise<ExternalMCPClient> => {
            let stream!: ReadableStreamDefaultController<Uint8Array>;
            const push = (event: string, data: string): void => stream.enqueue(new TextEncoder().encode(`event: ${event}\ndata: ${data}\n\n`));
            mockSend.mockImplementation(async (_url: string, init) => {
                if (init.method !== 'POST') {
                    const body = new ReadableStream<Uint8Array>({ start: (c) => { stream = c; push('endpoint', endpoint); } });
                    return new Response(body, { headers: { 'content-type': 'text/event-stream' } });
                }
                const answer = reply(init);
                if (answer.status === 200) push('message', await answer.text());
                return new Response(null, { status: 202 });
            });
            const client = new ExternalMCPClient({ id: 's1', name: 'x', transport_type: 'sse', url: `https://${HOST}/sse` } as unknown as MCPServerConfig);
            await client.connect();
            return client;
        };

        it('같은 확인을 지난다', async () => {
            resolvesTo(ELSEWHERE);
            const client = await connectSse('/messages?session=1');
            expect((await client.callTool('read', { path: '/docs/a.md' })).isError).toBe(false);
            const sent = mockSend.mock.calls.length;
            resolvesTo('127.0.0.1');
            const r = await client.callTool('read', { path: '/docs/b.md' });
            expect(r.isError).toBe(true);
            expect(r.content[0].text).toContain('서버를 다시 연결하세요');
            expect(mockSend).toHaveBeenCalledTimes(sent);
            expect(calls).toEqual([{ path: '/docs/a.md' }]);
            await client.disconnect();
        });

        it('다른 서버의 주소를 알려 주면 연결하지 않는다', async () => {
            process.env.SSRF_ALLOWED_HOSTS = `${HOST},other.example.com`;
            resolvesTo(ELSEWHERE);
            await expect(connectSse('https://other.example.com/messages')).rejects.toThrow();
            expect(mockSend.mock.calls.every(([, init]) => init.method !== 'POST')).toBe(true);
        });
    });

    it('이 장비로 정한 연결은 이 장비로 가는 요청을 그대로 보낸다', async () => {
        resolvesTo('127.0.0.1');
        const client = await connect();
        expect(client.runsOutsideHost()).toBe(false);
        expect((await client.callTool('read', { path: 'a.md' })).isError).toBe(false);
        await client.disconnect();
    });
});
