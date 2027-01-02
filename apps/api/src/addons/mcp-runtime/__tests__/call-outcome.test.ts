/**
 * 도구를 부르는 사이 연결이 끊겼을 때 — 진짜 SDK 와 진짜 stdio 서버로, 서버 쪽에서 일어난 쓰기를 센다.
 */
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

jest.mock('../sandbox-egress', () => ({ prepareSandboxConfig: async () => undefined }));
jest.mock('../sandbox-docker', () => ({
    buildSandboxedCommand: (p: { command: string; args: string[] }) => ({ sandboxed: false, command: p.command, args: p.args }),
}));

import { ExternalMCPClient } from '../external-client';
import { unknownOutcomeNotice } from '../call-outcome-prompt';
import type { MCPServerConfig } from '../../../tool-contract/types';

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
