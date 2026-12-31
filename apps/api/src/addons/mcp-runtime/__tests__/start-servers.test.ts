/**
 * 시작 훅의 startServers — false 면 장부(열린 채팅·진행 중 작업)만 적고 서버를 띄우지 않는다.
 */
jest.mock('../unified-client', () => ({ getUnifiedMCPClient: () => ({ getToolRouter: () => ({}) }) }));

import { MCPLifecycleSupervisor, setLifecycleSupervisor } from '../lifecycle-supervisor';
import { mcpToolRuntime } from '../runtime';

function supervisor() {
    const listUserServers = jest.fn(async () => []);
    const sv = new MCPLifecycleSupervisor({
        userPool: {
            size: () => 0, forUser: () => [], userIds: () => [], lastActivity: () => 0,
            closeUser: async () => undefined,
        } as never,
        repo: { listUserServers } as never,
        clientFactory: (() => { throw new Error('띄우면 안 된다'); }) as never,
    });
    return { sv, listUserServers };
}

describe('startServers 가 false 인 시작 훅', () => {
    it('작업 — 띄우기를 부르지 않고 장부는 적는다', async () => {
        const { sv, listUserServers } = supervisor();
        await sv.ensureUserServers('3', 'task=t1', { startServers: false });
        expect(listUserServers).not.toHaveBeenCalled();
        // 장부가 적혔으면 종료 때 per_chat 정리를 본다(목록 조회)
        await sv.onTaskEnd('3', 't1');
        expect(listUserServers).toHaveBeenCalled();
    });

    it('채팅 — 띄우기를 부르지 않고 장부는 적는다', async () => {
        const { sv, listUserServers } = supervisor();
        await sv.onChatStart('3', 'chat-1', { startServers: false });
        // 장부에 열린 채팅이 있으면 작업이 끝나도 per_chat 정리를 하지 않는다(목록도 보지 않는다)
        await sv.ensureUserServers('3', 'task=t1', { startServers: false });
        await sv.onTaskEnd('3', 't1');
        expect(listUserServers).not.toHaveBeenCalled();
    });

    it('선택 값이 없으면 띄운다', async () => {
        const { sv, listUserServers } = supervisor();
        await sv.ensureUserServers('3', 'task=t1');
        await sv.onChatStart('3', 'chat-1');
        expect(listUserServers).toHaveBeenCalledTimes(2);
    });

    it('포트(runtime)가 선택 값을 그대로 넘긴다', async () => {
        const ensureUserServers = jest.fn(async () => undefined);
        const onChatStart = jest.fn(async () => undefined);
        setLifecycleSupervisor({ ensureUserServers, onChatStart } as never);
        await mcpToolRuntime.ensureUserToolsForTask('3', 't1', { startServers: false });
        expect(ensureUserServers).toHaveBeenCalledWith('3', 'task=t1', { startServers: false });
        await mcpToolRuntime.onChatStart('3', 'chat-1', { startServers: false });
        expect(onChatStart).toHaveBeenCalledWith('3', 'chat-1', { startServers: false });
    });
});
