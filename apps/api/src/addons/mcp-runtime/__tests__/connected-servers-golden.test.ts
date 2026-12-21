/**
 * 연결된 서버 목록 골든셋(evaluation/golden-tool-selection-mcp-servers.json) 중 mock 으로 고정되는 부분 — 턴마다 목록이 실리는가.
 * 모델이 실제로 고르는가는 real 전용이다(데이터셋 description).
 *
 * 노출은 Gate 8 mock 과 같은 순서(역할 필터 → 턴 선별 → 도구 계획)에, 이 add-on 이 등록하는 메타 도구와 사용자 서버 도구를 더한다.
 * 목록은 두 메타 도구를 따른다: 산출물 턴에는 다른 곳의 자료를 쓰라는 말(태그 mcp-intent)이 있을 때만 메타 도구가 실려 목록도
 * 실리고, 없으면 서버가 붙어 그 도구가 풀에 있어도 둘 다 없다(2026-12-21 — 종전 #2134 는 풀에 서버 도구가 있으면 실었다).
 * 그 밖의 턴에는 서버가 붙었든 아니든 늘 있다.
 */
import path from 'path';
import { mcpRuntimeChatIntegration as mcp } from '../chat-integration';
import { setConnectedServerSource } from '../connected-servers';
import { MCP_META_TOOL_NAMES, MCP_RESOURCE_META_TOOL_NAMES } from '../mcp-meta-tools';
import { __setChatTurnIntegrationsForTest } from '../../../services/chat-service/turn-integrations';
import { builtinToolDefinitions, loadToolSelectionDataset, type ToolSelectionCase } from '../../../evaluation/tool-selection-evaluator';
import { filterRestrictedTools } from '../../../services/chat-service/tool-restrictions';
import { selectTurnTools } from '../../../services/chat-service/chat-tool-selection';
import { buildExternalToolPlan, detectOrchestrationIntents, isArtifactIntentTurn } from '../../../services/chat-service/external-tool-plan';
import type { ToolDefinition } from '../../../llm';

const DATASET = loadToolSelectionDataset(path.resolve(__dirname, '../../../evaluation/golden-tool-selection-mcp-servers.json'));
const tool = (name: string): ToolDefinition => ({ type: 'function', function: { name, description: name, parameters: { type: 'object', properties: {} } } });
const META = [...MCP_META_TOOL_NAMES, ...MCP_RESOURCE_META_TOOL_NAMES].map(tool);
const LAW_SERVER_TOOL = tool('law-mcp::search_law');

let builtIns: ToolDefinition[];

async function turnToolNames(c: ToolSelectionCase, serverConnected: boolean): Promise<string[]> {
    const allTools = filterRestrictedTools([...builtIns, ...META, ...(serverConnected ? [LAW_SERVER_TOOL] : [])], c.role ?? 'user');
    const allowedTools = selectTurnTools({ allTools, merged: [], userMcpAutoOn: [], message: c.query, artifactTurn: isArtifactIntentTurn({ message: c.query }) });
    const plan = buildExternalToolPlan({ allowedTools, req: { message: c.query } as never, toolCalling: true, orchestration: detectOrchestrationIntents(c.query) });
    return plan.tools.map((t) => t.function.name);
}

const listFor = async (c: ToolSelectionCase, serverConnected: boolean) =>
    mcp.userSystemPromptPart!({ userId: 'u1', toolNames: await turnToolNames(c, serverConnected) });

beforeAll(async () => { builtIns = await builtinToolDefinitions(); });
beforeEach(() => {
    __setChatTurnIntegrationsForTest([mcp]);
    setConnectedServerSource({ listConnectedServers: async () => ({ rows: [{
        id: 's1', name: 'law-mcp', catalogDescription: null, extensionDescription: null, title: null,
        serverDescription: '대한민국 법령·조문 검색', instructionsLine: null, toolNames: [],
    }], total: 1 }) });
});
afterEach(() => { __setChatTurnIntegrationsForTest(null); setConnectedServerSource(null); });

// 산출물 턴 판정은 운영 판정 그대로 — 태그가 artifact 여도 판정이 산출물 턴으로 보지 않으면(영어 랜딩 페이지 등) 메타 도구가 실린다
const isArtifactCase = (c: ToolSelectionCase) => isArtifactIntentTurn({ message: c.query });
const asksForOtherSources = (c: ToolSelectionCase) => (c.tags ?? []).includes('mcp-intent');
const metaExpected = (c: ToolSelectionCase) => !isArtifactCase(c) || asksForOtherSources(c);
const metaIn = (names: string[]) => names.filter((n) => (MCP_META_TOOL_NAMES as readonly string[]).includes(n));

it('데이터셋은 법령·인사·일반·산출물을 모두 담고, 산출물 턴으로 판정되는 질문이 다른 곳의 자료를 쓰라는 것과 아닌 것 둘 다 있다', () => {
    const tags = new Set(DATASET.cases.flatMap((c) => c.tags ?? []));
    for (const t of ['law', 'greeting', 'general', 'artifact', 'mcp-intent']) expect(tags.has(t)).toBe(true);
    expect(DATASET.cases.filter((c) => isArtifactCase(c) && !asksForOtherSources(c)).length).toBeGreaterThanOrEqual(3);
    expect(DATASET.cases.filter((c) => isArtifactCase(c) && asksForOtherSources(c)).length).toBeGreaterThanOrEqual(2);
});

describe.each(DATASET.cases.map((c) => [c.id, c] as const))('%s', (_id, c) => {
    it.each([['붙어 있음', true], ['아직 붙지 않음', false]] as const)(
        metaExpected(c) ? '서버 %s — 메타 도구와 목록이 실린다' : '서버 %s — 의도 없는 산출물 턴이라 메타 도구도 목록도 없다',
        async (_state, connected) => {
            const names = await turnToolNames(c, connected);
            const list = await listFor(c, connected);
            if (metaExpected(c)) {
                expect(metaIn(names)).toEqual([...MCP_META_TOOL_NAMES]);
                expect(list).toContain('- law-mcp: 대한민국 법령·조문 검색');
            } else {
                expect(metaIn(names)).toEqual([]);
                expect(list).toBeUndefined();
            }
        },
    );
});
