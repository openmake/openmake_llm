/**
 * 서버→디바이스 단방향 알림(bridge_notice) — 로컬 실행 작업의 승인 대기를 디바이스(컴패니언)로 알린다.
 * 고정 계약: ① 요청과 같은 라우팅(deviceId 지정 = 정확 일치, 미지정 = 최근 접속) ② 프레임은
 * 화이트리스트 필드만(임의 RPC 금지) ③ 디바이스 없음·닫힌 소켓·전송 예외는 조용히 false
 * ④ RemoteExecutor 는 자기 task·디바이스로 보낸다 ⑤ 질문형 승인이면 질문 정보(question·questionExcerpt)를 더 싣는다(추가 전용).
 */
jest.mock('../PushService', () => ({ getPushService: () => ({ sendPush: async () => undefined }) }));

import type { WebSocket } from 'ws';
import { getLocalBridgeRegistry, type BridgeNoticePayload, type DeviceSession } from './registry';
import { RemoteExecutor } from './remote-executor';
import { TaskRuntime } from '../task-sandbox/runtime';
import { getTaskSandboxConfig } from '../../config/task-sandbox';
import { notifyApprovalPending } from '../agent-task/approval-pending';

type FakeWs = WebSocket & { send: jest.Mock };

function fakeWs(open = true): FakeWs {
    return { readyState: open ? 1 : 3, OPEN: 1, send: jest.fn(), close: jest.fn() } as unknown as FakeWs;
}

function session(userId: string, deviceId: string, connectedAt: number, ws: WebSocket): DeviceSession {
    return { userId, deviceId, label: `dev-${deviceId}`, folderName: `f-${deviceId}`, ws, connectedAt };
}

const notice: BridgeNoticePayload = { notice: 'approval_pending', taskId: 'task-1234abcd', toolName: 'file_ops' };

describe('LocalBridgeRegistry.notify (bridge_notice)', () => {
    const reg = getLocalBridgeRegistry();
    const opened: WebSocket[] = [];

    afterEach(() => {
        for (const ws of opened.splice(0)) reg.unregister(ws);
    });

    function add(userId: string, deviceId: string, connectedAt: number, open = true): FakeWs {
        const ws = fakeWs(open);
        opened.push(ws);
        reg.register(session(userId, deviceId, connectedAt, ws));
        return ws;
    }

    it('지정한 디바이스에만, 화이트리스트 필드만 보낸다', () => {
        const a = add('u-n1', 'dev-a', 1);
        const b = add('u-n1', 'dev-b', 2);
        const withExtra = { ...notice, command: 'rm -rf /' } as unknown as BridgeNoticePayload;

        expect(reg.notify('u-n1', withExtra, 'dev-a')).toBe(true);

        expect(b.send).not.toHaveBeenCalled();
        expect(JSON.parse(a.send.mock.calls[0][0])).toEqual({
            type: 'bridge_notice', notice: 'approval_pending', taskId: 'task-1234abcd', toolName: 'file_ops',
        });
    });

    it('deviceId 미지정은 최근 접속 디바이스로 보낸다 — request() 와 같은 라우팅', () => {
        const a = add('u-n2', 'dev-a', 1);
        const b = add('u-n2', 'dev-b', 5);

        reg.notify('u-n2', { ...notice, toolName: 'ask_human' });

        expect(a.send).not.toHaveBeenCalled();
        expect(b.send).toHaveBeenCalledTimes(1);
    });

    it('질문 정보는 질문형일 때만 싣는다 — 질문 앞부분은 question 이 있을 때만(추가 전용, 없으면 종전 프레임)', () => {
        const a = add('u-n5', 'dev-a', 1);

        reg.notify('u-n5', { ...notice, toolName: 'ask_human', question: 'ask', questionExcerpt: '배포할까요?' });
        reg.notify('u-n5', { ...notice, toolName: 'model_switch', question: 'model_switch' });
        reg.notify('u-n5', { ...notice, questionExcerpt: '질문 없이 앞부분만' });

        expect(a.send.mock.calls.map((c) => JSON.parse(c[0]))).toEqual([
            { type: 'bridge_notice', notice: 'approval_pending', taskId: 'task-1234abcd', toolName: 'ask_human', question: 'ask', questionExcerpt: '배포할까요?' },
            { type: 'bridge_notice', notice: 'approval_pending', taskId: 'task-1234abcd', toolName: 'model_switch', question: 'model_switch' },
            { type: 'bridge_notice', notice: 'approval_pending', taskId: 'task-1234abcd', toolName: 'file_ops' },
        ]);
    });

    it('디바이스 없음·닫힌 소켓·전송 예외는 false 이고 throw 하지 않는다', () => {
        expect(reg.notify('u-none', notice)).toBe(false);

        add('u-n3', 'dev-closed', 1, false);
        expect(reg.notify('u-n3', notice)).toBe(false);

        const c = add('u-n4', 'dev-throw', 1);
        c.send.mockImplementation(() => { throw new Error('boom'); });
        expect(reg.notify('u-n4', notice)).toBe(false);
    });
});

describe('RemoteExecutor.notifyApprovalPending', () => {
    afterEach(() => jest.restoreAllMocks());

    it('자기 task·디바이스로 approval_pending 알림을 보낸다', () => {
        const spy = jest.spyOn(getLocalBridgeRegistry(), 'notify').mockReturnValue(true);

        new RemoteExecutor('task-5678efgh', 'user-9', 'dev-z').notifyApprovalPending('file_ops');

        expect(spy).toHaveBeenCalledWith('user-9', { notice: 'approval_pending', taskId: 'task-5678efgh', toolName: 'file_ops' }, 'dev-z');
    });

    it('디바이스가 없어도 throw 하지 않는다 — 알림 실패가 작업을 흔들지 않게', () => {
        jest.spyOn(getLocalBridgeRegistry(), 'notify').mockReturnValue(false);

        expect(() => new RemoteExecutor('task-5678efgh', 'user-9').notifyApprovalPending('ask_human')).not.toThrow();
    });

    it('질문 정보를 받으면 알림에 함께 싣는다', () => {
        const spy = jest.spyOn(getLocalBridgeRegistry(), 'notify').mockReturnValue(true);

        new RemoteExecutor('task-5678efgh', 'user-9', 'dev-z').notifyApprovalPending('model_switch', { question: 'model_switch' });

        expect(spy).toHaveBeenCalledWith('user-9', { notice: 'approval_pending', taskId: 'task-5678efgh', toolName: 'model_switch', question: 'model_switch' }, 'dev-z');
    });
});

describe('승인 대기 → 작업 런타임 → 실행기 → bridge_notice 프레임', () => {
    const reg = getLocalBridgeRegistry();
    const opened: WebSocket[] = [];
    afterEach(() => { for (const ws of opened.splice(0)) reg.unregister(ws); });

    function frames(): { send: jest.Mock; ctx: Parameters<typeof notifyApprovalPending>[0] } {
        const ws = fakeWs();
        opened.push(ws);
        reg.register(session('u-chain', 'dev-chain', 1, ws));
        const runtime = new TaskRuntime('task-chain-0001', 'u-chain', getTaskSandboxConfig(), undefined, undefined, new RemoteExecutor('task-chain-0001', 'u-chain', 'dev-chain'));
        return { send: ws.send, ctx: { userId: 'u-chain', taskId: 'task-chain-0001', update: async () => undefined, taskRuntime: runtime } };
    }

    it('질문형은 질문 정보가, 도구 실행 승인은 종전 필드만 디바이스에 닿는다', () => {
        const { send, ctx } = frames();

        notifyApprovalPending(ctx, 'ask_human', { question: '어느 폴더에\n저장할까요?' });
        notifyApprovalPending(ctx, 'model_switch');
        notifyApprovalPending(ctx, 'mcp_elicit', { question: '제3자 글' });
        notifyApprovalPending(ctx, 'bash', { command: 'ls' });

        const base = { type: 'bridge_notice', notice: 'approval_pending', taskId: 'task-chain-0001' };
        expect(send.mock.calls.map((c) => JSON.parse(c[0]))).toEqual([
            { ...base, toolName: 'ask_human', question: 'ask', questionExcerpt: '어느 폴더에 저장할까요?' },
            { ...base, toolName: 'model_switch', question: 'model_switch' },
            { ...base, toolName: 'mcp_elicit', question: 'ask' },
            { ...base, toolName: 'bash' },
        ]);
    });
});
