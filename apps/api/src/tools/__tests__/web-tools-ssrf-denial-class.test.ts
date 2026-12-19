/**
 * SSRF 가드 거절의 오류 분류 (2026-12-19)
 *
 * 모델이 고른 주소가 내부·사설 IP 로 풀리거나 http(s) 가 아니면 SSRF 가드가 막는다 — 정책 거절이다(도구 고장도 인자 형식 오류도 아니다).
 * 종전에는 `스크래핑 실패: SSRF blocked: …` 에 `[오류 유형: execution] 도구 실행 중 오류가 발생했습니다. 인자를 점검하거나…` 가 붙었다.
 * 이제 permission(재시도 불가)이고, 주소를 고르는 도구는 다음 줄에 고칠 방법을 싣는다. 첫 줄(실패 글)은 그대로다.
 *
 * 실제 도구를 디스패처로 부른다 — 주소가 IP 숫자거나 file: 이라 네트워크를 쓰지 않는다(DNS 조회가 숫자를 그대로 돌려준다).
 */
const logAudit = jest.fn().mockResolvedValue(undefined);
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit }) }));

import { dispatchTool, type DispatchDeps, type ExternalToolDispatch } from '../../tool-contract/tool-dispatch';
import type { MCPToolDefinition, MCPToolResult, UserContext } from '../../tool-contract/types';
import { classifyToolError, formatToolError, toolErrorMessage } from '../../tool-contract/tool-error-classifier';
import { executeToolSecurely } from '../../tool-contract/tool-execution-guard';
import { __resetCircuitsForTest } from '../../tool-contract/tool-health';
import { webCrawlTool, webMapTool, webScrapeTool } from '../web-scraper-tools';
import { extractWebpageTool } from '../web-search/tools';

const throwing = {
    tool: { name: 'fetch_thrower', description: 't', inputSchema: { type: 'object', properties: {} } },
    handler: async (): Promise<MCPToolResult> => { throw new Error('SSRF blocked: redirect downgrades https to http'); },
} as unknown as MCPToolDefinition;
const externalExecute = jest.fn();
const external: ExternalToolDispatch = { execute: externalExecute, knownToolNames: async () => [] };
const deps: DispatchDeps = { builtInTools: () => [webScrapeTool, webMapTool, webCrawlTool, extractWebpageTool, throwing], external };
const USER: UserContext = { userId: 'u1', role: 'user' };

const textOf = (r: MCPToolResult): string => (r.content ?? []).map((c) => ('text' in c ? c.text : '')).join('\n');
const EXECUTION_HINT = '도구 실행 중 오류가 발생했습니다';
const SSRF_GUIDANCE = '보안 정책(SSRF 방어)으로 막은 주소입니다(도구 오류가 아닙니다)';

beforeEach(() => { logAudit.mockClear(); externalExecute.mockReset(); __resetCircuitsForTest(); });

/** [도구, 인자, 첫 줄(종전 그대로)] — 모델이 주소를 고르는 도구 */
const URL_TOOLS: ReadonlyArray<readonly [string, Record<string, unknown>, string]> = [
    ['web_scrape', { url: 'http://127.0.0.1:9/admin' }, '스크래핑 실패: SSRF blocked: resolved to blocked IP range: 127.0.0.1'],
    ['web_map', { url: 'http://10.0.0.5/' }, 'URL 매핑 실패: SSRF blocked: resolved to blocked IP range: 10.0.0.5'],
    ['web_crawl', { url: 'http://192.168.0.1/' }, '크롤링 실패: SSRF blocked: resolved to blocked IP range: 192.168.0.1'],
    ['extract_webpage', { url: 'http://127.0.0.1:9/x' }, '오류: SSRF blocked: resolved to blocked IP range: 127.0.0.1'],
    ['extract_webpage', { url: 'file:///etc/hosts' }, '오류: SSRF blocked: scheme not allowed: file:'],
];

describe('주소를 고르는 도구의 SSRF 차단 → permission(재시도 불가)', () => {
    it.each(URL_TOOLS)('%s %j', async (name, args) => {
        const r = await dispatchTool(name, args, USER, deps);
        expect(r.isError).toBe(true);
        expect([r.errorCategory, r.retryable]).toEqual(['permission', false]);
        const text = textOf(r);
        expect(text).toContain('\n[오류 유형: permission] 권한 또는 보안 정책으로 거절된 호출입니다');
        expect(text).not.toContain(EXECUTION_HINT);
    });

    it.each(URL_TOOLS)('첫 줄은 종전 그대로, 다음 줄에 고칠 방법 — %s %j', async (name, args, head) => {
        const lines = textOf(await dispatchTool(name, args, USER, deps)).split('\n');
        expect(lines[0]).toBe(head);
        expect(toolErrorMessage(`Error: ${lines.join('\n')}`).split('\n')[0]).toBe(head);
        expect(lines[1]).toContain(SSRF_GUIDANCE);
        expect(lines[1]).toContain('공개 인터넷의 http(s) 주소로 바꿔 다시 호출하세요');
        expect(lines[2]).toMatch(/^\[오류 유형: permission\]/);
    });

    it('mcp_call 이 감싸도 같은 분류·안내 한 번', async () => {
        const inner = textOf(await dispatchTool('web_scrape', { url: 'http://127.0.0.1:9/' }, USER, deps));
        expect(classifyToolError(inner).category).toBe('permission');
        expect(formatToolError(inner)).toBe(inner);
    });

    it('SSRF 가 아닌 실패에는 안내 줄을 붙이지 않는다', async () => {
        const text = textOf(await dispatchTool('web_scrape', { url: 'not a url' }, USER, deps));
        expect(text.split('\n')[0]).toMatch(/^스크래핑 실패: /);
        expect(text).not.toContain(SSRF_GUIDANCE);
    });

    it('감사 mcp_tool_call 의 errorCategory 는 permission, security.ssrf_blocked 의 사유는 가드 메시지 그대로(안내 없음)', async () => {
        await executeToolSecurely((n, a, c) => dispatchTool(n, a, c, deps), 'web_scrape', { url: 'http://127.0.0.1:9/' }, USER);
        await new Promise((r) => setImmediate(r));
        const calls = logAudit.mock.calls.map((c) => c[0] as { action: string; details: Record<string, unknown> });
        expect(calls.find((c) => c.action === 'mcp_tool_call')?.details).toMatchObject({ isError: true, errorCategory: 'permission', retryable: false });
        expect(calls.find((c) => c.action === 'security.ssrf_blocked')?.details.reason).toBe('SSRF blocked: resolved to blocked IP range: 127.0.0.1');
    });
});

describe('SSRF 차단은 정책 거절 표지(ssrf)를 싣는다 — 도구 카드의 "거절됨 · 허용되지 않는 주소" (2026-12-19)', () => {
    it.each(URL_TOOLS)('%s %j', async (name, args) => {
        const r = await dispatchTool(name, args, USER, deps);
        expect(r.denial).toEqual({ kind: 'ssrf' });
    });

    it('보안 실행기(런타임 포트와 같은 조립)를 지나도 남는다', async () => {
        const r = await executeToolSecurely((n, a, c) => dispatchTool(n, a, c, deps), 'extract_webpage', { url: 'http://127.0.0.1:52416/health' }, USER);
        expect(r.isError).toBe(true);
        expect(r.denial).toEqual({ kind: 'ssrf' });
    });

    it('SSRF 가 아닌 실패에는 싣지 않는다(주소 형식 오류)', async () => {
        const r = await dispatchTool('web_scrape', { url: 'not a url' }, USER, deps);
        expect(r.isError).toBe(true);
        expect(r.denial).toBeUndefined();
    });
});

describe('도구가 SSRF 차단을 던지거나 외부 도구가 돌려줘도 permission', () => {
    it('내장 도구가 던진 차단 → `도구 실행 오류 (…): SSRF blocked: …`', async () => {
        const r = await dispatchTool('fetch_thrower', {}, USER, deps);
        expect(textOf(r).split('\n')[0]).toBe('도구 실행 오류 (fetch_thrower): SSRF blocked: redirect downgrades https to http');
        expect(r.errorCategory).toBe('permission');
    });

    it('외부 도구(원격 MCP 연결)의 차단 → permission', async () => {
        externalExecute.mockRejectedValueOnce(new Error('사용자 풀 도구 실행 실패 (srv::fetch): SSRF blocked: resolved to blocked IP range: 10.1.2.3'));
        expect((await dispatchTool('srv::fetch', {}, USER, deps)).errorCategory).toBe('permission');
    });
});
