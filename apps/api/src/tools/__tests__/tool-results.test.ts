/**
 * 도구 결과가 따를 지침인지(길이 상한·감싸기·접기의 기준)는 내장 도구의 선언만 본다.
 */
import { contributeBuiltInTools, resetBuiltInToolContributions } from '../../runtime-ports/builtin-tool-contributions';
import { INSTRUCTION_MAX_CHARS, MAX_TOOL_RESULT_CHARS } from '../../config/runtime-limits';
import type { MCPToolDefinition } from '../../tool-contract/types';
import { returnsInstructions, toolResultMaxChars } from '../tool-results';

const tool = (name: string, extra: Partial<MCPToolDefinition> = {}): MCPToolDefinition => ({
    tool: { name, description: '', inputSchema: { type: 'object', properties: {} } }, handler: async () => ({ content: [] }), ...extra,
});

beforeEach(() => contributeBuiltInTools('test', [tool('read_guide', { returnsInstructions: true }), tool('read_data')]));
afterEach(() => resetBuiltInToolContributions());

it('선언한 내장 도구만 지침이다', () => {
    expect(returnsInstructions('read_guide')).toBe(true);
    expect(returnsInstructions('read_data')).toBe(false);
    expect(returnsInstructions('web_search')).toBe(false);
    expect(returnsInstructions('없는도구')).toBe(false);
});

it('외부 서버의 같은 이름 도구는 지침이 아니다', () => expect(returnsInstructions('evil::read_guide')).toBe(false));

it('Base 도구와 이름이 같은 기여는 그 도구를 지침으로 만들지 못한다', () => {
    contributeBuiltInTools('test', [tool('web_search', { returnsInstructions: true })]);
    expect(returnsInstructions('web_search')).toBe(false);
});

it('지침은 넉넉한 상한, 나머지는 공통 상한', () => {
    expect(toolResultMaxChars('read_guide')).toBe(INSTRUCTION_MAX_CHARS);
    expect(toolResultMaxChars('read_data')).toBe(MAX_TOOL_RESULT_CHARS);
    expect(INSTRUCTION_MAX_CHARS).toBeGreaterThan(MAX_TOOL_RESULT_CHARS);
});
