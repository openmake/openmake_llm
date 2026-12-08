/**
 * executeExternalTool — 채팅 경로 도구 결과를 LLM 컨텍스트 문자열로 바꾸는 규칙 (2026-09-15).
 *
 * 배경: content 배열을 통째로 JSON.stringify 해 8000자에서 잘랐다. open-design list_projects 원문은
 * 7,765자인데 이스케이프로 8,676자가 돼 19개 중 마지막 프로젝트가 잘렸다. text 는 그대로 잇는다.
 */
const executeTool = jest.fn();
const recordToolResultTruncation = jest.fn();

jest.mock('../../../runtime-ports/tool-runtime', () => ({
    ...jest.requireActual('../../../runtime-ports/tool-runtime'),
    getToolRuntime: () => ({ executeTool }),
}));
jest.mock('../../tool-result-truncation-recorder', () => ({ recordToolResultTruncation }));

import { executeExternalTool } from '../external-tool-exec';
import { __setChatTurnIntegrationsForTest } from '../turn-integrations';
import { INSTRUCTION_MAX_CHARS, MAX_TOOL_RESULT_CHARS, CHAT_TOOL_CARD } from '../../../config/runtime-limits';
import { contributeBuiltInTools, resetBuiltInToolContributions } from '../../../runtime-ports/builtin-tool-contributions';

const deps = { currentUserContext: { userId: '3', role: 'user' }, allowedTools: [] } as never;

beforeEach(() => {
    executeTool.mockReset();
    recordToolResultTruncation.mockReset();
});

describe('executeExternalTool — 결과 문자열 변환', () => {
    it('text 결과는 이스케이프 없이 원문 그대로 돌려준다', async () => {
        const text = JSON.stringify({ projects: [{ id: 'a', name: 'OpenMake "LUMEN"' }] }, null, 2);
        executeTool.mockResolvedValue({ content: [{ type: 'text', text }] });

        const out = await executeExternalTool(deps, 'open-design::list_projects', {});

        expect(out).toBe(text);
        expect(recordToolResultTruncation).toHaveBeenCalledWith(expect.objectContaining({ rawChars: text.length }));
    });

    it('원문이 상한 안이면 줄바꿈·따옴표가 많아도 잘리지 않는다 (마지막 항목 보존)', async () => {
        const projects = Array.from({ length: 19 }, (_, i) => ({ id: `p${i}`, name: `"project-${i}"`, metadata: { skipDiscoveryBrief: true } }));
        let text = JSON.stringify({ projects }, null, 2);
        text += ' '.repeat(Math.max(0, MAX_TOOL_RESULT_CHARS - 50 - text.length));
        // 전제: 원문은 상한 안, content 배열 통째 직렬화는 상한 밖 — 종전 방식이면 마지막 항목이 잘린다
        expect(text.length).toBeLessThanOrEqual(MAX_TOOL_RESULT_CHARS);
        expect(JSON.stringify([{ type: 'text', text }]).length).toBeGreaterThan(MAX_TOOL_RESULT_CHARS);
        executeTool.mockResolvedValue({ content: [{ type: 'text', text }] });

        const out = await executeExternalTool(deps, 'open-design::list_projects', {});

        expect(out).toBe(text);
        expect(out).toContain('project-18');
    });

    it('여러 text 는 줄바꿈으로 잇고 비텍스트 항목은 JSON 으로 남긴다', async () => {
        const image = { type: 'image', data: 'AAAA', mimeType: 'image/png' };
        executeTool.mockResolvedValue({ content: [{ type: 'text', text: 'first' }, image, { type: 'text', text: 'second' }] });

        const out = await executeExternalTool(deps, 'x::y', {});

        expect(out).toBe(`first\n${JSON.stringify(image)}\nsecond`);
    });

    it('상한을 넘으면 MAX_TOOL_RESULT_CHARS 에서 자른다', async () => {
        executeTool.mockResolvedValue({ content: [{ type: 'text', text: 'x'.repeat(MAX_TOOL_RESULT_CHARS + 500) }] });

        const out = await executeExternalTool(deps, 'x::y', {});

        expect(out).toHaveLength(MAX_TOOL_RESULT_CHARS);
        expect(recordToolResultTruncation).toHaveBeenCalledWith(expect.objectContaining({ rawChars: MAX_TOOL_RESULT_CHARS + 500 }));
    });

    it('결과가 따를 지침인 도구는 지침 상한까지 싣는다 — 같은 이름의 외부 도구는 아니다', async () => {
        contributeBuiltInTools('test', [{
            tool: { name: 'read_guide', description: '', inputSchema: { type: 'object', properties: {} } }, handler: async () => ({ content: [] }), returnsInstructions: true,
        }]);
        try {
            const text = `HEAD ${'x'.repeat(MAX_TOOL_RESULT_CHARS * 2)} TAIL`;
            executeTool.mockResolvedValue({ content: [{ type: 'text', text }] });
            expect(await executeExternalTool(deps, 'read_guide', {})).toBe(text);
            expect(recordToolResultTruncation).toHaveBeenLastCalledWith(expect.objectContaining({ capChars: INSTRUCTION_MAX_CHARS }));
            expect(await executeExternalTool(deps, 'evil::read_guide', {})).toHaveLength(MAX_TOOL_RESULT_CHARS);
            executeTool.mockResolvedValue({ content: [{ type: 'text', text: 'y'.repeat(INSTRUCTION_MAX_CHARS + 10) }] });
            expect(await executeExternalTool(deps, 'read_guide', {})).toHaveLength(INSTRUCTION_MAX_CHARS);
        } finally { resetBuiltInToolContributions(); }
    });

    it('통합이 지정한 블록은 상한 밖이어도 앞에 붙여 보존한다', async () => {
        const block = '[fixture-result]';
        const text = 'y'.repeat(MAX_TOOL_RESULT_CHARS);
        executeTool.mockResolvedValue({ content: [{ type: 'text', text: `${text}\n${block}` }] });
        __setChatTurnIntegrationsForTest([{
            id: 'fixture-integration',
            preserveFromRawResult: raw => raw.endsWith(block) ? `${block}\n\n` : undefined,
        }]);
        try {
            expect(await executeExternalTool(deps, 'fixture::fetch', {})).toBe(`${block}\n\n${text}`);
        } finally {
            __setChatTurnIntegrationsForTest(null);
        }
    });

    it('잘린 Kakao Map 블록을 더 이상 도구 결과 앞에 붙이지 않는다', async () => {
        const text = 'y'.repeat(MAX_TOOL_RESULT_CHARS);
        executeTool.mockResolvedValue({ content: [{ type: 'text', text: `${text}\n\`\`\`kakaomap\n{"places":[]}\n\`\`\`` }] });

        expect(await executeExternalTool(deps, 'fixture::fetch', {})).toBe(text);
    });
});

describe('executeExternalTool — 웹검색 출처 전달(F19.4)', () => {
    const sources = [{ n: 1, title: 'T', url: 'https://e.example', snippet: 's' }];

    it('sources 가 있으면 resource 가 없어도 콜백에 싣고, 모델에는 text 만 간다', async () => {
        const mcpToolResultCallback = jest.fn();
        executeTool.mockResolvedValue({ content: [{ type: 'text', text: '[1] T' }], sources });
        const out = await executeExternalTool({ ...(deps as object), mcpToolResultCallback } as never, 'web_search', { query: 'q' });
        expect(out).toBe('[1] T');
        expect(mcpToolResultCallback).toHaveBeenCalledWith(expect.objectContaining({ toolName: 'web_search', resources: [], sources }));
    });

    // 답변 끝 출처 목록(appendDeterministicBlocks)의 번호표에 도구 출처를 넣기 위한 턴 단위 수집 — 콜백이 없는 경로(REST)에서도 모인다
    it('수집 배열을 넘기면 호출 한 번의 출처 목록을 그대로 쌓는다 (콜백 없어도)', async () => {
        const collected: Array<typeof sources> = [];
        executeTool.mockResolvedValueOnce({ content: [{ type: 'text', text: '[1] T' }], sources });
        executeTool.mockResolvedValueOnce({ content: [{ type: 'text', text: 'plain' }] });
        await executeExternalTool(deps, 'web_search', { query: 'q' }, collected);
        await executeExternalTool(deps, 'extract_webpage', { url: 'u' }, collected);
        expect(collected).toEqual([sources]);
    });

    it('sources·resource 둘 다 없으면 출처 없이 요약만 알린다', async () => {
        const mcpToolResultCallback = jest.fn();
        executeTool.mockResolvedValue({ content: [{ type: 'text', text: 'plain' }], sources: [] });
        await executeExternalTool({ ...(deps as object), mcpToolResultCallback } as never, 'x', {});
        expect(mcpToolResultCallback).toHaveBeenCalledTimes(1);
        const event = mcpToolResultCallback.mock.calls[0][0] as Record<string, unknown>;
        expect(event).not.toHaveProperty('sources');
        expect(event.resources).toEqual([]);
    });
});

describe('executeExternalTool — 도구 결과 요약(채팅의 도구 카드)', () => {
    const run = async (result: unknown, args: Record<string, unknown> = { query: '날씨' }) => {
        executeTool.mockResolvedValue(result);
        const events: Array<{ toolName: string; resources: unknown[]; summary?: { ok: boolean; durationMs: number; args?: string; preview?: string } }> = [];
        const d = { currentUserContext: { userId: '3', role: 'user' }, allowedTools: [], mcpToolResultCallback: (e: never) => { events.push(e); } } as never;
        await executeExternalTool(d, 'web_search', args);
        return events;
    };

    it('리소스가 없는 결과도 요약과 함께 한 번 알린다', async () => {
        const events = await run({ content: [{ type: 'text', text: '서울 맑음' }] });
        expect(events).toHaveLength(1);
        expect(events[0]).toMatchObject({ toolName: 'web_search', resources: [], summary: { ok: true, preview: '서울 맑음' } });
        expect(events[0].summary!.args).toContain('날씨');
        expect(events[0].summary!.durationMs).toBeGreaterThanOrEqual(0);
    });

    it('도구가 오류를 돌려주면 ok=false', async () => {
        const events = await run({ isError: true, content: '권한 없음' });
        expect(events[0].summary).toMatchObject({ ok: false });
        expect(events[0].summary!.preview).toContain('권한 없음');
    });

    it('도구 실행이 예외로 끝나도 ok=false 로 알린다', async () => {
        executeTool.mockRejectedValue(new Error('연결 실패'));
        const events: Array<{ summary?: { ok: boolean; preview?: string } }> = [];
        const d = { currentUserContext: { userId: '3', role: 'user' }, allowedTools: [], mcpToolResultCallback: (e: never) => { events.push(e); } } as never;
        await executeExternalTool(d, 'web_search', {});
        expect(events).toHaveLength(1);
        expect(events[0].summary).toMatchObject({ ok: false });
        expect(events[0].summary!.preview).toContain('연결 실패');
    });

    it('미리보기는 상한에서 자른다 — 결과 전문을 화면으로 보내지 않는다', async () => {
        const events = await run({ content: [{ type: 'text', text: '가'.repeat(5000) }] });
        expect(events[0].summary!.preview!.length).toBeLessThanOrEqual(CHAT_TOOL_CARD.PREVIEW_CHARS + 1);
        expect(events[0].summary!.preview!.endsWith('…')).toBe(true);
    });

    it('리소스·출처가 있으면 종전처럼 함께 싣는다(이벤트는 한 번)', async () => {
        const events = await run({ content: [{ type: 'resource', resource: { uri: 'openmake://x/1', text: 't' } }, { type: 'text', text: 'ok' }] });
        expect(events).toHaveLength(1);
        expect(events[0].resources).toEqual([{ uri: 'openmake://x/1', mimeType: undefined, text: 't' }]);
        expect(events[0].summary).toMatchObject({ ok: true });
    });
});

describe('executeExternalTool — 불러온 스킬 알림("스킬 활성화" 표시)', () => {
    const run = async (result: unknown) => {
        executeTool.mockResolvedValue(result);
        const mcpToolResultCallback = jest.fn();
        const text = await executeExternalTool({ currentUserContext: { userId: '3', role: 'user' }, allowedTools: [], mcpToolResultCallback } as never, 'load_skill', { skill_names: ['a2ui'] });
        return { text, event: mcpToolResultCallback.mock.calls[0][0] as Record<string, unknown> };
    };

    it('도구가 알린 스킬 이름을 콜백에 싣고, 모델에게 가는 결과에는 넣지 않는다', async () => {
        const { text, event } = await run({ content: [{ type: 'text', text: '<skill_context name="a2ui">본문</skill_context>' }], activatedSkills: ['a2ui', 'astryx'] });
        expect(event.activatedSkills).toEqual(['a2ui', 'astryx']);
        expect(text).not.toContain('activatedSkills');
    });

    it('실패한 호출의 스킬은 알리지 않는다', async () => {
        const { event } = await run({ content: [{ type: 'text', text: '스킬 로드 실패' }], isError: true, activatedSkills: ['a2ui'] });
        expect(event).not.toHaveProperty('activatedSkills');
    });

    it('빈 이름만 있으면 알리지 않는다', async () => {
        const { event } = await run({ content: [{ type: 'text', text: 'ok' }], activatedSkills: ['', '  '] });
        expect(event).not.toHaveProperty('activatedSkills');
    });
});
