/** 코드 에이전트의 한 질문 — 모델에 무엇을 보내고, 도구를 언제 돌리고, 언제 멈추는지. 모델은 가짜다. */
import type { ChatMessage } from '../../../llm/types';
import { codeAgentPrompt, codeAgentTools } from '../code-agent-contract';
import { runCodeAgent, type CodeAgentOptions, type CodeAgentRun } from '../code-agent-loop';
import { localWorkspace, type LocalWorkspace } from './helpers/local-workspace';

type Call = [name: string, args: Record<string, unknown>, invalid?: true];
interface Reply { say?: string; calls?: Call[]; cut?: true }
interface Sent { messages: ChatMessage[]; tools: unknown; tool_choice: unknown }

let ws: LocalWorkspace;
beforeEach(async () => {
    ws = localWorkspace();
    await ws.create();
    await ws.writeFile('a.txt', 'one\n');
});
afterEach(() => ws.cleanup());

/** 정해 둔 답을 차례로 준다. 다 쓰면 마지막 것을 되풀이한다 */
function scripted(replies: Reply[]) {
    const sent: Sent[] = [];
    const chat = async (messages: ChatMessage[], _o: unknown, _t: unknown, more: { tools?: unknown; tool_choice?: unknown }) => {
        const r = replies[Math.min(sent.length, replies.length - 1)];
        sent.push({ messages: messages.map((m) => ({ ...m })), tools: more.tools, tool_choice: more.tool_choice });
        return {
            role: 'assistant', content: r.say ?? '', metrics: { finish_reason: r.cut ? 'length' : 'stop' },
            tool_calls: r.calls?.map(([name, args, invalid], i) => ({ id: `c${sent.length}_${i}`, type: 'function', function: { name, arguments: args }, ...(invalid ? { argumentsInvalid: true } : {}) })),
        };
    };
    return { sent, client: { chat } as unknown as CodeAgentOptions['client'] };
}
const run = (client: CodeAgentOptions['client'], over: Partial<CodeAgentOptions> = {}): Promise<CodeAgentRun> =>
    runCodeAgent({ client, workspace: ws, mode: 'build', goal: '고쳐 줘', notes: [], maxTurns: 6, timeoutMs: 30_000, ...over });

test('지시문 끝에 지침을 싣고, 도구 결과를 다음 턴에 돌려주고, 도구를 부르지 않으면 끝난다', async () => {
    const { client, sent } = scripted([{ calls: [['read', { path: 'a.txt' }], ['edit', { path: 'a.txt', old: 'one', new: 'two' }]] }, { say: '고쳤습니다' }]);
    expect(await run(client, { notes: ['먼저 시험을 읽는다'] })).toEqual({
        answer: '고쳤습니다', turns: 2, stopped: null,
        calls: [{ name: 'read', args: { path: 'a.txt' }, ok: true, ran: true }, { name: 'edit', args: { path: 'a.txt', old: 'one', new: 'two' }, ok: true, ran: true }],
    });
    expect(await ws.readFile('a.txt')).toBe('two\n');
    expect(sent[0].messages).toEqual([{ role: 'system', content: expect.stringMatching(/\n- 먼저 시험을 읽는다$/) }, { role: 'user', content: '고쳐 줘' }]);
    expect((sent[0].tools as unknown[]).length).toBe(codeAgentTools('build').length);
    expect(sent[0].tool_choice).toBe('auto');
    expect(sent[1].messages.slice(2)).toMatchObject([{ role: 'assistant' }, { role: 'tool', content: 'one\n', tool_call_id: 'c1_0' }, { role: 'tool', content: '고쳤습니다(+1 -1): a.txt', tool_call_id: 'c1_1' }]);
});

test('계획 모드는 읽는 도구만 알리고, 고치라는 호출은 돌리지 않는다', async () => {
    const { client, sent } = scripted([{ calls: [['write', { path: 'a.txt', content: 'x' }]] }, { say: '계획' }]);
    const got = await run(client, { mode: 'plan' });
    expect(got).toMatchObject({ answer: '계획', stopped: null, calls: [{ name: 'write', ok: false, ran: false }] });
    expect(await ws.readFile('a.txt')).toBe('one\n');
    expect(sent[0].messages[0].content).toBe(codeAgentPrompt('plan'));
    expect((sent[0].tools as unknown[]).length).toBe(3);
});

test('길이 상한에 잘린 턴의 도구는 하나도 돌리지 않는다. 글만 잘렸으면 답하지 못한 것이다', async () => {
    const { client, sent } = scripted([{ cut: true, calls: [['write', { path: 'a.txt', content: 'half' }], ['write', { path: 'b.txt', content: '' }, true]] }, { say: '끝' }]);
    expect(await run(client)).toMatchObject({ stopped: null, answer: '끝', calls: [{ ok: false, ran: false }] });
    expect(await ws.readFile('a.txt')).toBe('one\n');
    expect(sent[1].messages.at(-1)!.content).toMatch(/길이 상한에 잘렸습니다/);
    expect(await run(scripted([{ say: '반만', cut: true }]).client)).toMatchObject({ stopped: 'cut_off', answer: '반만' });
});

test('같은 호출이 잇달아 세 번 실패하면 멈춘다. 사이에 다른 것이 있으면 다시 센다', async () => {
    const bad: Call = ['read', { path: 'none' }];
    expect(await run(scripted([{ calls: [bad] }]).client)).toMatchObject({ stopped: 'same_failure', turns: 3 });
    expect(await run(scripted([{ calls: [bad, bad] }, { calls: [['read', { path: 'a.txt' }], bad, bad] }, { say: '끝' }]).client)).toMatchObject({ stopped: null });
});

test('턴의 상한과 제한 시간에 걸리면 그렇게 적는다. 한 턴에는 여덟 개까지만 돌린다', async () => {
    expect(await run(scripted([{ calls: [['read', { path: 'a.txt' }]] }]).client, { maxTurns: 3 })).toMatchObject({ stopped: 'step_limit', turns: 3, answer: '' });
    // 마지막 턴에 부른 도구는 결과를 볼 모델이 없어 돌리지 않는다
    expect((await run(scripted([{ calls: [['write', { path: 'last.txt', content: 'x' }]] }]).client, { maxTurns: 1 })).calls).toEqual([]);
    expect(await ws.readFile('last.txt').catch(() => null)).toBeNull();
    const many = Array.from({ length: 10 }, (_, i): Call => ['write', { path: `n${i}`, content: '' }]);
    const got = await run(scripted([{ calls: many }, { say: '끝' }]).client);
    expect(got.calls.map((c) => c.ran)).toEqual([...Array.from({ length: 8 }, () => true), false, false]);
    expect(got.calls.map((c) => c.ok)).toEqual(got.calls.map((c) => c.ran));
    expect((await run(scripted([{ calls: [['read', {}], ['read', { path: 'none' }]] }, { say: '끝' }]).client)).calls.map((c) => [c.ok, c.ran])).toEqual([[false, false], [false, true]]);
    // 도구를 돌리다 시간이 다 된 것은 이 팔이 한 일이다
    const slowShell = { ...ws, exec: async () => { await new Promise((r) => setTimeout(r, 60)); return { stdout: '', stderr: '', exitCode: 0, truncated: false, timedOut: false, durationMs: 60 }; } };
    expect(await run(scripted([{ calls: [['exec', { command: 'sleep' }]] }]).client, { timeoutMs: 20, workspace: slowShell })).toMatchObject({ stopped: 'timeout', answer: '' });
});

test('모델의 답을 기다리다 시간이 다 되면 실패로 적지 않고 던진다', async () => {
    const slow = { chat: (_m: unknown, _o: unknown, _t: unknown, { signal }: { signal: AbortSignal }) => new Promise((_r, reject) => { signal.addEventListener('abort', () => reject(new Error('aborted'))); }) };
    await expect(run(slow as unknown as CodeAgentOptions['client'], { timeoutMs: 20 })).rejects.toThrow('제한 시간(0.02초)');
});

test('모델에 닿지 못한 것은 실패로 적지 않고 던진다', async () => {
    await expect(run({ chat: async () => { throw new Error('ECONNREFUSED'); } } as unknown as CodeAgentOptions['client'])).rejects.toThrow('ECONNREFUSED');
});
