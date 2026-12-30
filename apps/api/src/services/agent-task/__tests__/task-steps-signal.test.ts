/**
 * runTool 중단 신호 전달(2026-10-22 R4) — signal 이 있으면 executeTool 의 4번째 인자로 넘긴다. 이름을 이미 풀었다는 표시는 늘 싣는다.
 */
import { runTool } from '../task-steps';

describe('runTool — 중단 신호', () => {
    it('runTool 은 signal 을 executeTool 의 4번째 인자로 넘긴다', async () => {
        const executeTool = jest.fn().mockResolvedValue({ content: 'ok' });
        const ac = new AbortController();
        await runTool({ executeTool } as never, 'x', {}, { userId: 'u' } as never, undefined, ac.signal);
        expect(executeTool).toHaveBeenCalledWith('x', {}, expect.anything(), { nameResolved: true, signal: ac.signal });
    });

    it('도구가 사용자에게 보이라고 한 조각은 따로 넘긴다 — 실패한 호출도 같다', async () => {
        const onAnswer = jest.fn();
        const call = (result: Record<string, unknown>) => runTool({ executeTool: async () => result } as never, 'x', {}, { userId: 'u' } as never, undefined, undefined, onAnswer);
        expect(await call({ content: [{ type: 'text', text: '준비했습니다' }], answer: '[설치 확인](/install/p1)' })).not.toContain('/install/p1');
        expect(await call({ content: [{ type: 'text', text: '찾지 못함' }], isError: true, answer: '[설치 화면 열기](/install?address=o%2Fr)' })).toBe('Error: 찾지 못함');
        await call({ content: 'ok' });
        expect(onAnswer.mock.calls).toEqual([['[설치 확인](/install/p1)'], ['[설치 화면 열기](/install?address=o%2Fr)']]);
    });

    it('signal 이 없어도 루프가 이미 푼 이름이라고 알린다', async () => {
        const executeTool = jest.fn().mockResolvedValue({ content: 'ok' });
        await runTool({ executeTool } as never, 'x', {}, { userId: 'u' } as never);
        expect(executeTool).toHaveBeenCalledWith('x', {}, expect.anything(), { nameResolved: true });
    });

    it('승인을 판정한 서버가 있으면 그 서버와 이름을 대상으로 넘긴다', async () => {
        const executeTool = jest.fn().mockResolvedValue({ content: 'ok' });
        const server = { serverId: 'srv-1', serverName: 'crm', toolName: 'crm::search' };
        await runTool({ executeTool } as never, 'mcp_call', {}, { userId: 'u' } as never, undefined, undefined, undefined, undefined, undefined, server);
        expect(executeTool.mock.calls[0][3]).toEqual({ nameResolved: true, target: { serverId: 'srv-1', toolName: 'crm::search' } });
    });
});
