/**
 * MCP 메타 도구(mcp_list_tools·mcp_call)를 싣는 턴.
 *
 * 배경(2026-12-01 staging·실측): 아티팩트를 만들어 달라는 턴에도 늘 실려, 연결한 서버가 없는데 로컬 모델이 먼저 불러 봤다
 * (첫 턴에 도구를 부른 비율 38%). 빼면 11% 다.
 */
import { mcpRuntimeChatIntegration as mcp } from '../chat-integration';
import { MCP_META_TOOL_NAMES } from '../mcp-meta-tools';
import { selectTurnTools } from '../../../services/chat-service/chat-tool-selection';
import { __setChatTurnIntegrationsForTest } from '../../../services/chat-service/turn-integrations';
import { allowedWhenInternalOnly } from '../../../config/egress-policy';
import { MCP_CONNECTED_SERVERS } from '../../../config/mcp-connected-servers';
import { setConnectedServerSource } from '../connected-servers';
import { setServerGuideSource } from '../server-guides';
import { SERVER_ARTIFACT_GUIDES } from '../server-guides-prompt';

const tool = (name: string) => ({ type: 'function' as const, function: { name, description: name, parameters: { type: 'object' as const, properties: {} } } });
const META = [...MCP_META_TOOL_NAMES];
const BUILTIN = [...META, 'web_search'].map(tool);
const SERVER = tool('context7::query-docs');

const included = (message: string, artifactTurn: boolean, allTools = BUILTIN, merged: typeof BUILTIN = []) =>
    selectTurnTools({ allTools, merged, userMcpAutoOn: [], message, artifactTurn }).map((t) => t.function.name).filter((n) => META.includes(n as typeof META[number]));

beforeEach(() => __setChatTurnIntegrationsForTest([mcp]));
afterEach(() => __setChatTurnIntegrationsForTest(null));

const ARTIFACT = '버튼을 누르면 숫자가 1씩 커지는 HTML 한 파일을 만들어줘';

it('산출물을 쓰는 턴에 찾아볼 서버가 없으면 싣지 않는다', () => {
    expect(included(ARTIFACT, true)).toEqual([]);
});

it('그 밖의 턴에는 늘 싣는다 — 연결된 서버가 있어도 없어도', () => {
    expect(included(ARTIFACT, false)).toEqual(META);
    expect(included('오늘 할 일 정리하는 법 알려줘', false)).toEqual(META);
    expect(included('민법 제750조 내용 알려줘', false, [...BUILTIN, SERVER])).toEqual(META);
});

// 2026-12-21: 종전(#2134)엔 부를 수 있는 서버 도구가 하나라도 있으면 산출물 턴에도 실려, 법령 서버를 연결한 사용자의 산출물 4건 중
// 3건이 그 서버를 불렀다(qwen3.8-flash-next 실측). 산출물 턴은 다른 곳의 자료를 쓰라는 말이 있을 때만 싣는다.
it('연결된 서버가 있어도 산출물 턴에는 싣지 않는다 — 다른 곳의 자료를 쓰라는 말이 없으면', () => {
    expect(included(ARTIFACT, true, [...BUILTIN, SERVER])).toEqual([]);
    expect(included('근로기준법 개정 내용을 보고서로 정리해줘', true, [...BUILTIN, SERVER])).toEqual([]);
});

it('연결된 서버가 있고 다른 곳의 자료를 쓰라고 하면 산출물 턴에도 싣는다', () => {
    expect(included('연결된 법령 서버에서 근로기준법 제60조를 찾아 안내문을 html 로 만들어줘', true, [...BUILTIN, SERVER])).toEqual(META);
});

it.each([
    '노션에서 회의록을 가져와 html 로 만들어줘',
    '노션에서 회의록을 읽고 html 로 만들어줘',
    '연동된 캘린더 일정으로 html 시간표를 만들어줘',
    'MCP 로 문서를 읽고 html 로 정리해줘',
    'Fetch the notes from Notion and make an html page',
    'Notionから議事録を取得して HTML にまとめて',
    '从 Notion 获取会议记录并做成 HTML',
    'Hole das Protokoll aus Notion und mach eine HTML-Seite daraus',
])('다른 곳의 자료를 쓰라고 하면 싣는다 — 서버가 아직 붙는 중일 수 있다: %s', (message) => {
    expect(included(message, true)).toEqual(META);
});

it.each([
    '동네 카페 소개 랜딩 페이지를 html 로 만들어줘. 메뉴랑 위치 안내가 있으면 좋겠어.',
    'Make an html landing page from scratch',
    'Erstelle eine HTML-Seite mit einer Liste von Aufgaben',
    '할 일 목록을 추가하고 지울 수 있는 화면을 html 파일로 만들어서 보여줘',
])('산출물만 부탁한 글이다: %s', (message) => {
    expect(included(message, true)).toEqual([]);
});

it('스킬이 꼭 쓰겠다고 묶은 도구는 남는다', () => {
    expect(included(ARTIFACT, true, BUILTIN, [tool('mcp_call')])).toEqual(['mcp_call']);
});

describe('서버 이름을 말한 산출물 턴 — 그 서버 도구는 직접 실리고 메타 도구는 의도로만(2026-12-21)', () => {
    const OD = ['open-design::list_projects', 'open-design::get_artifact'].map(tool);
    const LAW_TOOL = tool('law-mcp::search_law');
    const turn = (message: string, direct: typeof BUILTIN) =>
        selectTurnTools({ allTools: [...BUILTIN, ...OD, LAW_TOOL], merged: [], userMcpAutoOn: direct, message, artifactTurn: true }).map((t) => t.function.name);

    it('직접 실린 서버 도구는 그대로, 메타 도구는 싣지 않는다 — 서버 이름만으로는 의도 패턴에 걸리지 않는다', () => {
        const names = turn('open-design 으로 회사 소개 랜딩 페이지를 html 로 만들어줘', OD);
        expect(names).toEqual(expect.arrayContaining(OD.map((t) => t.function.name)));
        expect(names.filter((n) => META.includes(n as typeof META[number]))).toEqual([]);
    });

    it('이름에 mcp 가 든 서버(law-mcp)를 말하면 그 말이 의도 패턴(\\bmcp\\b)에 걸려 메타 도구도 실린다', () => {
        expect(turn('law-mcp 로 근로기준법 제60조 안내문을 html 로 만들어줘', [LAW_TOOL])).toEqual(expect.arrayContaining(['law-mcp::search_law', ...META]));
    });
});

it('add-on 이 꺼져 있으면 어느 턴에도 싣지 않는다', () => {
    __setChatTurnIntegrationsForTest([]);
    expect(included(ARTIFACT, true)).toEqual([]);
    expect(included('안녕', false)).toEqual([]);
});

describe('연결된 서버 목록(userSystemPromptPart) — 두 메타 도구가 이 턴에 실릴 때만', () => {
    const listConnectedServers = jest.fn(async () => ({ rows: [{
        id: 's1', name: 'law-mcp', catalogDescription: null, extensionDescription: null, title: null,
        serverDescription: '법령 검색', instructionsLine: null, toolNames: [],
    }], total: 1 }));
    const turnTools = (message: string, artifactTurn: boolean) =>
        selectTurnTools({ allTools: BUILTIN, merged: [], userMcpAutoOn: [], message, artifactTurn }).map((t) => t.function.name);
    const part = (toolNames: readonly string[]) => mcp.userSystemPromptPart!({ userId: 'u1', toolNames });

    beforeEach(() => { listConnectedServers.mockClear(); setConnectedServerSource({ listConnectedServers }); });
    afterEach(() => setConnectedServerSource(null));

    it('일반 턴 — 목록을 싣는다', async () => {
        expect(await part(turnTools('민법 제750조 내용 알려줘', false))).toContain('- law-mcp: 법령 검색');
    });

    it('의도 없는 산출물 턴에는 메타 도구가 빠지므로 목록도 없다 — 조회하지 않는다', async () => {
        expect(await part(turnTools(ARTIFACT, true))).toBeUndefined();
        expect(listConnectedServers).not.toHaveBeenCalled();
    });

    it('다른 곳의 자료를 쓰라는 산출물 턴에는 목록을 싣는다', async () => {
        expect(await part(turnTools('연동된 법령 서버로 근로기준법 안내문을 html 로 만들어줘', true))).toContain('- law-mcp: 법령 검색');
    });

    it('내부 전용 턴은 바깥으로 보내는 mcp_call 을 빼므로 목록도 없다', async () => {
        const internalOnly = turnTools('민법 제750조 내용 알려줘', false).filter((n) => allowedWhenInternalOnly(n));
        expect(internalOnly).not.toContain('mcp_call');
        expect(await part(internalOnly)).toBeUndefined();
    });

    it('도구를 못 쓰는 모델(도구 없음)에도 없다', async () => {
        expect(await part([])).toBeUndefined();
    });

    // 계획 단계는 도구 목록이 정해지기 전이다 — 메타 도구가 빠질 턴에 목록을 알리면 웹 검색만 빠지고 서버도 못 부른다.
    describe('계획 단계 문맥(plannerContextPart) — 도구 선별과 같은 판정', () => {
        const planner = (message: string, artifact: boolean, turn?: object) => mcp.plannerContextPart!({ userId: 'u1', message, artifact, turn });

        it.each([
            ['일반 턴', '민법 제750조 내용 알려줘', false],
            ['인사', '안녕', false],
            ['의도 없는 산출물 턴', ARTIFACT, true],
            ['자료를 정리하는 보고서 턴', '근로기준법 개정 내용을 보고서로 정리해줘', true],
            ['다른 곳의 자료를 쓰라는 산출물 턴', '연동된 법령 서버로 근로기준법 안내문을 html 로 만들어줘', true],
        ])('%s: 메타 도구가 실리는 턴에만, 본 모델이 받는 것과 같은 글을 낸다', async (_what, message, artifact) => {
            const tools = turnTools(message, artifact);
            expect(await planner(message, artifact)).toBe(await part(tools));
            expect((await planner(message, artifact)) !== undefined).toBe(META.every((m) => tools.includes(m)));
        });

        it('의도 없는 산출물 턴에는 조회하지 않는다', async () => {
            expect(await planner(ARTIFACT, true)).toBeUndefined();
            expect(listConnectedServers).not.toHaveBeenCalled();
        });

        it('연결된 서버가 없으면 없다', async () => {
            listConnectedServers.mockResolvedValueOnce({ rows: [], total: 0 });
            expect(await planner('민법 제750조 내용 알려줘', false)).toBeUndefined();
        });

        it('목록을 끄면(MCP_CONNECTED_SERVERS_MAX=0) 계획 단계에도 없다', async () => {
            const limits = MCP_CONNECTED_SERVERS as { MAX_SERVERS: number };
            const kept = limits.MAX_SERVERS;
            limits.MAX_SERVERS = 0;
            try {
                expect(await planner('민법 제750조 내용 알려줘', false)).toBeUndefined();
            } finally {
                limits.MAX_SERVERS = kept;
            }
            expect(listConnectedServers).not.toHaveBeenCalled();
        });

        it('한 요청에서 계획 단계와 시스템 프롬프트가 목록을 한 번만 조회한다 — 다른 요청은 다시 조회한다', async () => {
            const [turn, tools] = [{}, turnTools('민법 제750조 내용 알려줘', false)];
            const planned = await planner('민법 제750조 내용 알려줘', false, turn);
            expect(await mcp.userSystemPromptPart!({ userId: 'u1', toolNames: tools, turn })).toBe(planned);
            expect(listConnectedServers).toHaveBeenCalledTimes(1);
            await planner('민법 제750조 내용 알려줘', false, {});
            expect(listConnectedServers).toHaveBeenCalledTimes(2);
        });
    });
});

describe('사용자별 조각 — 연결된 서버 목록 뒤에 서버별 산출물 안내(2026-12-21)', () => {
    const rows = (names: string[]) => names.map((name, i) => ({
        id: `s${i}`, name, catalogDescription: null, extensionDescription: null, title: null,
        serverDescription: `${name} 소개`, instructionsLine: null, toolNames: [],
    }));
    const useServers = (names: string[]) => {
        setConnectedServerSource({ listConnectedServers: async () => ({ rows: rows(names), total: names.length }) });
        setServerGuideSource({ listConnectedServerNames: async () => names });
    };
    const turnTools = (message: string, artifactTurn: boolean, allTools = BUILTIN) =>
        selectTurnTools({ allTools, merged: [], userMcpAutoOn: [], message, artifactTurn }).map((t) => t.function.name);
    const GUIDE = SERVER_ARTIFACT_GUIDES['open-design'];

    afterEach(() => { setConnectedServerSource(null); setServerGuideSource(null); });

    it('그 서버가 있는 사용자 — 목록 다음에 안내(산출물 안내가 실린 턴)', async () => {
        useServers(['law-mcp', 'open-design']);
        const out = await mcp.userSystemPromptPart!({ userId: 'u1', toolNames: turnTools('민법 제750조 알려줘', false), language: 'ko', artifactGuide: true });
        expect(out).toContain('- open-design: open-design 소개');
        expect(out!.endsWith(`</mcp_server_list>\n\n${GUIDE.ko}`)).toBe(true);
    });

    it('산출물 안내가 없는 턴이면 목록만(종전과 같은 글)', async () => {
        useServers(['open-design']);
        const toolNames = turnTools('민법 제750조 알려줘', false);
        const withoutFlag = await mcp.userSystemPromptPart!({ userId: 'u1', toolNames });
        expect(await mcp.userSystemPromptPart!({ userId: 'u1', toolNames, language: 'ko', artifactGuide: false })).toBe(withoutFlag);
        expect(withoutFlag).not.toContain(GUIDE.ko);
    });

    it('그 서버가 없는 사용자 — 목록에도 안내에도 그 서버 이름이 없다', async () => {
        useServers(['law-mcp']);
        const out = await mcp.userSystemPromptPart!({ userId: 'u1', toolNames: turnTools('민법 제750조 알려줘', false), language: 'ko', artifactGuide: true });
        expect(out).toContain('law-mcp');
        expect(out).not.toContain('open-design');
    });

    it('연결된 서버 목록을 꺼도(조회처 없음) 서버별 안내는 따로 판정한다', async () => {
        setServerGuideSource({ listConnectedServerNames: async () => ['open-design'] });
        expect(await mcp.userSystemPromptPart!({ userId: 'u1', toolNames: META, language: 'en', artifactGuide: true })).toBe(GUIDE.en);
    });

    it('그 서버가 풀에 있어도 의도 없는 산출물 턴은 메타 도구가 빠져 목록도 안내도 없다 — 조회하지 않는다(2026-12-21)', async () => {
        const listConnectedServers = jest.fn(async () => ({ rows: rows(['law-mcp', 'open-design']), total: 2 }));
        const listConnectedServerNames = jest.fn(async () => ['law-mcp', 'open-design']);
        setConnectedServerSource({ listConnectedServers });
        setServerGuideSource({ listConnectedServerNames });
        const toolNames = turnTools(ARTIFACT, true, [...BUILTIN, tool('open-design::list_projects'), tool('law-mcp::search_law')]);
        expect(toolNames.filter((n) => META.includes(n as typeof META[number]))).toEqual([]);
        expect(await mcp.userSystemPromptPart!({ userId: 'u1', toolNames, language: 'ko', artifactGuide: true })).toBeUndefined();
        expect(listConnectedServers).not.toHaveBeenCalled();
        expect(listConnectedServerNames).not.toHaveBeenCalled();
    });

    it('다른 곳의 자료를 쓰라는 산출물 턴이면 목록 다음에 안내를 싣는다', async () => {
        useServers(['law-mcp', 'open-design']);
        const toolNames = turnTools('노션에서 회의록을 읽고 html 로 만들어줘', true, [...BUILTIN, tool('open-design::list_projects')]);
        expect(toolNames).toEqual(expect.arrayContaining(META));
        const out = await mcp.userSystemPromptPart!({ userId: 'u1', toolNames, language: 'ko', artifactGuide: true });
        expect(out).toContain('- law-mcp: law-mcp 소개');
        expect(out!.endsWith(`</mcp_server_list>\n\n${GUIDE.ko}`)).toBe(true);
    });

    it('서버 이름을 말한 산출물 턴 — 목록은 없고(메타 도구 없음) 직접 실린 그 서버의 안내만 싣는다', async () => {
        useServers(['law-mcp', 'open-design']);
        const od = tool('open-design::list_projects');
        const toolNames = selectTurnTools({
            allTools: [...BUILTIN, od, tool('law-mcp::search_law')], merged: [], userMcpAutoOn: [od],
            message: 'open-design 으로 회사 소개 랜딩 페이지를 html 로 만들어줘', artifactTurn: true,
        }).map((t) => t.function.name);
        expect(toolNames).toContain('open-design::list_projects');
        expect(await mcp.userSystemPromptPart!({ userId: 'u1', toolNames, language: 'ko', artifactGuide: true })).toBe(GUIDE.ko);
    });
});
