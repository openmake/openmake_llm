import { sendBrowserInput, type HandoverPorts } from './browser-handover';

const user = { epoch: 2, owner_generation: '1', control: 'user' };
const agent = { ...user, control: 'agent' };
const input = { op: 'click', x: 16, y: 16 };
function fixture() {
    const touchUserInput = jest.fn().mockResolvedValue(user);
    const getSession = jest.fn().mockResolvedValue(user);
    const send = jest.fn()
        .mockResolvedValueOnce({ kind: 'reply', reply: { ok: false, error: 'not_paused' } })
        .mockResolvedValue({ kind: 'reply', reply: { ok: true, idle: true } });
    const ports = { repo: { touchUserInput, getSession }, send } as unknown as HandoverPorts;
    const run = () => sendBrowserInput('task', user.epoch, input, ports);
    const commands = () => send.mock.calls.map(([, , command]) => command.op);
    return { run, commands, touchUserInput, getSession, send };
}

it('강제 인계의 pause가 누락됐으면 같은 사용자 세대에서만 재시도한다', async () => {
    const f = fixture();
    expect(await f.run()).toMatchObject({ ok: true });
    expect(f.commands()).toEqual(['input', 'pause', 'input']);
});

it('첫 입력이 거절되는 동안 반환됐으면 다시 멈추지 않는다', async () => {
    const f = fixture();
    f.getSession.mockResolvedValue(agent);
    expect(await f.run()).toEqual({ kind: 'conflict' });
    expect(f.commands()).toEqual(['input']);
});

it('pause가 반환보다 늦게 닿았으면 풀고 입력은 버린다', async () => {
    const f = fixture();
    f.getSession.mockResolvedValueOnce(user).mockResolvedValue(agent);
    expect(await f.run()).toEqual({ kind: 'conflict' });
    expect(f.commands()).toEqual(['input', 'pause', 'resume']);
});

it('입력 시각 저장이 늦어도 시간 안에 응답하고 뒤늦게 클릭하지 않는다', async () => {
    jest.useFakeTimers();
    try {
        const f = fixture();
        let finish!: () => void;
        f.touchUserInput.mockReturnValue(new Promise((resolve) => { finish = () => resolve(user); }));
        const pending = f.run();
        await jest.advanceTimersByTimeAsync(120_000);
        finish();
        expect(await pending).toMatchObject({ ok: false, body: { error: 'timeout' } });
        expect(f.commands()).toEqual([]);
    } finally { jest.useRealTimers(); }
});
