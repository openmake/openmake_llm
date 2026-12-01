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
