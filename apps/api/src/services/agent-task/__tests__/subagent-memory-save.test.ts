/**
 * 하위 에이전트는 전역 메모리에 쓰는 도구(memory_save)를 받지 않는다 — 원래부터 있던 구조를 고정하는 시험이다(메모리 격리를 고친 커밋을 되돌려도 통과한다).
 * 이 도구는 작업 런타임이 싣는 것이라 호스트 도구 목록에 없고, 하위 에이전트는 호스트 도구 가운데 허용 목록에 적힌 것만 받는다.
 * 그래서 메모리 격리 작업(프로젝트 대화에서 맡긴 것)은 하위 에이전트 쪽을 따로 막지 않는다. 도구가 호스트 목록에 들어가면 여기서 실패하고, 그때는 막아야 한다.
 */
jest.mock('../../../agents/keyword-router', () => ({ routeToAgent: async () => ({ primaryAgent: 'general' }) }));
jest.mock('../../../agents/system-prompt', () => ({ getAgentSystemMessage: async () => ({ prompt: 'persona' }) }));
const runSubagent = jest.fn(async (_p: { tools: Array<{ function: { name: string } }> }) => '결과');
jest.mock('../subagent', () => ({ ...jest.requireActual('../subagent'), runSubagent: (p: never) => runSubagent(p) }));
jest.mock('../../../data/repositories/agent-task-subagent-step-repository', () => ({
    AgentTaskSubagentStepRepository: jest.fn(() => ({ loadCheckpoint: async () => null, deleteCheckpoint: async () => undefined, add: async () => undefined })),
}));
jest.mock('../../../data/models/unified-database', () => ({ getUnifiedDatabase: () => ({ getPool: () => ({}) }), getPool: () => ({}) }));

import { MEMORY_SAVE_TOOL_NAME } from '../../../config/agent-task-skill-memory';
import { getBuiltInTools } from '../../../tools/builtin-tools';
import { buildTaskSpawnFn } from '../../agent-spawn/spawn-agents';
import { buildDelegateFn } from '../delegate';

const hostTools = getBuiltInTools().map((t) => ({ type: 'function', function: { name: t.tool.name, description: '', parameters: { type: 'object', properties: {} } } }));
const params = {
    client: {} as never, userId: 'u1', taskId: 't1', userCtx: { userId: 'u1' } as never, mcpTools: hostTools as never, signal: new AbortController().signal,
    // 운영자가 하위 에이전트의 허용 목록에 이름을 적었더라도
    sandboxCfg: { extraTools: ['web_search', MEMORY_SAVE_TOOL_NAME], approvalPolicy: 'none', approvalTimeoutMs: 0 } as never,
    onTokens: () => undefined, onPausedMs: () => undefined,
};
const given = () => runSubagent.mock.calls.at(-1)![0].tools.map((t) => t.function.name);

beforeEach(() => { runSubagent.mockClear(); });

it('delegate 의 하위 에이전트는 허용 목록에 적혀 있어도 받지 않는다', async () => {
    await buildDelegateFn(params)('휴가 규정을 찾아 표로 정리하기');
    expect(given()).toEqual(['web_search']);
});

it('spawn_agents 의 하위 에이전트는 허용 목록에 적혀 있어도 받지 않는다', async () => {
    await buildTaskSpawnFn(params)({ tasks: [{ prompt: '휴가 규정을 찾아 표로 정리하기' }] });
    expect(given()).toEqual(['web_search']);
});
