/**
 * 승인 정책 "건너뜀"으로 외부 MCP 서버 도구를 숨긴 작업 — 서비스 루프 수준 (2026-12-18).
 *
 * 결함(운영 v1.188.1): 정책 none 은 외부 MCP 도구를 모델 목록에서 빼는데 이유를 알리지 않아, 모델이 없는 도구를
 * bash 로 흉내 내고 최종 답변에서 원인을 "MCP 서버 미연결"로 잘못 설명했다.
 * 수정: 도구 조립이 서버 도구를 숨겼다고 알리면 새 대화의 system 끝에 고정 안내를 한 번 붙인다(재개는 체크포인트 그대로).
 */
const chatCalls: { conversation: { role: string; content?: unknown }[] }[] = [];
const mockChat = jest.fn(async (conversation: { role: string; content?: unknown }[]) => {
    chatCalls.push({ conversation: conversation.map((m) => ({ ...m })) });
    return { role: 'assistant', content: '요청한 도구를 이 작업에서는 쓸 수 없습니다.', metrics: { prompt_tokens: 5, completion_tokens: 0 } };
});
jest.mock('../llm', () => {
    // role-client 가 client.derive({timeout}).chat(...) 로 체이닝하므로 derive 는 self 반환
    const client: Record<string, unknown> = { chat: mockChat };
    client.derive = jest.fn(() => client);
    return { createClient: jest.fn(() => client) };
});
jest.mock('../config/model-roles', () => ({
    ...jest.requireActual('../config/model-roles'),
    getModelForRole: () => 'test-model',
}));
jest.mock('../utils/event-bus', () => ({ emitAgentTaskProgress: jest.fn() }));
jest.mock('../services/PushService', () => ({ getPushService: () => ({ sendPush: jest.fn().mockResolvedValue(undefined) }) }));
jest.mock('../data/models/unified-database', () => ({
    getUnifiedDatabase: () => ({
        getAgentTask: jest.fn().mockResolvedValue({ id: 't1', status: 'pending' }),
        updateAgentTask: jest.fn().mockResolvedValue(undefined),
        addAgentTaskStep: jest.fn().mockResolvedValue(undefined),
        deleteAgentTaskSteps: jest.fn().mockResolvedValue(undefined),
    }),
    // 승인 정책 기록·실행 소유권은 이 시험의 관심이 아니다 — 쿼리가 없는 풀이라 기록은 실패하고 소유권은 fail-open 된다
    getPool: () => ({}),
}));
const toolDef = (name: string) => ({ type: 'function', function: { name, description: name, parameters: {} } });
const listLLMTools = jest.fn();
jest.mock('../runtime-ports/tool-runtime', () => ({
    ...jest.requireActual('../runtime-ports/tool-runtime'),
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
jest.mock('../runtime-ports/skill-runtime', () => ({
    ...jest.requireActual('../runtime-ports/skill-runtime'),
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

import { AgentTaskService } from '../services/AgentTaskService';
import { TaskSandbox } from '../services/task-sandbox/sandbox';
import { getPolicyHiddenMcpToolsNote } from '../prompts/agent-task-prompt';

const create = jest.spyOn(TaskSandbox.prototype, 'create');
jest.spyOn(TaskSandbox.prototype, 'cleanup').mockResolvedValue(undefined);

const NOTE = getPolicyHiddenMcpToolsNote();
const run = (over: Record<string, unknown> = {}) => new AgentTaskService().execute({
    taskId: 't1', userId: 'u1', goal: 'docs 서버의 search 도구로 문서를 찾아 줘', maxTurns: 2, ...over,
} as never);
const systemOf = (i: number): string => String(chatCalls[i].conversation[0].content);
const count = (s: string, sub: string): number => s.split(sub).length - 1;

beforeEach(() => {
    mockChat.mockClear(); chatCalls.length = 0; create.mockReset();
    create.mockResolvedValue(undefined);
    listLLMTools.mockReset();
    listLLMTools.mockResolvedValue([toolDef('web_search'), toolDef('docs::search')]);
});

describe('Agent Task — 정책 "건너뜀"으로 숨긴 외부 MCP 도구 안내', () => {
    it('none + 서버 도구 있음: 새 대화 system 에 안내가 정확히 한 번 들어간다', async () => {
        await run({ approvalPolicy: 'none' });
        expect(chatCalls.length).toBeGreaterThan(0);
        expect(count(systemOf(0), NOTE)).toBe(1);
        expect(systemOf(0)).toContain('작업 환경 (영속 샌드박스)'); // 실행 환경 안내 뒤에 붙는다
    });

    it.each(['high-risk', 'all'] as const)('%s: 숨기지 않으니 안내도 없다', async (approvalPolicy) => {
        await run({ approvalPolicy });
        expect(systemOf(0)).not.toContain(NOTE);
    });

    it('none 이어도 연결된 서버 도구가 없으면 안내하지 않는다 — 범용 실행기만 숨겨진 경우', async () => {
        listLLMTools.mockResolvedValue([toolDef('web_search'), toolDef('mcp_call')]);
        await run({ approvalPolicy: 'none' });
        expect(systemOf(0)).not.toContain(NOTE);
    });

    it('재개는 체크포인트 system 을 그대로 쓴다 — 다시 붙이지 않는다', async () => {
        await run({ approvalPolicy: 'none', resume: { conversation: [{ role: 'system', content: 'OLD SYSTEM' }, { role: 'user', content: '목표' }], fromTurn: 1, fromStep: 3 } });
        expect(systemOf(0).startsWith('OLD SYSTEM')).toBe(true);
        expect(systemOf(0)).not.toContain(NOTE);
    });

    it('샌드박스를 받지 못한 실행에서도 같은 규칙이다', async () => {
        create.mockRejectedValue(new Error('task 샌드박스 생성 실패 (t1): no such image'));
        await run({ approvalPolicy: 'none' });
        expect(systemOf(0)).toContain('실행 환경 없음');
        expect(count(systemOf(0), NOTE)).toBe(1);
    });
});
