/**
 * MCP 런타임의 채팅 턴 통합 — 진행적 공개 메타 도구 노출 (2026-09-19).
 *
 * 종전에는 Base 의 `chat-tool-selection` 이 `MCP_META_TOOL_NAMES` 를 직접 always-on 목록에 넣었다.
 * 도구 이름과 노출 조건은 이 add-on 의 것이므로 Base 확장점(`forceIncludeTools`)으로 옮겼다.
 * 도구 훅은 순수 함수다 — 프롬프트 지문·평가 하네스가 이 결과에 의존한다. 연결된 서버 목록(`userSystemPromptPart`·`plannerContextPart`)만 DB 를 읽는다.
 *
 * @module addons/mcp-runtime/chat-integration
 */
import type { ChatTurnIntegration } from '../../services/chat-service/turn-integrations';
import { MCP_PROGRESSIVE_DISCLOSURE_ENABLED, MCP_RESOURCE_INTENT_PATTERNS, MCP_USE_INTENT_PATTERNS, CHAT_TOOL_INTENT_GATE_ENABLED } from '../../config/runtime-limits';
import { MCP_META_TOOL_NAMES, MCP_RESOURCE_META_TOOL_NAMES } from './mcp-meta-tools';
import { canReachServers, connectedServersPrompt, connectedServersPromptOfTurn } from './connected-servers';
import { serverGuidesPrompt } from './server-guides';

/** PURE: 이 턴에 두 메타 도구를 싣는가 — 도구 선별(`forceIncludeTools`)과 계획 단계 문맥(`plannerContextPart`)이 함께 쓰는 규칙 */
function metaToolsWanted(message: string, artifact: boolean): boolean {
    return MCP_PROGRESSIVE_DISCLOSURE_ENABLED && (!artifact || MCP_USE_INTENT_PATTERNS.some((re) => re.test(message)));
}

export const mcpRuntimeChatIntegration: ChatTurnIntegration = {
    id: 'mcp-runtime',
    /**
     * 메타 도구는 플래그가 켜져 있으면 상시, resources/prompts 메타 도구(F13.2)는 의도 턴에만
     * (상시 노출은 프롬프트 팽창 — 게이트 OFF 면 의도 판정 없이 포함).
     *
     * 산출물을 바로 쓰는 턴(보고서 턴 포함)에는 다른 곳의 자료를 쓰라고 한 때만 싣는다 — 로컬 모델은 이 도구들이 보이면
     * 산출물 대신 먼저 불러 본다(2026-12-01 실측: 첫 턴에 도구를 부른 비율 38%, 빼면 11%). 종전엔 사용자가 부를 수 있는 서버
     * 도구가 하나라도 있으면 실었는데, 그러면 산출물과 무관한 연결된 서버를 불렀다(2026-12-21 실측: 법령 서버를 연결한 사용자의
     * 산출물 4건 중 3건이 그 서버 호출). 서버 이름을 말한 턴은 그 서버 도구가 직접 실리므로(`selectUserMcpAutoOn`) 메타 도구가 없어도 부른다.
     * 메타 도구가 빠지면 연결된 서버 목록·서버별 안내도 빠진다(아래 `userSystemPromptPart` — 두 메타 도구를 따른다).
     */
    forceIncludeTools(message, { artifact }) {
        if (!metaToolsWanted(message, artifact)) return [];
        const resourceWanted = !CHAT_TOOL_INTENT_GATE_ENABLED || MCP_RESOURCE_INTENT_PATTERNS.some((re) => re.test(message));
        const names = [...MCP_META_TOOL_NAMES, ...(resourceWanted ? MCP_RESOURCE_META_TOOL_NAMES : [])];
        return names.map(name => ({ nameIncludes: name, reason: 'mcp-progressive-disclosure' }));
    },
    /**
     * 연결된 서버의 짧은 목록 — 메시지에 서버 이름이 없어도 모델이 같은 턴에 메타 도구로 골라 부를 수 있게.
     * 두 메타 도구가 이 턴에 실릴 때만 싣는다(산출물 턴 규칙·내부 전용 턴·도구를 못 쓰는 모델에서 빠지면 목록도 뺀다).
     * 그 뒤에 서버별 산출물 안내 — 그 서버를 이 턴에 부를 수 있고 산출물 안내가 실린 턴에만(`server-guides`).
     */
    async userSystemPromptPart({ userId, toolNames, language, artifactGuide, turn }) {
        const [servers, guides] = await Promise.all([
            canReachServers(toolNames) ? connectedServersPromptOfTurn(userId, turn) : undefined,
            serverGuidesPrompt({ userId, toolNames, language, artifactGuide }),
        ]);
        const parts = [servers, guides].filter((p): p is string => !!p);
        return parts.length > 0 ? parts.join('\n\n') : undefined;
    },
    /**
     * 계획 단계에 같은 목록을 알린다 — 연결된 서버가 다루는 자료를 찾는 요청에 웹 검색을 먼저 붙이지 않게(2026-12-21 운영: "근로기준법
     * 연차휴가 조문 찾아줘" 5/5 가 웹 검색 8건을 받고 법령 서버는 1/5 만 불렀다). 도구 목록이 정해지기 전이라 도구 선별과 같은 규칙
     * (`metaToolsWanted`)으로 판정한다 — 메타 도구가 빠질 턴에 목록을 알리면 웹 검색만 사라진다.
     */
    async plannerContextPart({ userId, message, artifact, turn }) {
        return metaToolsWanted(message, artifact) ? connectedServersPromptOfTurn(userId, turn) : undefined;
    },
    /**
     * 에이전트 작업 — 목록이 실릴 사용자(연결된 서버가 하나 이상)의 작업에만 두 메타 도구를 싣는다. 작업 도구는 목표 낱말로 골라서
     * 목표에 서버 이름이 없으면 서버에 닿을 길이 없었다. 두 도구를 다 실을 수 있을 때만(정책 none·내부 전용이면 이미 빠져 있다) —
     * 그러면 위 `userSystemPromptPart` 가 같은 목록을 싣는다. 목록을 끄면(`MCP_CONNECTED_SERVERS_MAX=0`) 도구도 더하지 않는다.
     */
    async agentTaskIncludeTools({ userId, toolNames }) {
        if (!MCP_PROGRESSIVE_DISCLOSURE_ENABLED || !canReachServers(toolNames)) return [];
        return (await connectedServersPrompt(userId)) ? [...MCP_META_TOOL_NAMES] : [];
    },
};
