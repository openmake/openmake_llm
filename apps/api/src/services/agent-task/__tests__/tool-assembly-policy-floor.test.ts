/**
 * 정책 none 의 정적 금지 도구 노출 제외(#1470) — 인자와 무관하게 floorDeniedUnderPolicy('none', name, {}) 가 거절하는
 * 외부 MCP 도구(server::tool·mcp_call)만 모델 목록에서 뺀다. memory_save·사이트 쓰기 같은 "묻는" 예외와
 * 인자에 따라 갈리는 file_ops·str_replace_editor, 읽기·제어 도구는 남는다. 실행 시점 방어는 그대로다.
 * 결과를 쓰려면 다른 도구가 필요하다고 선언된 도구(toolRequires)는 그 도구가 모두 같은 판정으로 막히면 함께 빠진다.
 */
// add-on 기여 대역 — 실제 mcp-runtime 선언(목록 조회 → 실행기)과 같은 모양에 일반 규칙을 보는 이름을 더했다.
jest.mock('../../../addon-host/contributions', () => ({
    ...jest.requireActual('../../../addon-host/contributions'),
    contributedToolRequires: () => ({
        mcp_list_tools: ['mcp_call'],
        srv_lister: ['srv::create_item', 'srv::search_docs'],
        mixed_lister: ['srv::create_item', 'web_search'],
        absent_lister: ['not_in_catalog'],
    }),
}));
jest.mock('../../../runtime-ports/skill-runtime', () => ({
    LOAD_SKILL_TOOL_NAME: 'load_skill',
    getSkillRuntime: () => ({ applyCatalogToTools: async (tools: unknown[]) => tools }),
}));
jest.mock('../tool-selector', () => ({ selectRelevantTools: (_g: string, all: Array<{ function: { name: string } }>, o: { exclude: Set<string> }) => all.filter((t) => !o.exclude.has(t.function.name)) }));
jest.mock('../tool-selector-embedding', () => ({ selectRelevantToolsEmbedding: async () => [] }));
jest.mock('../../../config/runtime-limits', () => {
    const actual = jest.requireActual('../../../config/runtime-limits');
    return { ...actual, AGENT_TASK_LIMITS: { ...actual.AGENT_TASK_LIMITS, DYNAMIC_TOOLS_BUDGET: 40, DYNAMIC_TOOLS_MODE: 'keyword' } };
});
jest.mock('../../../security/security-audit', () => ({ auditSecurityEvent: jest.fn(async () => undefined) }));
jest.mock('../../../data/models/unified-database', () => ({ getPool: () => ({}) }));

import { assembleAgentTools } from '../tool-assembly';
import { ApprovalRegistry, requiresApproval } from '../../task-sandbox/approval-gate';
import { floorDeniedUnderPolicy } from '../../task-sandbox/approval-floor';
import type { ToolDefinition } from '../../../llm/types';
import type { TaskRuntime } from '../../task-sandbox/runtime';
import type { TaskSandboxApprovalPolicy, TaskSandboxConfig } from '../../../config/task-sandbox';

const tool = (name: string): ToolDefinition => ({ type: 'function', function: { name, description: name, parameters: { type: 'object', properties: {} } } }) as ToolDefinition;
const catalog = [tool('web_search'), tool('srv::create_item'), tool('srv::search_docs'), tool('mcp_call'), tool('mcp_list_tools'), tool('load_skill'), tool('ask_human')];
const runtime = { getLLMTools: () => ['bash', 'file_ops', 'str_replace_editor', 'memory_save', 'browser', 'plan_update'].map(tool) } as unknown as TaskRuntime;
const cfg = (approvalPolicy: TaskSandboxApprovalPolicy, o: { enabled?: boolean; internalOnly?: boolean } = {}) =>
    ({ enabled: o.enabled ?? true, extraTools: ['web_search', 'srv::create_item'], internalOnly: o.internalOnly ?? false, approvalPolicy }) as unknown as TaskSandboxConfig;
const names = (r: { tools: ToolDefinition[] }) => r.tools.map((t) => t.function.name).sort();
const DENIED = ['mcp_call', 'srv::create_item', 'srv::search_docs'];

describe('assembleAgentTools — 정책 none 정적 금지 도구', () => {
    it('샌드박스 ON: none 이면 외부 MCP 도구가 정적·동적 어느 경로로도 보이지 않는다', async () => {
        const r = await assembleAgentTools({ mcpTools: catalog, taskRuntime: runtime, sandboxCfg: cfg('none'), goal: 'g' });
        // mcp_list_tools 는 결과를 쓸 mcp_call 이 막혀 함께 빠진다
        expect(names(r)).toEqual(['ask_human', 'bash', 'browser', 'file_ops', 'load_skill', 'memory_save', 'plan_update', 'str_replace_editor', 'web_search']);
        for (const n of [...DENIED, 'mcp_list_tools']) expect(r.extraToolNames.has(n)).toBe(false);
    });

    it.each(['high-risk', 'all'] as const)('샌드박스 ON: %s 는 외부 MCP 도구를 그대로 노출한다', async (policy) => {
        const r = await assembleAgentTools({ mcpTools: catalog, taskRuntime: runtime, sandboxCfg: cfg(policy), goal: 'g' });
        expect(names(r)).toEqual(expect.arrayContaining(DENIED));
    });

    it('샌드박스 degrade(활성인데 실행 환경 없음): none 이면 화이트리스트의 외부 MCP 도구도 뺀다', async () => {
        const r = await assembleAgentTools({ mcpTools: catalog, taskRuntime: null, sandboxCfg: cfg('none'), goal: 'g' });
        expect(names(r)).toEqual(['web_search']);
        expect([...r.extraToolNames]).toEqual(['web_search']);
    });

    it('샌드박스 OFF(legacy): none 이면 외부 MCP 도구만 빠지고 나머지 카탈로그는 남는다', async () => {
        const r = await assembleAgentTools({ mcpTools: catalog, taskRuntime: null, sandboxCfg: cfg('none', { enabled: false }), goal: 'g' });
        expect(names(r)).toEqual(['ask_human', 'load_skill', 'web_search']);
        expect([...r.extraToolNames].sort()).toEqual(names(r));
    });

    it('샌드박스 OFF(legacy): high-risk 는 카탈로그 전체를 노출한다', async () => {
        const r = await assembleAgentTools({ mcpTools: catalog, taskRuntime: null, sandboxCfg: cfg('high-risk', { enabled: false }), goal: 'g' });
        expect(names(r)).toEqual(catalog.map((t) => t.function.name).sort());
    });

    it('내부 전용 + none: 두 필터가 함께 적용되고 내부 전용 감사 목록은 종전과 같다', async () => {
        const r = await assembleAgentTools({ mcpTools: catalog, taskRuntime: runtime, sandboxCfg: cfg('none', { internalOnly: true }), goal: 'g' });
        for (const n of DENIED) expect(names(r)).not.toContain(n);
        expect(names(r)).toContain('memory_save');
        expect(r.removedForInternalOnly).toEqual(expect.arrayContaining(['srv::create_item', 'mcp_call']));
    });

    it('목록에서 빠진 외부 MCP 도구를 직접 호출해도 실행 시점 게이트가 거절한다', async () => {
        const r = await new ApprovalRegistry().request(
            { taskId: 't1', userId: 'u1', toolName: 'srv::create_item', args: {} },
            { timeoutMs: 1000, policy: 'none' },
        );
        expect(r).toMatchObject({ decision: 'rejected', reason: 'policy_floor' });
    });
});

describe('assembleAgentTools — 결과를 쓰려면 다른 도구가 필요한 도구(toolRequires)', () => {
    const listers = ['mcp_list_tools', 'mcp_call', 'mcp_list_resources', 'mcp_read_resource', 'mcp_get_prompt',
        'srv::create_item', 'srv::search_docs', 'srv_lister', 'mixed_lister', 'absent_lister', 'web_search'].map(tool);
    const legacy = (policy: TaskSandboxApprovalPolicy, mcpTools = listers) =>
        assembleAgentTools({ mcpTools, taskRuntime: null, sandboxCfg: cfg(policy, { enabled: false }), goal: 'g' });

    it('none: 필요 도구가 모두 막힌 도구는 빠지고, 하나라도 열렸거나 선언이 없는 도구는 남는다', async () => {
        // mcp_list_tools(→ mcp_call)·srv_lister(→ srv:: 둘) 는 빠진다. mixed_lister 는 web_search 가 열려 남고,
        // resources·prompts 메타 도구와 web_search 는 선언이 없어 영향이 없다.
        expect(names(await legacy('none'))).toEqual(['absent_lister', 'mcp_get_prompt', 'mcp_list_resources', 'mcp_read_resource', 'mixed_lister', 'web_search']);
    });

    it.each(['high-risk', 'all'] as const)('%s: 바닥 거절이 없으니 선언된 도구도 그대로 노출한다', async (policy) => {
        expect(names(await legacy(policy))).toEqual(listers.map((t) => t.function.name).sort());
    });

    it('판정은 이름으로 한다 — 필요 도구가 카탈로그에 없어도 막힌 이름이면 빼고, 막히지 않은 이름이면 남긴다', async () => {
        // mcp_call 은 카탈로그에 없지만 정책 none 에서 막히는 이름이다 / not_in_catalog 는 없지만 막히지 않는다
        expect(names(await legacy('none', ['mcp_list_tools', 'absent_lister', 'web_search'].map(tool)))).toEqual(['absent_lister', 'web_search']);
    });

    it('샌드박스 ON: 화이트리스트에 있어도 빠지고 호스트 실행 목록(extraToolNames)에도 남지 않는다', async () => {
        const sandboxCfg = { ...cfg('none'), extraTools: ['web_search', 'mcp_list_tools'] } as TaskSandboxConfig;
        const r = await assembleAgentTools({ mcpTools: listers, taskRuntime: runtime, sandboxCfg, goal: 'g' });
        expect(names(r)).not.toContain('mcp_list_tools');
        expect(r.extraToolNames.has('mcp_list_tools')).toBe(false);
        expect(names(r)).toEqual(expect.arrayContaining(['mcp_list_resources', 'mcp_read_resource', 'mcp_get_prompt', 'web_search']));
    });

    it('목록에서만 뺀다 — 이름으로 불러도 실행 게이트는 막지 않는다(읽기 전용이라 바닥이 아니다)', () => {
        expect(floorDeniedUnderPolicy('none', 'mcp_list_tools', {})).toBeNull();
        expect(requiresApproval('none', 'mcp_list_tools', {})).toBe(false);
    });
});

describe('assembleAgentTools — 정책으로 외부 서버 도구를 숨겼는가(serverToolsHiddenByPolicy)', () => {
    // 사용자에게 연결된 서버 도구가 없을 때의 카탈로그 — 범용 실행기와 그 조회 도구만 숨겨진다
    const noServerTools = [tool('web_search'), tool('mcp_call'), tool('mcp_list_tools'), tool('ask_human')];
    const assemble = (policy: TaskSandboxApprovalPolicy, mcpTools: ToolDefinition[], o: { runtime?: TaskRuntime | null; enabled?: boolean; internalOnly?: boolean } = {}) =>
        assembleAgentTools({ mcpTools, taskRuntime: o.runtime === undefined ? runtime : o.runtime, sandboxCfg: cfg(policy, o), goal: 'g' });

    it.each([
        ['샌드박스 ON', {}],
        ['샌드박스 degrade', { runtime: null }],
        ['샌드박스 OFF(legacy)', { runtime: null, enabled: false }],
    ] as const)('none + server::tool 을 숨김 → true (%s)', async (_label, o) => {
        expect((await assemble('none', catalog, o)).serverToolsHiddenByPolicy).toBe(true);
    });

    it('none 이어도 숨긴 것이 범용 실행기·조회 도구뿐이면 false — 쓸 서버 도구가 없다', async () => {
        const r = await assemble('none', noServerTools, { runtime: null, enabled: false });
        expect(names(r)).not.toContain('mcp_call'); // 숨기기는 그대로 일어난다
        expect(names(r)).not.toContain('mcp_list_tools');
        expect(r.serverToolsHiddenByPolicy).toBe(false);
    });

    it.each(['high-risk', 'all'] as const)('%s 는 아무것도 숨기지 않으니 false', async (policy) => {
        expect((await assemble(policy, catalog)).serverToolsHiddenByPolicy).toBe(false);
        expect((await assemble(policy, catalog, { runtime: null, enabled: false })).serverToolsHiddenByPolicy).toBe(false);
    });

    it('내부 전용이 먼저 뺀 서버 도구는 정책 때문이 아니므로 false — 정책을 바꿔도 쓸 수 없다', async () => {
        const r = await assemble('none', catalog, { internalOnly: true });
        expect(r.removedForInternalOnly).toEqual(expect.arrayContaining(['srv::create_item']));
        expect(r.serverToolsHiddenByPolicy).toBe(false);
    });
});

describe('assembleAgentTools — APPROVAL_FLOOR 설정 존중', () => {
    it('third_party_tool 이 바닥에 없으면 none 에서도 외부 MCP 도구를 숨기지 않는다', async () => {
        const prev = process.env.AGENT_TASK_APPROVAL_FLOOR;
        process.env.AGENT_TASK_APPROVAL_FLOOR = 'memory_write';
        try {
            let assemble!: typeof assembleAgentTools;
            jest.isolateModules(() => { assemble = (jest.requireActual('../tool-assembly') as typeof import('../tool-assembly')).assembleAgentTools; });
            const r = await assemble({ mcpTools: catalog, taskRuntime: null, sandboxCfg: cfg('none', { enabled: false }), goal: 'g' });
            expect(names(r)).toEqual(catalog.map((t) => t.function.name).sort());
        } finally {
            if (prev === undefined) delete process.env.AGENT_TASK_APPROVAL_FLOOR; else process.env.AGENT_TASK_APPROVAL_FLOOR = prev;
        }
    });
});
