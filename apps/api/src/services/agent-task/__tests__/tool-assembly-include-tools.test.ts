/**
 * 도구 조립의 포함 도구(includeTools — add-on 훅이 사용자 상태로 고른 소수) (2026-12-21).
 *
 * 결함: 샌드박스 작업 도구는 목표 낱말로 고른다 — 목표에 서버 이름이 없으면 사용자 MCP 서버에 닿을 길(메타 도구·서버 도구)이 없었다.
 * 수정: 조립이 실을 수 있는 카탈로그(내부 전용·정책 바닥을 거른 뒤)의 이름을 훅에 주고, 고른 도구를 정적 도구처럼 싣는다
 * (동적 예산에서 빼서 총량 그대로, 호스트 실행 도구로 승인 게이트 대상). 내부 전용·정책 none 에서 빠진 도구는 골라도 실리지 않는다.
 */
jest.mock('../../../addon-host/contributions', () => ({
    ...jest.requireActual('../../../addon-host/contributions'),
    contributedToolRequires: () => ({ mcp_list_tools: ['mcp_call'] }),
}));
jest.mock('../../../runtime-ports/skill-runtime', () => ({
    LOAD_SKILL_TOOL_NAME: 'load_skill',
    getSkillRuntime: () => ({ applyCatalogToTools: async (tools: unknown[]) => tools }),
}));
const selectCalls: Array<{ budget: number; exclude: Set<string> }> = [];
jest.mock('../tool-selector', () => ({
    // 남은 예산만큼 카탈로그 앞에서 고른다 — 예산·제외 목록을 기록한다
    selectRelevantTools: (_g: string, all: Array<{ function: { name: string } }>, o: { budget: number; exclude: Set<string> }) => {
        selectCalls.push({ budget: o.budget, exclude: new Set(o.exclude) });
        return all.filter((t) => !o.exclude.has(t.function.name)).slice(0, Math.max(0, o.budget));
    },
}));
jest.mock('../tool-selector-embedding', () => ({ selectRelevantToolsEmbedding: async () => [] }));
jest.mock('../../../config/runtime-limits', () => {
    const actual = jest.requireActual('../../../config/runtime-limits');
    return { ...actual, AGENT_TASK_LIMITS: { ...actual.AGENT_TASK_LIMITS, DYNAMIC_TOOLS_BUDGET: 6, DYNAMIC_TOOLS_MODE: 'keyword' } };
});

import { assembleAgentTools } from '../tool-assembly';
import type { ToolDefinition } from '../../../llm/types';
import type { TaskRuntime } from '../../task-sandbox/runtime';
import type { TaskSandboxApprovalPolicy, TaskSandboxConfig } from '../../../config/task-sandbox';

const tool = (name: string): ToolDefinition => ({ type: 'function', function: { name, description: name, parameters: { type: 'object', properties: {} } } }) as ToolDefinition;
const catalog = ['web_search', 'mcp_list_tools', 'mcp_call', 'srv::search_docs', 'extract_webpage', 'vision_ocr'].map(tool);
const runtime = { getLLMTools: () => ['bash', 'file_ops'].map(tool) } as unknown as TaskRuntime;
const cfg = (approvalPolicy: TaskSandboxApprovalPolicy = 'high-risk', o: { enabled?: boolean; internalOnly?: boolean } = {}) =>
    ({ enabled: o.enabled ?? true, extraTools: ['web_search'], internalOnly: o.internalOnly ?? false, approvalPolicy }) as unknown as TaskSandboxConfig;
const names = (r: { tools: ToolDefinition[] }) => r.tools.map((t) => t.function.name);
const META = ['mcp_list_tools', 'mcp_call'];

beforeEach(() => { selectCalls.length = 0; });

describe('assembleAgentTools — 포함 도구(includeTools)', () => {
    it('샌드박스: 고른 도구를 정적 도구 바로 뒤에 싣고 호스트 실행 도구로 올리며, 동적 예산에서 빼고 동적 후보에서도 뺀다', async () => {
        const seen: string[][] = [];
        const r = await assembleAgentTools({
            mcpTools: catalog, taskRuntime: runtime, sandboxCfg: cfg(), goal: 'g',
            includeTools: async (toolNames) => { seen.push([...toolNames]); return META; },
        });
        expect(seen).toEqual([catalog.map((t) => t.function.name)]); // 실을 수 있는 카탈로그 전체를 받는다
        expect(names(r).slice(0, 3)).toEqual(['web_search', ...META]);
        for (const n of META) expect(r.extraToolNames.has(n)).toBe(true);
        // 예산 6 − 샌드박스 2 − 정적 1 − 포함 2 = 1 (총량 그대로)
        expect(selectCalls[0].budget).toBe(1);
        for (const n of META) expect(selectCalls[0].exclude.has(n)).toBe(true);
        expect(r.tools).toHaveLength(6);
        expect(new Set(names(r)).size).toBe(names(r).length); // 중복 없음
    });

    it('카탈로그에 없는 이름·이미 실린 이름은 무시한다', async () => {
        const r = await assembleAgentTools({
            mcpTools: catalog, taskRuntime: runtime, sandboxCfg: cfg(), goal: 'g',
            includeTools: async () => ['web_search', 'bash', 'not_in_catalog'],
        });
        expect(names(r).filter((n) => n === 'web_search')).toHaveLength(1);
        expect(names(r).filter((n) => n === 'bash')).toHaveLength(1);
        expect(names(r)).not.toContain('not_in_catalog');
        expect(selectCalls[0].budget).toBe(3); // 아무것도 더하지 않았으니 예산도 종전대로
    });

    it('샌드박스 degrade(실행 환경 없음): 화이트리스트 뒤에 싣는다', async () => {
        const r = await assembleAgentTools({ mcpTools: catalog, taskRuntime: null, sandboxCfg: cfg(), goal: 'g', includeTools: async () => META });
        expect(names(r)).toEqual(['web_search', ...META]);
        expect([...r.extraToolNames]).toEqual(['web_search', ...META]);
    });

    it('샌드박스 OFF(legacy): 이미 전체 카탈로그라 훅을 부르지 않는다', async () => {
        const includeTools = jest.fn(async () => META);
        const r = await assembleAgentTools({ mcpTools: catalog, taskRuntime: null, sandboxCfg: cfg('high-risk', { enabled: false }), goal: 'g', includeTools });
        expect(includeTools).not.toHaveBeenCalled();
        expect(names(r)).toEqual(catalog.map((t) => t.function.name));
    });

    it('정책 none: 바닥에 막힌 실행기와 그것으로만 쓰는 조회 도구는 훅이 받지 못하고, 골라도 실리지 않는다', async () => {
        const seen: string[][] = [];
        const r = await assembleAgentTools({
            mcpTools: catalog, taskRuntime: runtime, sandboxCfg: cfg('none'), goal: 'g',
            includeTools: async (toolNames) => { seen.push([...toolNames]); return META; },
        });
        expect(seen[0]).not.toContain('mcp_call');
        expect(seen[0]).not.toContain('mcp_list_tools');
        for (const n of META) expect(names(r)).not.toContain(n);
        expect(r.serverToolsHiddenByPolicy).toBe(true); // 고정 안내 기준은 종전대로
    });

    it('내부 전용: 허용 목록 밖 도구는 훅이 받지 못하고, 골라도 실리지 않는다', async () => {
        const seen: string[][] = [];
        const r = await assembleAgentTools({
            mcpTools: catalog, taskRuntime: runtime, sandboxCfg: cfg('high-risk', { internalOnly: true }), goal: 'g',
            includeTools: async (toolNames) => { seen.push([...toolNames]); return META; },
        });
        for (const n of META) {
            expect(seen[0]).not.toContain(n);
            expect(names(r)).not.toContain(n);
        }
    });

    it('훅이 던지면 포함 도구 없이 종전대로 조립한다', async () => {
        const without = await assembleAgentTools({ mcpTools: catalog, taskRuntime: runtime, sandboxCfg: cfg(), goal: 'g' });
        const failed = await assembleAgentTools({
            mcpTools: catalog, taskRuntime: runtime, sandboxCfg: cfg(), goal: 'g',
            includeTools: async () => { throw new Error('boom'); },
        });
        expect(names(failed)).toEqual(names(without));
    });
});
