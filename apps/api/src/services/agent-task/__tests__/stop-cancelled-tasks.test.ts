/**
 * 자격증명 폐기로 취소된 작업의 실행 정리(보안 점검 G-1) — 실행 중이면 중단 신호만, 아니면 대기열·승인·브라우저를 정리한다.
 */
const mockCancel = jest.fn();
const mockCancelPending = jest.fn();
const mockCloseTask = jest.fn();
const mockStopBrowser = jest.fn();
jest.mock('../../AgentTaskService', () => ({ AgentTaskService: { cancel: (id: string) => mockCancel(id) } }));
jest.mock('../task-queue', () => ({ getAgentTaskQueue: () => ({ cancelPending: (id: string) => mockCancelPending(id) }) }));
jest.mock('../../task-sandbox/approval-gate', () => ({ getApprovalRegistry: () => ({ closeTask: (id: string) => mockCloseTask(id) }) }));
jest.mock('../../task-sandbox/browser-lifecycle', () => ({ stopTaskBrowser: (id: string) => mockStopBrowser(id) }));

import { stopCancelledTasks } from '../stop-cancelled-tasks';

beforeEach(() => {
    jest.resetAllMocks();
    mockCancel.mockImplementation((id: string) => id === 'running');
});

it('실행 중이면 중단 신호만 보내고, 아니면 대기열에서 빼고 승인·브라우저를 닫는다', async () => {
    await stopCancelledTasks(['running', 'queued']);
    expect(mockCancel.mock.calls).toEqual([['running'], ['queued']]);
    expect(mockCancelPending.mock.calls).toEqual([['queued']]);
    expect(mockCloseTask.mock.calls).toEqual([['queued']]);
    expect(mockStopBrowser.mock.calls).toEqual([['queued']]);
});

it('한 작업의 정리가 실패해도 나머지를 계속한다', async () => {
    mockCloseTask.mockRejectedValueOnce(new Error('closed'));
    await expect(stopCancelledTasks(['a', 'b'])).resolves.toBeUndefined();
    expect(mockStopBrowser.mock.calls).toEqual([['b']]);
});
