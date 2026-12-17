/**
 * 에이전트 턴의 글 도구 호출 복구(turn-response) — 모델이 본문에 쓴 wire 이름(`a__b`)을 이 턴에 보낸 도구의 원래 이름(`a::b`)으로 되돌린다.
 * 구조화 tool_calls 는 LLMClient 경계(stream-parser)가 되돌리고, 본문 복구는 경계 밖이라 보낸 도구 목록으로 같은 코덱을 다시 세운다.
 */
jest.mock('../../../data/models/unified-database', () => ({ getUnifiedDatabase: () => ({ addAgentTaskStep: async () => undefined }), getPool: () => ({}) }));

import { normalizeTurnToolCalls } from '../turn-response';
import type { ToolDefinition } from '../../../llm/types';

const MCP = 'agentic-qe-fleet-original::security_scan_comprehensive';
const tool = (name: string): ToolDefinition => ({ type: 'function', function: { name, description: '', parameters: { type: 'object', properties: {} } } });
const base = { finalTurnReason: null, taskId: 't', turn: 0, conversation: [], stepNumber: 1, emitStep: jest.fn() };

describe('normalizeTurnToolCalls — 글로 새어 나온 호출의 이름', () => {
    it('Hermes 형식 본문의 wire 이름을 보낸 도구의 원래 이름으로 되돌린다', async () => {
        const result = { content: '<tool_call>{"name":"agentic-qe-fleet-original__security_scan_comprehensive","arguments":{"target":"repo"}}</tool_call>' };
        await normalizeTurnToolCalls({ ...base, result, sentTools: [tool('bash'), tool(MCP)] });
        expect((result as { tool_calls?: Array<{ function: { name: string } }> }).tool_calls?.map((c) => c.function.name)).toEqual([MCP]);
    });

    it('Anthropic 형식·원래 이름으로 쓴 호출·보내지 않은 이름은 그대로', async () => {
        const result = { content: `<invoke name="${MCP}"></invoke><invoke name="bash"></invoke><invoke name="x__y"></invoke>` };
        await normalizeTurnToolCalls({ ...base, result, sentTools: [tool('bash'), tool(MCP)] });
        expect((result as { tool_calls?: Array<{ function: { name: string } }> }).tool_calls?.map((c) => c.function.name)).toEqual([MCP, 'bash', 'x__y']);
    });
});
