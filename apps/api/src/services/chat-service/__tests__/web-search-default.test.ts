/**
 * web_search 기본 제공 (2026-12-15).
 *
 * 배경(운영 2026-12-15): "클로드 듀엣과 메타 뮤즈 차이점 알려줘" 를 4번 물었는데 web_search 가 한 번도 실리지 않았다 —
 * 검색 의도 문구("검색해줘"·"조사해줘"·시점어)에 걸리지 않는 비교 질문이라 도구 목록에 없었고, 모델은 주소를 짐작해
 * extract_webpage 만 되풀이했다. 검색이 필요한지는 문구 목록이 아니라 모델이 판단하게 기본으로 싣는다.
 * 빼는 것은 산출물 턴(상시 도구가 산출물 대신 불리던 통제실험)과 요청이 명시적으로 끈 턴뿐이다.
 */
jest.mock('jsdom', () => require('../../../tools/web-search/__tests__/html-standin').htmlStandin);

import { selectTurnTools } from '../chat-tool-selection';
import { buildExternalToolPlan } from '../external-tool-plan';
import { CHAT_ALWAYS_ON_TOOL_NAMES, WEB_SEARCH_TOOL_NAME } from '../../../tools/agent-task-tools';
import { ARTIFACT_REQUEST_SUPPRESSED_TOOLS } from '../../../config/runtime-limits';
import type { ChatMessageRequest } from '../../chat-service-types';

const tool = (name: string) => ({ type: 'function' as const, function: { name, description: name, parameters: { type: 'object' as const, properties: {} } } });
const ALL = [WEB_SEARCH_TOOL_NAME, 'extract_webpage', 'agent_task_list', 'agent_task_get', 'fact_check'].map(tool);

const select = (message: string, o: { artifactTurn?: boolean; webSearchOff?: boolean; merged?: string[] } = {}) => selectTurnTools({
    allTools: ALL, merged: (o.merged ?? []).map(tool), userMcpAutoOn: [], message, artifactTurn: o.artifactTurn, webSearchOff: o.webSearchOff,
}).map((t) => t.function.name);

describe('web_search 기본 제공', () => {
    it('검색 의도 문구가 없는 비교 질문에도 web_search 가 실린다', () => {
        expect(select('클로드 듀엣과 메타 뮤즈 차이점 알려줘')).toContain(WEB_SEARCH_TOOL_NAME);
        expect(select('How is Claude Duet different from Meta Muse?')).toContain(WEB_SEARCH_TOOL_NAME);
        expect(select('안녕! 오늘 기분 어때?')).toContain(WEB_SEARCH_TOOL_NAME);
    });

    it('산출물 턴에는 기본으로 싣지 않는다 — 검색 의도가 있으면 실린다(보고서 조사)', () => {
        expect(select('간단한 할 일 앱을 HTML 아티팩트로 만들어줘', { artifactTurn: true })).not.toContain(WEB_SEARCH_TOOL_NAME);
        expect(select('최신 AI 동향을 검색해서 보고서로 작성해줘', { artifactTurn: true })).toContain(WEB_SEARCH_TOOL_NAME);
    });

    it('요청이 명시적으로 끄면 검색 의도 문구가 있어도 싣지 않는다', () => {
        expect(select('클로드 듀엣과 메타 뮤즈 차이점 알려줘', { webSearchOff: true })).not.toContain(WEB_SEARCH_TOOL_NAME);
        expect(select('인터넷 검색해서 오늘 날씨 알려줘', { webSearchOff: true })).not.toContain(WEB_SEARCH_TOOL_NAME);
    });

    it('머지(토글·스킬)로 온 web_search 와 겹쳐 두 번 싣지 않는다', () => {
        const names = select('클로드 듀엣과 메타 뮤즈 차이점 알려줘', { merged: [WEB_SEARCH_TOOL_NAME] });
        expect(names.filter((n) => n === WEB_SEARCH_TOOL_NAME)).toHaveLength(1);
    });

    it('찾기·읽기가 한 벌로 상시 목록에 있다', () => {
        expect(CHAT_ALWAYS_ON_TOOL_NAMES).toEqual(expect.arrayContaining([WEB_SEARCH_TOOL_NAME, 'extract_webpage']));
    });

    it('산출물 억제 목록에는 넣지 않는다 — 넣으면 검색 의도로 실린 web_search 까지 지워진다', () => {
        expect(ARTIFACT_REQUEST_SUPPRESSED_TOOLS).not.toContain(WEB_SEARCH_TOOL_NAME);
        // 억제 목록 = 상시 목록 − web_search (agent-task-tools 의 불변식)
        expect([...ARTIFACT_REQUEST_SUPPRESSED_TOOLS].sort())
            .toEqual(CHAT_ALWAYS_ON_TOOL_NAMES.filter((n) => n !== WEB_SEARCH_TOOL_NAME).sort());
    });

    it('검색 의도가 없는 턴은 첫 턴 tool_choice 를 강제하지 않는다 — 부를지는 모델이 정한다', () => {
        const message = '클로드 듀엣과 메타 뮤즈 차이점 알려줘';
        const tools = select(message).map(tool);
        const p = buildExternalToolPlan({
            allowedTools: tools, req: { message } as ChatMessageRequest, toolCalling: true,
            orchestration: { contributedTools: [], taskDelegate: false },
        });
        expect(p.tools.map((t) => t.function.name)).toContain(WEB_SEARCH_TOOL_NAME);
        expect(p.forcedFirstTurnToolName).toBeUndefined();
        expect(p.forcedWebSearch).toBe(false);
    });
});
