/**
 * 딥리서치 컨텍스트 단위 테스트 — 스킬 주입 + MCP 근거 수집.
 *
 * 배경(2026-07-26 점검): 딥리서치는 웹검색 전용 파이프라인이라 MCP 도구도 스킬도
 * 전달되지 않았다. 붙이되 **도구폭주**(전체 카탈로그 전달 시 vLLM 문법 컴파일
 * 101s 실측)를 재유발하지 않는 것이 핵심 제약이다.
 */
const buildManifestPromptMock = jest.fn();
const getLLMToolsMock = jest.fn();
const executeToolMock = jest.fn();
const selectToolsMock = jest.fn();

jest.mock('../../../runtime-ports/skill-runtime', () => ({
    ...jest.requireActual('../../../runtime-ports/skill-runtime'),
    getSkillRuntime: () => ({ buildProceduralSkillBlock: async () => '', proceduralHooks: () => undefined, buildManifestPrompt: buildManifestPromptMock }),
}));
jest.mock('../../../runtime-ports/tool-runtime', () => ({
    ...jest.requireActual('../../../runtime-ports/tool-runtime'),
    getToolRuntime: () => ({
        listLLMTools: (...args: unknown[]) => getLLMToolsMock(...args),
        listTools: jest.fn().mockResolvedValue([]),
        executeTool: (...args: unknown[]) => executeToolMock(...args),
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
jest.mock('../../../services/agent-task/tool-selector-embedding', () => ({
    selectRelevantToolsEmbedding: (...args: unknown[]) => selectToolsMock(...args),
}));
jest.mock('../../../services/chat-service/tool-restrictions', () => ({
    filterRestrictedTools: (tools: unknown) => tools,
}));

import { buildResearchSkillBlock, withSkillContext, gatherMcpEvidence } from '../research-context';

const tool = (name: string) => ({
    type: 'function' as const,
    function: { name, description: 'd', parameters: { type: 'object', properties: {} } },
});

beforeEach(() => {
    buildManifestPromptMock.mockReset();
    getLLMToolsMock.mockReset().mockResolvedValue([tool('notebook_query'), tool('web_search')]);
    executeToolMock.mockReset();
    selectToolsMock.mockReset().mockResolvedValue([tool('notebook_query')]);
});

describe('buildResearchSkillBlock / withSkillContext', () => {
    it('활성 스킬 매니페스트를 반환하고 프롬프트 앞에 붙인다', async () => {
        // 2026-08-02: 반환이 { prompt, skillNames } 로 바뀌었다(주입된 스킬 이름 유실 수정).
        buildManifestPromptMock.mockResolvedValue({ prompt: '## 적용된 스킬\n내용', skillNames: ['s1'] });
        const block = await buildResearchSkillBlock('u1');
        expect(block).toContain('적용된 스킬');
        expect(withSkillContext('원본 프롬프트', block)).toBe('## 적용된 스킬\n내용\n\n---\n\n원본 프롬프트');
    });

    it('게스트·미지정 사용자는 조회하지 않는다', async () => {
        expect(await buildResearchSkillBlock(undefined)).toBe('');
        expect(await buildResearchSkillBlock('guest')).toBe('');
        expect(buildManifestPromptMock).not.toHaveBeenCalled();
    });

    it('조회 실패는 빈 문자열 — 리서치를 막지 않는다', async () => {
        buildManifestPromptMock.mockRejectedValue(new Error('db down'));
        expect(await buildResearchSkillBlock('u1')).toBe('');
    });

    it('블록이 비면 프롬프트를 그대로 둔다', () => {
        expect(withSkillContext('p', '')).toBe('p');
    });
});

describe('gatherMcpEvidence', () => {
    const makeClient = (toolCalls: Array<{ function: { name: string; arguments: unknown } }>) => ({
        chat: jest.fn().mockResolvedValue({ role: 'assistant', content: '', tool_calls: toolCalls }),
    }) as never;

    it('도구 결과를 SearchResult(mcp:// 스킴)로 변환한다', async () => {
        executeToolMock.mockResolvedValue({ content: [{ type: 'text', text: '사내 매출 데이터 요약: 2026년 1분기 매출 42억원, 전년 동기 대비 18% 증가했습니다.' }] });
        const out = await gatherMcpEvidence({
            client: makeClient([{ function: { name: 'notebook_query', arguments: {} } }]),
            topic: '매출 추이',
            userId: 'u1',
        });
        expect(out).toHaveLength(1);
        expect(out[0].url).toMatch(/^mcp:\/\/notebook_query/);
        expect(out[0].fullContent).toContain('42억');
        expect(out[0].source).toBe('mcp/notebook_query');
    });

    it('도구를 하나도 호출하지 않으면 빈 배열 (웹 소스만 사용)', async () => {
        const out = await gatherMcpEvidence({
            client: makeClient([]), topic: 't', userId: 'u1',
        });
        expect(out).toEqual([]);
        expect(executeToolMock).not.toHaveBeenCalled();
    });

    it('도구 선별에 예산을 넘겨 도구폭주를 막는다', async () => {
        await gatherMcpEvidence({ client: makeClient([]), topic: 't', userId: 'u1' });
        const opts = selectToolsMock.mock.calls[0][2] as { budget: number; exclude: Set<string> };
        expect(opts.budget).toBeGreaterThan(0);
        expect(opts.budget).toBeLessThanOrEqual(16);
        // 웹검색류는 파이프라인이 이미 수행 → 제외 목록에 포함
        expect(opts.exclude.has('web_search')).toBe(true);
    });

    it('게스트·미지정 사용자는 수집하지 않는다', async () => {
        expect(await gatherMcpEvidence({ client: makeClient([]), topic: 't' })).toEqual([]);
        expect(await gatherMcpEvidence({ client: makeClient([]), topic: 't', userId: 'guest' })).toEqual([]);
    });

    it('개별 도구 실행 실패는 건너뛰고 나머지를 채택한다', async () => {
        executeToolMock
            .mockRejectedValueOnce(new Error('boom'))
            .mockResolvedValueOnce({ content: [{ type: 'text', text: '두 번째 도구가 반환한 근거 본문입니다. 최소 채택 길이를 넘도록 충분히 서술합니다.' }] });
        const out = await gatherMcpEvidence({
            client: makeClient([
                { function: { name: 'a', arguments: {} } },
                { function: { name: 'b', arguments: {} } },
            ]),
            topic: 't', userId: 'u1',
        });
        expect(out).toHaveLength(1);
        expect(out[0].source).toBe('mcp/b');
    });

    it('리서치 중단 신호를 도구 실행에 그대로 넘긴다(#1474)', async () => {
        executeToolMock.mockResolvedValue({ content: [{ type: 'text', text: '사내 매출 데이터 요약: 2026년 1분기 매출 42억원, 전년 동기 대비 18% 증가했습니다.' }] });
        const ac = new AbortController();
        await gatherMcpEvidence({ client: makeClient([{ function: { name: 'notebook_query', arguments: {} } }]), topic: 't', userId: 'u1', abortSignal: ac.signal });
        expect(executeToolMock).toHaveBeenCalledWith('notebook_query', {}, { userId: 'u1', role: 'user' }, { signal: ac.signal });
    });

    it('중단되면 남은 도구 호출을 시작하지 않는다(#1474)', async () => {
        const ac = new AbortController();
        executeToolMock.mockImplementationOnce(async () => { ac.abort(); return { content: [{ type: 'text', text: 'x'.repeat(200) }] }; });
        await gatherMcpEvidence({
            client: makeClient([{ function: { name: 'a', arguments: {} } }, { function: { name: 'b', arguments: {} } }]),
            topic: 't', userId: 'u1', abortSignal: ac.signal,
        });
        expect(executeToolMock).toHaveBeenCalledTimes(1);
    });

    it('도구 실행 중 중단되면 그 결과(형식화된 aborted 오류 문구)를 근거로 쓰지 않고, 앞서 모은 근거만 돌려준다(#1474)', async () => {
        const ac = new AbortController();
        const evidence = '첫 번째 도구가 반환한 사내 근거 본문입니다. 최소 채택 길이를 넘도록 충분히 길게 서술합니다.';
        // 디스패처가 중단을 돌려주는 실제 모양 — formatToolError 가 붙인 안내 문구까지 40자를 훌쩍 넘는다
        const { formatToolError, ABORTED_CLASSIFICATION } = jest.requireActual('../../../tool-contract/tool-error-classifier');
        const abortedText = formatToolError('도구 호출이 중단되었습니다: b', ABORTED_CLASSIFICATION);
        expect(abortedText.length).toBeGreaterThan(40);
        executeToolMock
            .mockResolvedValueOnce({ content: [{ type: 'text', text: evidence }] })
            .mockImplementationOnce(async () => { ac.abort(); return { content: [{ type: 'text', text: abortedText }], isError: true, errorCategory: 'aborted' }; });
        const out = await gatherMcpEvidence({
            client: makeClient([{ function: { name: 'a', arguments: {} } }, { function: { name: 'b', arguments: {} } }, { function: { name: 'c', arguments: {} } }]),
            topic: 't', userId: 'u1', abortSignal: ac.signal,
        });
        expect(out.map((r) => r.source)).toEqual(['mcp/a']);
        expect(executeToolMock).toHaveBeenCalledTimes(2);
    });

    it('도구 오류 결과(isError)는 길어도 근거로 쓰지 않고 다음 도구로 넘어간다', async () => {
        executeToolMock
            .mockResolvedValueOnce({ content: [{ type: 'text', text: '도구 실행 오류: upstream 502 bad gateway — 외부 서비스 일시 장애로 보입니다. 잠시 후 재시도하세요.' }], isError: true })
            .mockResolvedValueOnce({ content: [{ type: 'text', text: '두 번째 도구가 반환한 근거 본문입니다. 최소 채택 길이를 넘도록 충분히 서술합니다.' }] });
        const out = await gatherMcpEvidence({
            client: makeClient([{ function: { name: 'a', arguments: {} } }, { function: { name: 'b', arguments: {} } }]),
            topic: 't', userId: 'u1',
        });
        expect(out.map((r) => r.source)).toEqual(['mcp/b']);
    });

    it('신호가 없으면 종전처럼 3인자로 부른다', async () => {
        executeToolMock.mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });
        await gatherMcpEvidence({ client: makeClient([{ function: { name: 'a', arguments: {} } }]), topic: 't', userId: 'u1' });
        expect(executeToolMock.mock.calls[0]).toHaveLength(3);
    });

    it('LLM 호출 실패는 빈 배열 — 리서치 본류를 막지 않는다', async () => {
        const client = { chat: jest.fn().mockRejectedValue(new Error('llm down')) } as never;
        expect(await gatherMcpEvidence({ client, topic: 't', userId: 'u1' })).toEqual([]);
    });

    it('너무 짧은 결과는 근거로 채택하지 않는다', async () => {
        executeToolMock.mockResolvedValue({ content: [{ type: 'text', text: 'ok' }] });
        const out = await gatherMcpEvidence({
            client: makeClient([{ function: { name: 'x', arguments: {} } }]),
            topic: 't', userId: 'u1',
        });
        expect(out).toEqual([]);
    });
});

describe('gatherMcpEvidence — 인자가 깨진 도구 호출', () => {
    type Call = { id: string; function: { name: string; arguments: unknown }; argumentsInvalid?: true };
    const good = (id: string, name = 'a', args: unknown = { q: id }): Call => ({ id, function: { name, arguments: args } });
    const broken = (id: string, name = 'a'): Call => ({ id, function: { name, arguments: {} }, argumentsInvalid: true });
    const evidence = (name: string) => ({ content: [{ type: 'text', text: `${name} 가 돌려준 사내 근거 본문입니다. 최소 채택 길이를 넘도록 충분히 길게 서술합니다.` }] });
    /** 물음마다 돌려줄 도구 호출 */
    const asked = (...turns: Array<Call[] | Error>) => {
        const chat = jest.fn(async (messages: unknown[]) => {
            sent.push(JSON.parse(JSON.stringify(messages)));
            const turn = turns[sent.length - 1] ?? [];
            if (turn instanceof Error) throw turn;
            return { role: 'assistant', content: '', tool_calls: turn };
        });
        return { chat } as never;
    };
    let sent: Array<Array<{ role: string; content: string; tool_call_id?: string }>>;
    const gather = (client: never, abortSignal?: AbortSignal) => gatherMcpEvidence({ client, topic: 't', userId: 'u1', ...(abortSignal && { abortSignal }) });
    const executed = () => executeToolMock.mock.calls.map(([name, args]) => [name, args]);
    beforeEach(() => { sent = []; executeToolMock.mockImplementation(async (name: string) => evidence(name)); });

    it('빈 인자로 실행하지 않고 모델에게 돌려주어 다시 받은 호출을 실행한다', async () => {
        const out = await gather(asked([broken('c1')], [good('c2')]));
        expect(executed()).toEqual([['a', { q: 'c2' }]]);
        expect(out.map((r) => r.source)).toEqual(['mcp/a']);
        expect(sent[1].slice(2)).toEqual([
            expect.objectContaining({ role: 'assistant', tool_calls: [expect.objectContaining({ id: 'c1' })] }),
            expect.objectContaining({ role: 'tool', tool_call_id: 'c1', content: expect.stringMatching(/^Error: a 호출의 인자가/) }),
        ]);
    });

    it('함께 온 온전한 호출은 한 번만 실행하고, 그 결과의 글은 모델에게 보이지 않는다', async () => {
        const out = await gather(asked([good('c1'), broken('c2', 'b')], [good('c1'), good('c3', 'b')]));
        expect(executed()).toEqual([['a', { q: 'c1' }], ['b', { q: 'c3' }]]);
        expect(out.map((r) => r.url)).toEqual(['mcp://a/1', 'mcp://b/2']);
        expect(sent[1].filter((m) => m.role === 'tool').map((m) => m.tool_call_id)).toEqual(['c1', 'c2']);
        expect(JSON.stringify(sent[1])).not.toContain('사내 근거 본문');
    });

    it('같은 도구를 다시 불러도 출처 주소가 겹치지 않는다', async () => {
        const out = await gather(asked([good('c1'), broken('c2')], [good('c3')]));
        expect(out.map((r) => r.url)).toEqual(['mcp://a/1', 'mcp://a/2']);
    });

    it('정한 횟수까지만 다시 묻는다', async () => {
        expect(await gather(asked([broken('c1')], [broken('c2')], [good('c3')]))).toEqual([]);
        expect(sent).toHaveLength(2);
        expect(executeToolMock).not.toHaveBeenCalled();
    });

    it('도구 실행 상한은 물음을 합쳐 센다', async () => {
        const out = await gather(asked([good('c1'), good('c2'), broken('c3')], [good('c4'), good('c5')]));
        expect(executed().map(([, args]) => (args as { q: string }).q)).toEqual(['c1', 'c2', 'c4']);
        expect(out).toHaveLength(3);
    });

    it('다시 묻다가 실패해도 앞에서 모은 근거는 남긴다', async () => {
        const out = await gather(asked([good('c1'), broken('c2')], new Error('llm down')));
        expect(out.map((r) => r.source)).toEqual(['mcp/a']);
    });

    it('중단됐으면 다시 묻지 않는다', async () => {
        const ac = new AbortController();
        executeToolMock.mockImplementationOnce(async () => { ac.abort(); return evidence('a'); });
        expect(await gather(asked([good('c1'), broken('c2')], [good('c3')]), ac.signal)).toEqual([]);
        expect(sent).toHaveLength(1);
    });
});
