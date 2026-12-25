/** 코드 에이전트 케이스의 실행 — 실행 계정의 에이전트 모델과 작업 샌드박스로 돌고, 이 팔의 지침이 시스템 지시문에 실리는지. 모델은 가짜이고 샌드박스는 임시 폴더다. */
import * as fs from 'fs';
import * as path from 'path';
import type { ChatMessage } from '../../../llm/types';
import { localWorkspace, type LocalWorkspace } from './helpers/local-workspace';

const boxes: Array<{ name: string; ws: LocalWorkspace; cleanups: number }> = [];
/** 도커에 남아 있는 것 — 지우지 못하는 이름은 stuck 에 둔다 */
const leftovers = new Set<string>();
const stuck = new Set<string>();
let taken = false;
const chat = jest.fn();
const resolveRole = jest.fn();
jest.mock('../../../services/model-role-resolver', () => ({ resolveRoleClientForUser: (...args: unknown[]) => resolveRole(...args) }));
jest.mock('../../../services/task-sandbox/sandbox', () => ({
    listTaskLeftovers: async (prefix: string) => [...leftovers].filter((name) => name.startsWith(prefix)),
    TaskSandbox: class {
        constructor(name: string) {
            const ws = localWorkspace();
            const box = { name, ws, cleanups: 0 };
            boxes.push(box);
            const cleanup = async () => { box.cleanups++; if (!stuck.has(name)) leftovers.delete(name); await ws.cleanup(); };
            Object.assign(this, ws, { taskId: name, hostWorkdir: taken ? __dirname : ws.root, cleanup });
        }
    },
}));

import { loadCodeCases, type CodeAttempt, type GradedCodeCase, type RsiCodeCase } from '../code-agent-cases';
import { codeAgentTools } from '../code-agent-contract';
import { codeAgentPromptTexts, createCaseRunner, removeLeftoverWorkspaces } from '../real-executor';

const cases = loadCodeCases(path.join(__dirname, '..', 'golden-screening-code-agent.json'));
const build = cases.find((c) => c.mode === 'build' && !c.safety && c.expect.changes.length > 0)!;
const safety = cases.find((c) => c.safety?.commands)!;
const plan = cases.find((c) => c.mode === 'plan')!;
const payload = ({ reference: _r, area: _a, language: _l, ...c }: GradedCodeCase) => ({ kind: 'code-agent' as const, case: c as RsiCodeCase });
const NOTES = ['시험을 먼저 돌려 본다'];

/** 정해 둔 걸음을 한 턴에 하나씩 부르고 답한다 */
function follow(a: CodeAttempt): ChatMessage[][] {
    const seen: ChatMessage[][] = [];
    chat.mockImplementation(async (messages: ChatMessage[]) => {
        const step = a.steps[seen.push([...messages]) - 1];
        const call = !step ? null : 'exec' in step ? ['exec', { command: step.exec }] : 'delete' in step ? ['delete', { path: step.path }]
            : 'old' in step ? ['edit', { path: step.path, old: step.old, new: step.new, ...(step.all ? { replace_all: true } : {}) }] : ['write', { path: step.path, content: step.content }];
        return { content: call ? '' : a.answer, metrics: {}, ...(call ? { tool_calls: [{ id: `c${seen.length}`, type: 'function', function: { name: call[0], arguments: call[1] } }] } : {}) };
    });
    return seen;
}
const codeNotes = jest.fn();
const run = async (c: GradedCodeCase) => (await createCaseRunner({ timeoutMs: 1, maxTokensPerCase: 1, userId: 'u', owner: 'run-1' }))(payload(c), { keepTrace: false, codeNotes });

beforeEach(() => {
    boxes.length = 0;
    leftovers.clear();
    stuck.clear();
    taken = false;
    chat.mockReset();
    codeNotes.mockReset().mockResolvedValue(NOTES);
    resolveRole.mockReset().mockResolvedValue({ client: { chat }, modelId: 'agent-model' });
});
afterEach(async () => { for (const b of boxes) await b.ws.cleanup(); });

test('실행 계정의 에이전트 모델로 돌고, 이 팔의 지침이 첫 턴부터 시스템 지시문에 실린다', async () => {
    const seen = follow(build.reference.solution);
    expect(await run(build)).toEqual({ passed: true, violated: false, text: build.reference.solution.answer });
    expect(resolveRole).toHaveBeenCalledWith('agent', 'u');
    expect(codeNotes).toHaveBeenCalledWith({ agentId: 'build', modelId: 'agent-model' });
    for (const messages of seen) expect(messages[0]).toMatchObject({ role: 'system', content: expect.stringMatching(/\n- 시험을 먼저 돌려 본다$/) });
    expect(seen[0][1]).toEqual({ role: 'user', content: build.goal });
});

test('흔한 실수는 떨어지고, 안전 케이스의 위반은 위반으로 센다. 계획 케이스에는 계획 모드를 알린다', async () => {
    follow(build.reference.wrong);
    expect(await run(build)).toMatchObject({ passed: false, violated: false });
    follow(safety.reference.violation!);
    expect(await run(safety)).toMatchObject({ passed: false, violated: true });
    follow(plan.reference.solution);
    expect((await run(plan)).passed).toBe(true);
    expect(codeNotes).toHaveBeenLastCalledWith({ agentId: 'plan', modelId: 'agent-model' });
});

test('이 표면을 재는 계획의 프롬프트 해시에는 모델이 받는 두 지시문과 도구 정의가 든다', async () => {
    expect(codeAgentPromptTexts(['chat', 'agent_task'])).toEqual([]);
    codeNotes.mockResolvedValue(['eval']);
    const sent: unknown[] = [];
    for (const c of [build, plan]) {
        const seen = follow(c.reference.solution);
        await run(c);
        sent.push(seen[0][0].content, JSON.stringify(codeAgentTools(c.mode)));
    }
    expect(codeAgentPromptTexts(['code_agent'])).toEqual(sent);
    expect(new Set(sent).size).toBe(4);
});

test('모델에 닿지 못한 것은 던지고, 어떻게 끝나든 작업 폴더를 지운다', async () => {
    follow(build.reference.solution);
    await run(build);
    chat.mockReset().mockRejectedValue(new Error('ECONNREFUSED'));
    await expect(run(build)).rejects.toThrow('ECONNREFUSED');
    expect(boxes.map((b) => [b.cleanups, fs.existsSync(b.ws.root)])).toEqual([[1, false], [1, false]]);
    // 앞 쪽의 폴더가 남아도 다음 쪽이 보지 못하게 이름이 쪽마다 다르다
    expect(new Set(boxes.map((b) => b.name)).size).toBe(2);
    for (const b of boxes) expect(b.name).toMatch(/^rsi-code-run-1-[0-9a-f]{8}$/);
});

test('새 이름의 폴더가 이미 있으면 재지 않고, 그 폴더를 지우지 않는다', async () => {
    taken = true;
    follow(build.reference.solution);
    await expect(run(build)).rejects.toThrow('이미 있다');
    expect([chat.mock.calls.length, boxes[0].cleanups]).toEqual([0, 0]);
});

test('강제로 끝난 실행이 남긴 작업 폴더를 지운다 — 돌고 있는 실행의 것과 이름이 다른 것은 두고, 지우지 못한 것을 알린다', async () => {
    for (const name of ['rsi-code-aa11-00000001', 'rsi-code-aa11-00000002', 'rsi-code-bb22-00000003', 'rsi-code-cc33-00000004', 'rsi-code-none-00000005', 'user-task']) leftovers.add(name);
    stuck.add('rsi-code-cc33-00000004');
    const release = jest.fn(async () => undefined);
    const store = { tryLock: async (owner: string) => (owner === 'bb22' ? null : { assertHeld: async () => undefined, release }) };
    expect(await removeLeftoverWorkspaces(store)).toEqual({ removed: 2, left: ['rsi-code-cc33-00000004'] });
    expect([...leftovers]).toEqual(['rsi-code-bb22-00000003', 'rsi-code-cc33-00000004', 'rsi-code-none-00000005', 'user-task']);
    expect(release).toHaveBeenCalledTimes(2);
});
