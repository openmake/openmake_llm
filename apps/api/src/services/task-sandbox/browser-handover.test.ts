import { BROWSER_CALL, BROWSER_DAEMON } from '../../config/agent-task-browser-web';
import { sendBrowserInput, type HandoverPorts } from './browser-handover';
import { browserInputDeadline, browserInputLimitMs } from './browser-input-deadline';

const user = { epoch: 2, owner_generation: '1', control: 'user' };
const input = { op: 'click', x: 16, y: 16 };
function fixture() {
    /** 행을 잠근 채 데몬 전송을 기다리는 저장소 대역 — 잠금이 풀린 시점을 기록한다 */
    let unlockedAt: number | undefined;
    const withUserInput = jest.fn(async (_taskId: string, _epoch: number, send: (row: unknown) => Promise<unknown>) => {
        try { return await send(user); } finally { unlockedAt = Date.now(); }
    });
    const send = jest.fn()
        .mockResolvedValueOnce({ kind: 'reply', reply: { ok: false, error: 'not_paused' } })
        .mockResolvedValue({ kind: 'reply', reply: { ok: true, idle: true } });
    const ports = { repo: { withUserInput }, send } as unknown as HandoverPorts;
    const run = (deadline?: number) => sendBrowserInput('task', user.epoch, input, ports, deadline === undefined ? {} : { deadline });
    const commands = () => send.mock.calls.map(([, , command]) => command.op);
    return { run, commands, withUserInput, send, unlocked: () => unlockedAt };
}

it('강제 인계의 pause가 누락됐으면 같은 잠금 안에서 멈추고 다시 보낸다', async () => {
    const f = fixture();
    expect(await f.run()).toMatchObject({ ok: true });
    expect(f.commands()).toEqual(['input', 'pause', 'input']);
});

it('사용자 제어인 그 세대가 아니면 데몬에 보내지 않고 conflict', async () => {
    const f = fixture();
    f.withUserInput.mockResolvedValue('conflict');
    expect(await f.run()).toEqual({ kind: 'conflict' });
    expect(f.commands()).toEqual([]);
});

it('데몬에는 응답까지 남은 시간에서 전송 여유를 뺀 만큼만 준다', async () => {
    const f = fixture();
    f.send.mockReset().mockResolvedValue({ kind: 'reply', reply: { ok: true } });
    const deadline = Date.now() + 4000;
    await f.run(deadline);
    const budget = f.send.mock.calls[0][2].budgetMs as number;
    expect(budget).toBeLessThanOrEqual(4000 - BROWSER_CALL.INPUT_REPLY_MARGIN_MS);
    expect(budget).toBeGreaterThan(4000 - BROWSER_CALL.INPUT_REPLY_MARGIN_MS - 500);
});

it('남은 시간이 없으면(주소 검사·잠금 대기에 다 썼으면) 보내지 않고 timeout', async () => {
    const f = fixture();
    expect(await f.run(Date.now() + BROWSER_CALL.INPUT_REPLY_MARGIN_MS - 1)).toMatchObject({ ok: false, body: { error: 'timeout' } });
    expect(f.commands()).toEqual([]);
});

it('데몬이 늦으면 상한에 timeout 으로 답하되, 잠금은 데몬이 답할 때까지 쥔다(반환이 그 뒤에 확정된다)', async () => {
    jest.useFakeTimers();
    try {
        const f = fixture();
        let reply!: () => void;
        f.send.mockReset().mockReturnValue(new Promise((resolve) => { reply = () => resolve({ kind: 'reply', reply: { ok: true } }); }));
        const pending = f.run();
        await jest.advanceTimersByTimeAsync(browserInputLimitMs(input) + BROWSER_CALL.INPUT_REPLY_MARGIN_MS);
        expect(await pending).toMatchObject({ ok: false, body: { error: 'timeout' } });
        expect(f.unlocked()).toBeUndefined();
        reply();
        await jest.advanceTimersByTimeAsync(0);
        expect(f.unlocked()).toBeDefined();
    } finally { jest.useRealTimers(); }
});

it('명령별 상한 — 이동은 이동 상한, 글자 입력은 글자 수만큼 더한다', () => {
    expect(browserInputLimitMs({ op: 'goto', url: 'https://example.com' })).toBe(BROWSER_DAEMON.INPUT_NAV_TIMEOUT_MS);
    expect(browserInputLimitMs({ op: 'back' })).toBe(BROWSER_DAEMON.INPUT_NAV_TIMEOUT_MS);
    expect(browserInputLimitMs({ op: 'type', text: 'abcd' })).toBe(BROWSER_DAEMON.INPUT_TIMEOUT_MS + 4 * BROWSER_DAEMON.INPUT_TYPE_PER_CHAR_MS);
    expect(browserInputDeadline({ op: 'click' }, 1000)).toBe(1000 + BROWSER_DAEMON.INPUT_TIMEOUT_MS + BROWSER_CALL.INPUT_REPLY_MARGIN_MS);
});
