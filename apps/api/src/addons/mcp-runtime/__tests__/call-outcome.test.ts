/**
 * 도구를 부르는 사이 연결이 끊겼을 때 — 진짜 SDK 와 진짜 stdio·HTTP 서버로, 서버 쪽에서 일어난 쓰기를 센다.
 */
import { createServer, type Server } from 'node:http';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

jest.mock('../sandbox-egress', () => ({ prepareSandboxConfig: async () => undefined }));
jest.mock('../sandbox-docker', () => ({
    buildSandboxedCommand: (p: { command: string; args: string[] }) => ({ sandboxed: false, command: p.command, args: p.args }),
}));
jest.mock('../../../security/ssrf-guard', () => ({ ...jest.requireActual('../../../security/ssrf-guard'), createPinnedFetch: () => fetch }));

import { ExternalMCPClient } from '../external-client';
import { unknownOutcomeNotice } from '../call-outcome-prompt';
import { isHttpCutAfterConnect } from '../http-cut';
import type { MCPServerConfig, MCPToolResult } from '../../../tool-contract/types';

/** 부르면 파일에 한 줄 쓰고 답하지 않은 채 끝나는 서버 */
const SERVER = `
const fs = require('node:fs'), log = process.argv[2];
require('node:readline').createInterface({ input: process.stdin }).on('line', (line) => {
    const m = JSON.parse(line), send = (result) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }) + '\\n');
    if (m.method === 'initialize') send({ protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 's', version: '1' } });
    if (m.method === 'tools/list') send({ tools: [
        { name: 'write', inputSchema: { type: 'object' } },
        { name: 'says_write', inputSchema: { type: 'object' }, annotations: { readOnlyHint: false } },
        { name: 'read', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } },
    ] });
    if (m.method === 'tools/call') { fs.appendFileSync(log, m.params.name + '\\n'); process.exit(0); }
});`;

describe('stdio', () => {
    let dir: string;
    let c: ExternalMCPClient;
    const calls = () => { try { return readFileSync(join(dir, 'log'), 'utf8').trim().split('\n'); } catch { return []; } };

    beforeEach(async () => {
        dir = mkdtempSync(join(tmpdir(), 'mcp-outcome-'));
        writeFileSync(join(dir, 'server.cjs'), SERVER);
        c = new ExternalMCPClient({
            id: 'mcp_w', name: 'writer', transport_type: 'stdio', command: process.execPath, args: [join(dir, 'server.cjs'), join(dir, 'log')], sandbox_network: 'host',
        } as unknown as MCPServerConfig);
        await c.connect();
    });
    afterEach(async () => { await c.disconnect(); rmSync(dir, { recursive: true, force: true }); });

    it.each(['write', 'says_write'])('보낸 뒤 끊기면 결과를 모른다고 알린다 — %s', async (name) => {
        const r = await c.callTool(name, {});
        expect(r).toEqual({ content: [{ type: 'text', text: unknownOutcomeNotice(`writer::${name}`, 'Connection closed') }], isError: true, connectionLost: 'unknown' });
        expect(calls()).toEqual([name]);
    });

    it('읽기 전용이라고 밝힌 도구는 다시 불러도 된다', async () => {
        const r = await c.callTool('read', {});
        expect([r.isError, r.connectionLost, calls()]).toEqual([true, 'safe', ['read']]);
    });

    it('보내기 전에 끊겨 있었으면 쓰기 도구도 다시 불러도 된다', async () => {
        const sdk = (c as unknown as { client: { callTool: (...a: unknown[]) => Promise<unknown>; close: () => Promise<void> } }).client;
        const real = sdk.callTool.bind(sdk);
        sdk.callTool = async (...a) => { await sdk.close(); return real(...a); };
        const r = await c.callTool('write', {});
        expect([r.isError, r.connectionLost, calls()]).toEqual([true, 'safe', []]);
        expect((await c.callTool('write', {})).connectionLost).toBe('safe');
    });
});

describe('HTTP', () => {
    let server: Server;
    let c: ExternalMCPClient;
    let ran: string[];
    let cut: 'before-answer' | 'in-answer';
    /** fetch 의 오류는 jest 밖의 것이라 instanceof Error 가 아니다 — 글에 붙는 이름을 뗀다 */
    const plain = (r: MCPToolResult) => r.content[0].text?.replace('TypeError: ', '');

    beforeEach(async () => {
        ran = [];
        server = createServer((req, res) => {
            let body = '';
            req.on('data', (d) => { body += d; }).on('end', () => {
                if (req.method !== 'POST') return res.writeHead(405).end();
                const m = JSON.parse(body);
                // 연결을 남기지 않는다 — 서버를 닫은 뒤의 호출이 새로 연결하게
                const ok = (result: unknown) => res.writeHead(200, { 'content-type': 'application/json', connection: 'close' }).end(JSON.stringify({ jsonrpc: '2.0', id: m.id, result }));
                if (m.method === 'initialize') return ok({ protocolVersion: m.params.protocolVersion, capabilities: { tools: {} }, serverInfo: { name: 's', version: '1' } });
                if (m.method === 'tools/list') return ok({ tools: [{ name: 'write', inputSchema: { type: 'object' } }, { name: 'read', inputSchema: { type: 'object' }, annotations: { readOnlyHint: true } }] });
                if (m.method !== 'tools/call') return res.writeHead(202, { connection: 'close' }).end();
                ran.push(m.params.name);
                if (cut === 'before-answer') return req.socket.destroy();
                res.writeHead(200, { 'content-type': 'application/json', 'content-length': '999' }).write('{');
                setTimeout(() => req.socket.destroy(), 20);
            });
        });
        await new Promise<void>((r) => server.listen(0, '127.0.0.1', r));
        const url = `http://127.0.0.1:${(server.address() as { port: number }).port}/mcp`;
        c = new ExternalMCPClient({ id: 'mcp_h', name: 'web', transport_type: 'streamable-http', url } as unknown as MCPServerConfig);
        await c.connect();
    });
    afterEach(async () => { await c.disconnect(); server.closeAllConnections(); await new Promise((r) => server.close(r)); });

    it.each([['before-answer', 'fetch failed'], ['in-answer', 'terminated']] as const)('보낸 뒤 끊기면 결과를 모른다고 알리고 다시 보내지 않는다 — %s', async (when, cause) => {
        cut = when;
        const r = await c.callTool('write', {});
        expect([plain(r), r.isError, r.connectionLost]).toEqual([unknownOutcomeNotice('web::write', cause), true, undefined]);
        expect([ran, c.getStatus().status]).toEqual([['write'], 'connected']);
    });

    it('읽기 전용 도구와 연결조차 못 한 호출은 일반 오류로 답한다', async () => {
        cut = 'before-answer';
        expect(plain(await c.callTool('read', {}))).toBe('도구 실행 오류 (web::read): fetch failed');
        server.closeAllConnections();
        await new Promise((r) => server.close(r));
        expect(plain(await c.callTool('write', {}))).toBe('도구 실행 오류 (web::write): fetch failed');
        expect(ran).toEqual(['read']);
    });
});

it('연결을 맺기 전의 실패만 닿지 않은 것으로 본다', () => {
    const failed = (cause?: unknown, message = 'fetch failed') => Object.assign(new TypeError(message), { cause });
    const refused = { code: 'ECONNREFUSED', syscall: 'connect' };
    for (const cause of [refused, { code: 'ENOTFOUND', syscall: 'getaddrinfo' }, { code: 'UND_ERR_CONNECT_TIMEOUT' }, { code: 'ECONNREFUSED', errors: [refused, { code: 'ETIMEDOUT', syscall: 'connect' }] }]) {
        expect(isHttpCutAfterConnect(failed(cause))).toBe(false);
    }
    for (const cause of [undefined, { code: 'ECONNRESET', syscall: 'read' }, { code: 'UND_ERR_SOCKET' }, { errors: [] }, { errors: [refused, { code: 'ECONNRESET', syscall: 'read' }] }]) {
        expect(isHttpCutAfterConnect(failed(cause))).toBe(true);
    }
    expect([isHttpCutAfterConnect(failed(undefined, 'upstream said: fetch failed')), isHttpCutAfterConnect('fetch failed')]).toEqual([false, false]);
});
