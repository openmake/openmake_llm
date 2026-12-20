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

it('그 밖의 턴에는 늘 싣는다', () => {
    expect(included(ARTIFACT, false)).toEqual(META);
    expect(included('오늘 할 일 정리하는 법 알려줘', false)).toEqual(META);
});

it('쓸 수 있는 서버가 있으면 산출물 턴에도 싣는다 — 이 턴에 그 서버의 도구가 실리지 않았어도', () => {
    expect(included(ARTIFACT, true, [...BUILTIN, SERVER])).toEqual(META);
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

    it('찾아볼 서버가 없는 산출물 턴(#2134)에는 메타 도구가 빠지므로 목록도 없다 — 조회하지 않는다', async () => {
        expect(await part(turnTools(ARTIFACT, true))).toBeUndefined();
        expect(listConnectedServers).not.toHaveBeenCalled();
    });

    it('내부 전용 턴은 바깥으로 보내는 mcp_call 을 빼므로 목록도 없다', async () => {
        const internalOnly = turnTools('민법 제750조 내용 알려줘', false).filter((n) => allowedWhenInternalOnly(n));
        expect(internalOnly).not.toContain('mcp_call');
        expect(await part(internalOnly)).toBeUndefined();
    });

    it('도구를 못 쓰는 모델(도구 없음)에도 없다', async () => {
        expect(await part([])).toBeUndefined();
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

    it('서버 도구가 풀에 있는 사용자의 산출물 턴(#2134 — 메타 도구 실림)에도 싣는다', async () => {
        useServers(['open-design']);
        const toolNames = turnTools(ARTIFACT, true, [...BUILTIN, tool('open-design::list_projects')]);
        expect(toolNames).toEqual(expect.arrayContaining(META));
        expect(await mcp.userSystemPromptPart!({ userId: 'u1', toolNames, language: 'ko', artifactGuide: true })).toContain(GUIDE.ko);
    });
});
