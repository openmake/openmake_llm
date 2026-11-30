/** 설치 계획의 MCP 안내 — add-on 판정(install-hints)과 Base 포트(등록 없음·실패 fail-open). */
import { mcpInstallHints } from '../install-hints';
import { getMcpInstallHints, registerMcpInstallHints } from '../../../runtime-ports/mcp-install-hints';

const LOGIN = { code: 'REMOTE_AUTH_MAY_BE_REQUIRED', message: expect.any(String) };

describe('mcpInstallHints', () => {
    it('stdio 는 안내 없음', () => {
        expect(mcpInstallHints({ name: 'a', transportType: 'stdio', command: 'npx' })).toEqual([]);
    });
    it('원격 HTTP 는 로그인 안내', () => {
        expect(mcpInstallHints({ name: 'a', transportType: 'streamable-http', url: 'https://mcp.example.invalid/mcp' })).toEqual([LOGIN]);
    });
    it('알려진 이동·종료 주소는 MCP-3 규칙표 그대로(날짜와 새 주소) + 로그인 안내', () => {
        const at = (url: string) => mcpInstallHints({ name: 'x', transportType: 'streamable-http', url });
        const moved = '2027-03-01 → https://mcp.atlassian.com/v2/mcp';
        const sunset = '2027-02-23 → https://mcp.notion.com/mcp';
        expect(at('https://mcp.atlassian.com/v1/mcp')).toEqual([{ code: 'ENDPOINT_MOVED', message: expect.stringContaining(moved), detail: moved }, LOGIN]);
        expect(at('https://mcp.notion.com/sse')).toEqual([{ code: 'ENDPOINT_SUNSET', message: expect.stringContaining(sunset), detail: sunset }, LOGIN]);
    });
    it('SSE 는 퇴역 전송 안내 — 관례 후보 주소가 있으면 함께', () => {
        const at = (url: string) => mcpInstallHints({ name: 's', transportType: 'sse', url })[0];
        expect(at('https://x.example.invalid/sse')).toMatchObject({ code: 'DEPRECATED_TRANSPORT', detail: 'https://x.example.invalid/mcp' });
        expect(at('https://x.example.invalid/events')).toEqual({ code: 'DEPRECATED_TRANSPORT', message: expect.stringMatching(/^[^()]+\(SSE\)입니다$/) });
    });
});

describe('runtime-ports/mcp-install-hints', () => {
    it('등록이 없으면 빈 목록, 등록하면 판정, 실패하면 빈 목록(fail-open), 해제 후 다시 빈 목록', () => {
        const entry = { name: 'a', transportType: 'streamable-http', url: 'https://mcp.example.invalid/mcp' };
        expect(getMcpInstallHints(entry)).toEqual([]);
        const off = registerMcpInstallHints(mcpInstallHints);
        expect(getMcpInstallHints(entry)).toEqual([LOGIN]);
        off();
        const offBad = registerMcpInstallHints(() => { throw new Error('boom'); });
        expect(getMcpInstallHints(entry)).toEqual([]);
        offBad();
        expect(getMcpInstallHints(entry)).toEqual([]);
    });
});
