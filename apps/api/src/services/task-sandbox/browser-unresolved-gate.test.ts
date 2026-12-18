/**
 * 미해결 쓰기 확인 — 승인·거절로 답하는 질문 표시를 싣고, 글 없는 승인만 허가로 본다.
 */
const request = jest.fn();
jest.mock('./approval-gate', () => ({ getApprovalRegistry: () => ({ request }) }));

import { APPROVAL_ANSWER_MODE, createUnresolvedWriteGate } from './browser-unresolved-gate';

const ask = (unresolvedIds: string[] = ['b', 'a']) => createUnresolvedWriteGate('t1', 1000).ask({
    callId: 'c1', unresolvedIds, ctx: { userId: 'u1' } as never, signal: undefined,
} as never);

beforeEach(() => request.mockReset());

it('웹이 입력란 대신 승인 버튼을 보이도록 answerMode 를 싣는다 — 묻는 묶음은 정렬해 인자 해시가 같다', async () => {
    request.mockResolvedValue({ decision: 'approved', waitedMs: 5 });
    await ask();
    const [input] = request.mock.calls[0] as [{ toolName: string; args: Record<string, unknown> }];
    expect(input.toolName).toBe('ask_human');
    expect(input.args).toMatchObject({ answerMode: APPROVAL_ANSWER_MODE, callId: 'c1', unresolvedCallIds: ['a', 'b'] });
    expect(APPROVAL_ANSWER_MODE).toBe('approval');
});

it('글 없는 승인만 허가 — 글 답(승인으로 닫혀도)·거절은 실행하지 않는다', async () => {
    request.mockResolvedValueOnce({ decision: 'approved', waitedMs: 1 });
    expect(await ask()).toMatchObject({ decision: 'approved' });
    request.mockResolvedValueOnce({ decision: 'approved', text: '승인합니다', waitedMs: 1 });
    expect(await ask()).toMatchObject({ decision: 'denied' });
    request.mockResolvedValueOnce({ decision: 'rejected', waitedMs: 1 });
    expect(await ask()).toMatchObject({ decision: 'denied' });
});
