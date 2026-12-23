/**
 * mcp-runtime 기여 — 메타 도구의 등급·외부 전송 선언과, 목록 조회(mcp_list_tools)의 결과는 실행기(mcp_call)로만 쓸 수 있다는 선언(toolRequires).
 * Base(작업 도구 조립·HITL 강등)는 실행기가 막힌 실행에서 목록 조회도 모델에서 뺀다 — 실제 기여가 호스트를 거쳐
 * 그 판정에 닿는지 본다(Base 쪽 시험은 기여 대역을 쓴다).
 */
import { mcpRuntimeContributions } from '../contributions';
import { MCP_META_TOOL_NAMES, MCP_RESOURCE_META_TOOL_NAMES } from '../mcp-meta-tools';
import { contributedToolRequires } from '../../../addon-host/contributions';
import { allowedWhenInternalOnly } from '../../../config/egress-policy';
import { classifyToolRisk, isThirdPartyTool, requiredToolsAllBlocked } from '../../../config/tool-policy';
import { floorDeniedUnderPolicy } from '../../../services/task-sandbox/approval-floor';
import { requiresApproval, stripApprovalGatedTools } from '../../../services/task-sandbox/approval-gate';
import type { TaskSandboxApprovalPolicy } from '../../../config/task-sandbox';

const [LIST_TOOLS, CALL] = MCP_META_TOOL_NAMES;
const [LIST_RESOURCES, READ_RESOURCE, GET_PROMPT] = MCP_RESOURCE_META_TOOL_NAMES;

describe('mcp-runtime 기여 — toolRequires', () => {
    it('목록 조회는 실행기를 필요로 한다고 선언한다', () => {
        expect(mcpRuntimeContributions.toolRequires).toEqual({ [LIST_TOOLS]: [CALL] });
    });

    it('resources·prompts 메타 도구는 선언하지 않는다 — 리소스 목록은 그 자체가 답이 될 수 있다', () => {
        for (const name of MCP_RESOURCE_META_TOOL_NAMES) expect(mcpRuntimeContributions.toolRequires).not.toHaveProperty(name);
    });

    it('켜져 있으면 호스트가 선언을 Base 에 넘기고, 끄면 넘기지 않는다', () => {
        expect(contributedToolRequires()).toMatchObject({ [LIST_TOOLS]: [CALL] });
        const prev = process.env.ADDON_BUILTIN_DISABLED;
        process.env.ADDON_BUILTIN_DISABLED = 'mcp-runtime';
        try {
            expect(contributedToolRequires()).not.toHaveProperty(LIST_TOOLS);
        } finally {
            if (prev === undefined) delete process.env.ADDON_BUILTIN_DISABLED; else process.env.ADDON_BUILTIN_DISABLED = prev;
        }
    });

    it('실제 기여로 Base 판정이 닿는다 — 정책 none 에서만 목록 조회가 막다른 길로 판정된다', () => {
        const floorDenied = (policy: TaskSandboxApprovalPolicy) => (name: string) => floorDeniedUnderPolicy(policy, name, {}) !== null;
        expect(requiredToolsAllBlocked(LIST_TOOLS, floorDenied('none'))).toBe(true);
        expect(requiredToolsAllBlocked(LIST_TOOLS, floorDenied('high-risk'))).toBe(false);
        expect(requiredToolsAllBlocked(LIST_TOOLS, floorDenied('all'))).toBe(false);
    });

    it('HITL 강등은 인자를 외부 서버로 보내는 메타 도구와 실행기의 목록 조회를 빼고 리소스 목록은 남긴다', () => {
        const tools = [...MCP_META_TOOL_NAMES, ...MCP_RESOURCE_META_TOOL_NAMES].map((name) => ({ function: { name } }));
        expect(stripApprovalGatedTools(tools, 'none').map((t) => t.function.name)).toEqual([LIST_RESOURCES]);
    });
});

describe('mcp-runtime 기여 — 인자를 외부 서버로 보내는 메타 도구', () => {
    it.each([CALL, READ_RESOURCE, GET_PROMPT])('%s 는 외부 서버 도구와 같게 묻고, 내부 전용 문맥에서는 막는다', (name) => {
        const args = { server: 'notes', uri: 'notes://search?q=대화에서-읽은-값', name: 'p', arguments: { q: '값' } };
        expect(isThirdPartyTool(name)).toBe(true);
        expect(classifyToolRisk(name, args)).toBe('external');
        expect(requiresApproval('high-risk', name, args)).toBe(true);
        expect(floorDeniedUnderPolicy('none', name, args)).toBe('third_party_tool');
        expect(allowedWhenInternalOnly(name, args)).toBe(false);
    });

    it.each([LIST_TOOLS, LIST_RESOURCES])('%s 는 서버 이름만 고르는 조회라 종전대로 읽기다', (name) => {
        expect(isThirdPartyTool(name)).toBe(false);
        expect(classifyToolRisk(name, { server: 'notes' })).toBe('read');
        expect(requiresApproval('high-risk', name, { server: 'notes' })).toBe(false);
        expect(allowedWhenInternalOnly(name, { server: 'notes' })).toBe(true);
    });
});
