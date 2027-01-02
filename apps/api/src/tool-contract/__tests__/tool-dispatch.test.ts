/**
 * Base 도구 디스패처 — MCP 런타임 add-on 없이도 내장 도구가 실행되고, 거버넌스(서킷·역할 게이트·훅·
 * required 인자·오류 분류)가 Base 에서 강제되는지 (Add-on 전환 P2, 2026-09-19).
 *
 * ⚠️ 이 판정이 깨지면 "MCP add-on 을 끄면 도구가 전부 죽는다" 는 뜻이다 — 경계 설계의 핵심 회귀 테스트다.
 */
import { dispatchTool, type ExternalToolDispatch } from '../tool-dispatch';
import type { MCPToolDefinition, MCPToolResult } from '../types';
import { __resetCircuitsForTest } from '../tool-health';
import { __resetToolHooksForTest, registerToolHook } from '../tool-hooks';

const handler = jest.fn(async (args: Record<string, unknown>): Promise<MCPToolResult> => ({
    content: [{ type: 'text', text: `ok:${JSON.stringify(args)}` }],
}));

const tools: MCPToolDefinition[] = [{
    tool: {
        name: 'fake_search',
        description: 'test',
        inputSchema: { type: 'object', properties: { query: { type: 'string' } }, required: ['query'] },
    },
    handler,
} as unknown as MCPToolDefinition];

const builtInTools = () => tools;
const textOf = (r: MCPToolResult) => (r.content ?? []).map(c => ('text' in c ? c.text : '')).join('');

beforeEach(() => { handler.mockClear(); __resetCircuitsForTest(); __resetToolHooksForTest(); });

describe('dispatchTool — 내장 도구(외부 런타임 없음)', () => {
    it('내장 도구를 실행한다', async () => {
        const r = await dispatchTool('fake_search', { query: 'x' }, undefined, { builtInTools });
        expect(r.isError).toBeFalsy();
        expect(textOf(r)).toContain('ok:');
        expect(handler).toHaveBeenCalledTimes(1);
    });

    it('required 인자가 없으면 핸들러를 부르지 않고 invalid_args 로 돌려준다', async () => {
        const r = await dispatchTool('fake_search', {}, undefined, { builtInTools });
        expect(r.isError).toBe(true);
        expect(textOf(r)).toContain('필수 인자 누락 (fake_search): query');
        expect(handler).not.toHaveBeenCalled();
    });

    it('pre 훅의 deny 는 실행을 막는다 (거버넌스는 Base 에 있다)', async () => {
        registerToolHook({ id: 'deny-all', pre: () => ({ deny: '정책' }) });
        const r = await dispatchTool('fake_search', { query: 'x' }, undefined, { builtInTools });
        expect(r.isError).toBe(true);
        expect(textOf(r)).toContain('정책 훅에 의해 거절');
        expect(handler).not.toHaveBeenCalled();
    });

    it('실패해도 도구가 사용자에게 보이라고 낸 답변은 남는다', async () => {
        const failed: MCPToolResult = { content: [{ type: 'text', text: '찾지 못함' }], isError: true };
        handler.mockResolvedValueOnce({ ...failed, answer: '[설치 화면 열기](/install?address=o%2Fr)' }).mockResolvedValueOnce(failed);
        const r = await dispatchTool('fake_search', { query: 'x' }, undefined, { builtInTools });
        const plain = await dispatchTool('fake_search', { query: 'x' }, undefined, { builtInTools });
        expect([r.isError, r.answer, textOf(r).startsWith('찾지 못함')]).toEqual([true, '[설치 화면 열기](/install?address=o%2Fr)', true]);
        expect(plain).not.toHaveProperty('answer');
    });

    it('이미 중단된 신호면 훅·핸들러를 하나도 돌리지 않고 aborted 로 돌려준다(#1472)', async () => {
        const pre = jest.fn(() => ({}));
        registerToolHook({ id: 'spy', pre });
        const ac = new AbortController();
        ac.abort();
        const r = await dispatchTool('fake_search', { query: 'x' }, undefined, { builtInTools }, { signal: ac.signal });
        expect(r.isError).toBe(true);
        expect(r.errorCategory).toBe('aborted');
        expect(handler).not.toHaveBeenCalled();
        expect(pre).not.toHaveBeenCalled();
    });

    it('MCP 런타임이 없으면 `::` 도구는 실행되지 않고 오류로 떨어진다', async () => {
        const r = await dispatchTool('srv::echo', {}, undefined, { builtInTools });
        expect(r.isError).toBe(true);
        expect(textOf(r)).toContain('외부 도구를 실행할 런타임이 없습니다');
    });

    it('없는 도구는 이름 제안과 함께 not-found', async () => {
        const r = await dispatchTool('fake_searc', {}, undefined, { builtInTools });
        expect(r.isError).toBe(true);
        expect(textOf(r)).toContain('도구를 찾을 수 없습니다');
    });
});

describe('dispatchTool — 외부 위임자가 붙은 경우', () => {
    const external: ExternalToolDispatch = {
        execute: jest.fn(async (name: string) => (name === 'srv::echo' ? { content: [{ type: 'text' as const, text: 'ext' }] } : undefined)),
        knownToolNames: jest.fn(async () => ['srv::echo']),
    };

    it('`::` 도구를 위임자에게 넘긴다', async () => {
        const r = await dispatchTool('srv::echo', { a: 1 }, undefined, { builtInTools, external });
        expect(textOf(r)).toBe('ext');
    });

    it('중단 신호(opts)를 위임자 execute 의 4번째 인자로 넘긴다 (2026-10-22 R4)', async () => {
        const ac = new AbortController();
        await dispatchTool('srv::echo', { a: 1 }, undefined, { builtInTools, external }, { signal: ac.signal });
        expect(external.execute).toHaveBeenLastCalledWith('srv::echo', { a: 1 }, undefined, { signal: ac.signal });
    });

    it('위임자가 모르는 이름이면 not-found 로 수렴한다', async () => {
        const r = await dispatchTool('srv::none', {}, undefined, { builtInTools, external });
        expect(r.isError).toBe(true);
        expect(textOf(r)).toContain('외부 도구를 찾을 수 없습니다');
    });
});

describe('dispatchTool — 반출 관문 실행 게이트(하네스 P0-2)', () => {
    it('내부 전용 문맥이면 자료를 밖으로 보내는 도구를 실행하지 않는다(서킷에도 세지 않는다)', async () => {
        const r = await dispatchTool('fake_search', { query: 'x' }, { userId: 'u1', role: 'user', egressInternalOnly: true }, { builtInTools });
        expect(r.isError).toBe(true);
        expect(textOf(r)).toContain('내부 전용');
        expect(handler).not.toHaveBeenCalled();
    });

    it('내부 전용이 아니면 그대로 실행한다', async () => {
        const r = await dispatchTool('fake_search', { query: 'x' }, { userId: 'u1', role: 'user', egressInternalOnly: false }, { builtInTools });
        expect(r.isError).toBeFalsy();
        expect(handler).toHaveBeenCalledTimes(1);
    });
});

describe('dispatchTool — 외부 위임자의 이름 별칭 해석 (2026-11-25)', () => {
    const okResult: MCPToolResult = { content: [{ type: 'text', text: 'ext-ok' }] };

    it('해석된 이름으로 외부 실행하고, pre 훅도 해석된 이름을 본다 (거버넌스가 실제 이름 기준)', async () => {
        const seen: string[] = [];
        registerToolHook({ id: 'spy', pre: (_a, ctx) => { seen.push(ctx.name); return {}; } });
        const external: ExternalToolDispatch = {
            execute: jest.fn(async () => okResult),
            knownToolNames: async () => ['myext-apollo::search'],
            resolveToolName: jest.fn(async (n: string) => (n === 'mcp__apollo__search' ? 'myext-apollo::search' : undefined)),
        };
        const r = await dispatchTool('mcp__apollo__search', { q: 1 }, { userId: 'u1', role: 'user' } as never, { builtInTools, external });
        expect(r.isError).toBeFalsy();
        expect(external.execute).toHaveBeenCalledWith('myext-apollo::search', { q: 1 }, expect.anything(), undefined);
        expect(seen).toEqual(['myext-apollo::search']);
        expect(external.resolveToolName).toHaveBeenCalledWith('mcp__apollo__search', 'u1', { signal: undefined });
    });

    it('내장 도구 이름은 해석기를 부르지 않는다', async () => {
        const resolveToolName = jest.fn(async () => 'x::y');
        await dispatchTool('fake_search', { query: 'x' }, undefined, {
            builtInTools, external: { execute: jest.fn(), knownToolNames: async () => [], resolveToolName },
        });
        expect(resolveToolName).not.toHaveBeenCalled();
        expect(handler).toHaveBeenCalledTimes(1);
    });

    it('해석기가 던지면 원래 이름으로 진행한다 (fail-open — 종전 not-found)', async () => {
        const external: ExternalToolDispatch = {
            execute: jest.fn(async () => undefined),
            knownToolNames: async () => [],
            resolveToolName: async () => { throw new Error('boom'); },
        };
        const r = await dispatchTool('a::b', {}, undefined, { builtInTools, external });
        expect(r.isError).toBe(true);
        expect(external.execute).toHaveBeenCalledWith('a::b', {}, undefined, undefined);
    });
});
