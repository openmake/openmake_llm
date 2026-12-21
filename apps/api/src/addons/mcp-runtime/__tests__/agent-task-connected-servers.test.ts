/**
 * 에이전트 작업에서도 연결된 MCP 서버를 이름 없이 고를 수 있게 — 서비스 루프 수준 (2026-12-21).
 *
 * 결함: 작업 도구는 목표 낱말로 골라(tool-selector) 목표에 서버 이름이 없으면 서버에 닿을 길(메타 도구·서버 도구)이 없었고,
 * 채팅이 싣는 연결된 서버 목록도 작업 system 에는 없었다.
 * 수정: 목록이 실릴 사용자(연결된 서버 ≥ 1)의 작업에만 두 메타 도구를 싣고(`agentTaskIncludeTools`), 그러면 채팅과 같은 훅
 * (`userSystemPromptPart`)이 같은 글을 새 작업 system 의 공통 정적 앞부분 바로 뒤에 싣는다. 정책 none·내부 전용은 메타 도구가 빠져 목록도 없다.
 */
const chatCalls: { system: string; tools: string[] }[] = [];
const mockChat = jest.fn(async (conversation: { role: string; content?: unknown }[], _o?: unknown, _t?: unknown, extra?: { tools?: Array<{ function: { name: string } }> }) => {
    chatCalls.push({ system: String(conversation[0]?.content ?? ''), tools: (extra?.tools ?? []).map((t) => t.function.name) });
    return { role: 'assistant', content: '끝', metrics: { prompt_tokens: 5, completion_tokens: 0 } };
});
jest.mock('../../../llm', () => {
    const client: Record<string, unknown> = { chat: mockChat };
    client.derive = jest.fn(() => client);
    return { createClient: jest.fn(() => client) };
});
jest.mock('../../../config/model-roles', () => ({ ...jest.requireActual('../../../config/model-roles'), getModelForRole: () => 'test-model' }));
jest.mock('../../../utils/event-bus', () => ({ emitAgentTaskProgress: jest.fn() }));
jest.mock('../../../services/PushService', () => ({ getPushService: () => ({ sendPush: jest.fn().mockResolvedValue(undefined) }) }));
jest.mock('../../../data/models/unified-database', () => ({
    getUnifiedDatabase: () => ({
        getAgentTask: jest.fn().mockResolvedValue({ id: 't1', status: 'pending' }),
        updateAgentTask: jest.fn().mockResolvedValue(undefined),
        addAgentTaskStep: jest.fn().mockResolvedValue(undefined),
        deleteAgentTaskSteps: jest.fn().mockResolvedValue(undefined),
    }),
    getPool: () => ({}),
}));
// 기능 훅 게이트(관리자 토글·조직 사용권)는 이 시험의 관심이 아니다 — 허용
jest.mock('../../../services/addon/integration-gate', () => ({ integrationGate: jest.fn(async () => ({ allowed: true })) }));
jest.mock('../../../services/addon/addon-state', () => ({ ...jest.requireActual('../../../services/addon/addon-state'), isAddonEnabledSync: () => true }));
const toolDef = (name: string) => ({ type: 'function', function: { name, description: name, parameters: {} } });
const listLLMTools = jest.fn();
jest.mock('../../../runtime-ports/tool-runtime', () => ({
    ...jest.requireActual('../../../runtime-ports/tool-runtime'),
    getToolRuntime: () => ({
        listLLMTools,
        listTools: jest.fn().mockResolvedValue([]),
        executeTool: jest.fn().mockResolvedValue({ content: [{ type: 'text', text: '결과' }] }),
        getUserToolGroups: () => [],
        normalizeToolCall: (name: string, args: Record<string, unknown>) => ({ name, args }),
        callUserServerTool: jest.fn().mockResolvedValue(null),
        runWithUserInputContext: (_c: unknown, fn: () => unknown) => fn(),
        ensureUserToolsForTask: jest.fn().mockResolvedValue(undefined),
        releaseUserToolsForTask: jest.fn().mockResolvedValue(undefined),
        onUserLogin: jest.fn(), onUserLogout: jest.fn(), onChatStart: jest.fn(), onChatEnd: jest.fn(),
        onServerReady: jest.fn(), shutdown: jest.fn(),
    }),
}));
jest.mock('../../../runtime-ports/skill-runtime', () => ({
    ...jest.requireActual('../../../runtime-ports/skill-runtime'),
    getSkillRuntime: () => ({ buildProceduralSkillBlock: async () => '', proceduralHooks: () => undefined,
        buildManifestPrompt: jest.fn().mockResolvedValue(null),
        getActiveSkillBindings: jest.fn().mockResolvedValue([]),
        getSkillsForAgent: jest.fn().mockResolvedValue([]),
        buildSkillPrompt: jest.fn().mockResolvedValue(''),
        buildSkillPromptForIds: jest.fn().mockResolvedValue(''),
        searchActiveSkills: jest.fn().mockResolvedValue([]),
        applyCatalogToTools: async (tools: unknown) => tools,
        recordUsage: () => { /* no-op */ },
        isOfferEnabled: () => false,
    }),
}));

process.env.TASK_SANDBOX_ENABLED = 'true';
process.env.TASK_SANDBOX_DOCKER_PATH = '/nonexistent/docker'; // 실제 docker 를 부르지 않는다 — 생성·정리는 아래에서 가로챈다
process.env.TASK_SANDBOX_CODE_DIFF_ENABLED = 'false';
process.env.TASK_SANDBOX_CAPACITY_WAIT_MS = '60';
process.env.TASK_SANDBOX_CAPACITY_WAIT_INTERVAL_MS = '10';

import { AgentTaskService } from '../../../services/AgentTaskService';
import { TaskSandbox } from '../../../services/task-sandbox/sandbox';
import { __setChatTurnIntegrationsForTest } from '../../../services/chat-service/turn-integrations';
import { buildAgentTaskSystemParts } from '../../../services/agent-task/skill-block';
import { getPolicyHiddenMcpToolsNote } from '../../../prompts/agent-task-prompt';
import { mcpRuntimeChatIntegration } from '../chat-integration';
import { connectedServersPrompt, setConnectedServerSource } from '../connected-servers';
import { MCP_META_TOOL_NAMES } from '../mcp-meta-tools';
import type { ConnectedServerRow } from '../data/mcp-server-introduction-repository';

const create = jest.spyOn(TaskSandbox.prototype, 'create');
jest.spyOn(TaskSandbox.prototype, 'cleanup').mockResolvedValue(undefined);

const META = [...MCP_META_TOOL_NAMES];
const GOAL = '근로기준법 연차휴가 조문을 찾아 줘'; // 서버 이름 없음 — 목표 낱말로는 서버 도구가 골리지 않는다
const LAW: ConnectedServerRow = {
    id: 's1', name: 'law-mcp', catalogDescription: null, extensionDescription: null, title: null,
    serverDescription: '대한민국 법령 검색', instructionsLine: null, toolNames: [],
};
let rows: ConnectedServerRow[] = [LAW];
const listConnectedServers = jest.fn(async () => ({ rows, total: rows.length }));

const run = (over: Record<string, unknown> = {}) => new AgentTaskService().execute({
    taskId: 't1', userId: 'u1', goal: GOAL, maxTurns: 2, approvalPolicy: 'high-risk', ...over,
} as never);
const count = (s: string, sub: string): number => s.split(sub).length - 1;

beforeEach(() => {
    mockChat.mockClear(); chatCalls.length = 0; create.mockReset(); create.mockResolvedValue(undefined);
    listLLMTools.mockReset();
    // 카탈로그: 내장 + 메타 도구 + 연결된 서버 도구(설명이 목표 낱말과 겹치지 않는다)
    listLLMTools.mockResolvedValue([toolDef('web_search'), ...META.map(toolDef), toolDef('law-mcp::search_law')]);
    rows = [LAW]; listConnectedServers.mockClear();
    setConnectedServerSource({ listConnectedServers });
    __setChatTurnIntegrationsForTest([mcpRuntimeChatIntegration]);
});
afterEach(() => { setConnectedServerSource(null); __setChatTurnIntegrationsForTest(null); });

describe('에이전트 작업 — 연결된 MCP 서버 목록과 메타 도구', () => {
    it('서버가 있는 사용자의 새 작업: 두 메타 도구가 실리고, 채팅과 같은 목록 글이 공통 정적 앞부분 바로 뒤에 한 번 들어간다', async () => {
        await run();
        expect(chatCalls.length).toBeGreaterThan(0);
        const { system, tools } = chatCalls[0];
        expect(tools).toEqual(expect.arrayContaining(META));
        expect(tools).not.toContain('law-mcp::search_law'); // 서버 도구를 직접 펼치지 않는다 — 메타 도구로 조회·호출
        const list = await connectedServersPrompt('u1');
        expect(list).toContain('- law-mcp: 대한민국 법령 검색');
        expect(count(system, list!)).toBe(1);
        const { head } = await buildAgentTaskSystemParts('u1', GOAL, 't1');
        expect(system.startsWith(`${head}\n\n${list}`)).toBe(true); // 목표에 따라 바뀌는 부분·실행 환경 안내 앞
        expect(system.indexOf(list!)).toBeLessThan(system.indexOf('작업 환경 (영속 샌드박스)'));
    });

    it('같은 사용자의 두 작업은 목표가 달라도 목록까지 앞부분이 같다(prefix cache)', async () => {
        await run();
        const second = chatCalls.length; // 두 번째 작업의 첫 모델 호출
        await run({ goal: '이번 분기 매출 보고서를 써 줘' });
        const list = (await connectedServersPrompt('u1'))!;
        const upToList = (s: string) => s.slice(0, s.indexOf(list) + list.length);
        for (const i of [0, second]) expect(count(chatCalls[i].system, list)).toBe(1);
        expect(chatCalls[second].system).not.toBe(chatCalls[0].system); // 목표에 따라 뒤쪽은 다르다
        expect(upToList(chatCalls[second].system)).toBe(upToList(chatCalls[0].system));
    });

    it('연결된 서버가 없으면 메타 도구도 목록도 없다 — add-on 을 끈 상태와 바이트 단위로 같다', async () => {
        rows = [];
        await run();
        const noServers = chatCalls[0];
        chatCalls.length = 0;
        __setChatTurnIntegrationsForTest([]); // add-on 꺼짐
        rows = [LAW];
        await run();
        const addonOff = chatCalls[0];
        expect(noServers.tools).toEqual(addonOff.tools);
        expect(noServers.system).toBe(addonOff.system);
        for (const n of META) expect(addonOff.tools).not.toContain(n);
        expect(addonOff.system).not.toContain('Connected MCP servers');
    });

    it('정책 none: 메타 도구가 빠지므로 목록도 없고, 고정 안내는 종전대로 한 번 — 서로 어긋나지 않는다', async () => {
        await run({ approvalPolicy: 'none' });
        const { system, tools } = chatCalls[0];
        for (const n of META) expect(tools).not.toContain(n);
        expect(system).not.toContain('Connected MCP servers');
        expect(count(system, getPolicyHiddenMcpToolsNote())).toBe(1);
        expect(listConnectedServers).not.toHaveBeenCalled(); // 닿을 수 없으면 조회도 하지 않는다
    });

    it('재개·분기: 체크포인트 system 을 그대로 쓴다(목록을 다시 넣지 않는다) — 도구는 새로 조립한다', async () => {
        await run({ resume: { conversation: [{ role: 'system', content: 'OLD SYSTEM' }, { role: 'user', content: GOAL }], fromTurn: 1, fromStep: 3 } });
        expect(chatCalls[0].system).toBe('OLD SYSTEM');
        expect(chatCalls[0].tools).toEqual(expect.arrayContaining(META));
    });

    it('샌드박스를 받지 못한 실행(degrade)에서도 같은 규칙이다', async () => {
        create.mockRejectedValue(new Error('task 샌드박스 생성 실패 (t1): no such image'));
        await run();
        const { system, tools } = chatCalls[0];
        expect(system).toContain('실행 환경 없음');
        expect(tools).toEqual(expect.arrayContaining(META));
        expect(count(system, (await connectedServersPrompt('u1'))!)).toBe(1);
    });
});

describe('agentTaskIncludeTools 훅', () => {
    const hook = (toolNames: readonly string[]) => mcpRuntimeChatIntegration.agentTaskIncludeTools!({ userId: 'u1', toolNames });

    it('두 메타 도구를 실을 수 있고 목록이 실릴 사용자면 두 도구를 고른다', async () => {
        expect(await hook(['web_search', ...META])).toEqual(META);
    });

    it('연결된 서버가 없으면 고르지 않는다', async () => {
        rows = [];
        expect(await hook(['web_search', ...META])).toEqual([]);
    });

    it('한쪽 메타 도구라도 실을 수 없으면(정책 none·내부 전용) 고르지 않고 조회도 하지 않는다', async () => {
        expect(await hook(['web_search', 'mcp_list_tools'])).toEqual([]);
        expect(await hook(['web_search', 'mcp_call'])).toEqual([]);
        expect(listConnectedServers).not.toHaveBeenCalled();
    });

    it('목록 조회처가 없으면(런타임 부팅 전) 고르지 않는다', async () => {
        setConnectedServerSource(null);
        expect(await hook(['web_search', ...META])).toEqual([]);
    });
});
