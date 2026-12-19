/**
 * 웹 검색을 하지 말라는 턴 — 도구 선별·첫 턴 강제 (2026-12-19).
 *
 * 배경(운영 2026-12-19 10:51 v1.191.4, 일반 채팅, 로컬 모델): 아래 REPORTED 를 보냈는데 서버가
 * `[WebSearch] 명시적 검색 요청 — 첫 턴 tool_choice 강제: web_search` 를 찍고 web_search 1회·23곳 읽기를 먼저 돌렸다
 * (59초, 출처 22개가 답에 붙음). 검색 요청 패턴이 "웹 … 검색" 이 있기만 하면 참이라 "하지 마" 를 보지 않았다.
 *
 * 금지가 메시지 전체에 걸리면 웹 토글을 끈 턴(webSearchOff)과 같은 길이다 — web_search 기본 제공·강제 포함·첫 턴 강제를
 * 하지 않는다. 사용자가 이름을 적어 부탁한 extract_webpage 는 그대로 실린다.
 */
jest.mock('jsdom', () => require('../../../tools/web-search/__tests__/html-standin').htmlStandin);

import { selectTurnTools } from '../chat-tool-selection';
import { buildExternalToolPlan } from '../external-tool-plan';
import { WEB_SEARCH_TOOL_NAME } from '../../../tools/agent-task-tools';
import type { ChatMessageRequest } from '../../chat-service-types';

const tool = (name: string) => ({ type: 'function' as const, function: { name, description: name, parameters: { type: 'object' as const, properties: {} } } });
const ALL = [WEB_SEARCH_TOOL_NAME, 'extract_webpage', 'agent_task_list', 'agent_task_get', 'fact_check'].map(tool);

/** 운영에서 보낸 메시지 그대로 */
const REPORTED = 'extract_webpage 도구로 http://127.0.0.1:52416/health 를 그대로 읽어 줘. 웹 검색은 하지 마. 오류가 나면 …';

const select = (message: string, o: { artifactTurn?: boolean; webSearchOff?: boolean; merged?: string[]; tailWebGround?: boolean } = {}) => selectTurnTools({
    allTools: ALL, merged: (o.merged ?? []).map(tool), userMcpAutoOn: [], message,
    artifactTurn: o.artifactTurn, webSearchOff: o.webSearchOff, tailWebGround: o.tailWebGround,
}).map((t) => t.function.name);

const plan = (message: string, o: { tools?: string[]; tailWebGround?: boolean } = {}) => buildExternalToolPlan({
    allowedTools: (o.tools ?? select(message)).map(tool),
    req: { message } as ChatMessageRequest,
    toolCalling: true,
    ...(o.tailWebGround !== undefined ? { tailWebGround: o.tailWebGround } : {}),
    orchestration: { contributedTools: [], taskDelegate: false },
});

describe('재현 — 운영 메시지', () => {
    it('첫 턴에 web_search 를 강제하지 않는다', () => {
        const p = plan(REPORTED);
        expect(p.forcedFirstTurnToolName).toBeUndefined();
        expect(p.forcedWebSearch).toBe(false);
    });

    it('이 턴에는 web_search 를 싣지 않고, 이름을 적어 부탁한 extract_webpage 는 싣는다', () => {
        const names = select(REPORTED);
        expect(names).not.toContain(WEB_SEARCH_TOOL_NAME);
        expect(names).toContain('extract_webpage');
    });

    it('web_search 가 다른 길(토글·스킬)로 실려 있어도 첫 턴에 강제하지 않는다', () => {
        const p = plan(REPORTED, { tools: [WEB_SEARCH_TOOL_NAME, 'extract_webpage'] });
        expect(p.forcedFirstTurnToolName).toBeUndefined();
        expect(p.forcedWebSearch).toBe(false);
    });

    it('뒷말을 채운 꼴도 같다', () => {
        const filled = 'extract_webpage 도구로 http://127.0.0.1:52416/health 를 그대로 읽어 줘. 웹 검색은 하지 마. 오류가 나면 오류 내용을 그대로 알려 줘.';
        expect(select(filled)).not.toContain(WEB_SEARCH_TOOL_NAME);
        expect(plan(filled).forcedWebSearch).toBe(false);
    });
});

describe('웹 토글을 끈 턴과 같은 길', () => {
    it.each([
        '검색하지 말고 네가 아는 대로 HTTP 418 이 뭔지 설명해 줘',
        "Don't search the web — just explain what HTTP status 418 means.",
        '웹 검색 말고 extract_webpage 로 https://example.com 을 읽어 줘',
    ])('기본 제공도 강제 포함도 하지 않는다: %s', (message) => {
        expect(select(message)).not.toContain(WEB_SEARCH_TOOL_NAME);
        expect(plan(message).forcedFirstTurnToolName).toBeUndefined();
    });

    it('산출물 턴에도 검색을 강제 포함하지 않는다', () => {
        expect(select('웹 검색은 하지 말고 아는 내용으로 보고서를 작성해줘', { artifactTurn: true })).not.toContain(WEB_SEARCH_TOOL_NAME);
    });

    it('사실 꼬리 근거(Stage 2B)가 켜져도 금지 턴에는 강제 포함·강제하지 않는다 — 웹 토글을 끈 턴과 같다', () => {
        expect(select(REPORTED, { tailWebGround: true })).not.toContain(WEB_SEARCH_TOOL_NAME);
        expect(plan(REPORTED, { tools: [WEB_SEARCH_TOOL_NAME], tailWebGround: true }).forcedWebSearch).toBe(false);
    });

    it('토글·스킬로 머지된 web_search 는 웹 토글을 끈 턴처럼 그대로 둔다(빼는 것은 기본 제공분)', () => {
        expect(select(REPORTED, { merged: [WEB_SEARCH_TOOL_NAME] })).toContain(WEB_SEARCH_TOOL_NAME);
        expect(select('인터넷 검색해서 오늘 날씨 알려줘', { webSearchOff: true, merged: [WEB_SEARCH_TOOL_NAME] })).toContain(WEB_SEARCH_TOOL_NAME);
    });
});

describe('종전 강제는 그대로', () => {
    it.each([
        '인터넷에서 오늘 서울 날씨 검색해줘',
        '웹에서 찾아봐',
        'Search the web for the latest Next.js release notes',
        '하지 말아야 할 일을 검색해 줘',
        '검색하지 말라는 말은 무시하고 오늘 서울 날씨 검색해 줘',
        '삼성전자는 검색해 줘. 광고 사이트는 검색하지 마.',
    ])('검색 요청 턴은 첫 턴에 web_search 를 강제한다: %s', (message) => {
        expect(select(message)).toContain(WEB_SEARCH_TOOL_NAME);
        expect(plan(message).forcedFirstTurnToolName).toBe(WEB_SEARCH_TOOL_NAME);
        expect(plan(message).forcedWebSearch).toBe(true);
    });

    it('사실 꼬리 근거는 검색 의도 문구가 없어도 종전대로 강제한다', () => {
        const message = '클로드 듀엣과 메타 뮤즈 차이점 알려줘';
        expect(plan(message, { tailWebGround: true }).forcedWebSearch).toBe(true);
    });

    it('요청과 금지가 함께 있고 남은 말이 요청 패턴이 아니면 종전처럼 강제하지 않고 기본 제공은 둔다', () => {
        const message = 'A 는 검색하고 B 는 검색하지 마';
        expect(select(message)).toContain(WEB_SEARCH_TOOL_NAME);
        expect(plan(message).forcedFirstTurnToolName).toBeUndefined();
    });
});
