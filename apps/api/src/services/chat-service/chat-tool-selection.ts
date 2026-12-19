/**
 * 채팅 턴 도구 선별 (F26.2 분리) — 상시 노출(always-on)·의도 턴 강제 포함을 결정한다.
 *
 * ChatService.getAllowedTools 에서 옮긴 순수 판정(로깅만 부수효과): 토글·스킬 머지(merged)와 사용자 MCP 자동 노출
 * 결과를 받아 이 턴에 모델에 실을 도구 목록을 돌려준다. 도구 선택 평가(evaluation/tool-selection-evaluator)가
 * 운영과 같은 판정으로 노출 누락·과다 회귀를 잡는다.
 *
 * @module services/chat-service/chat-tool-selection
 */
import { detectInstallIntent, type InstallTalk } from './install-intent';
import { INSTALL_TOOL_NAME } from '../../config/install';
import { CHAT_ALWAYS_ON_TOOL_NAMES, WEB_SEARCH_TOOL_NAME } from '../../tools/agent-task-tools';
import { getActiveChatTurnIntegrations } from './turn-integrations';
import { OPS_METRICS_TOOL_ENABLED, OPS_METRICS_INTENT_PATTERNS } from '../../config/ops-metrics';
import {
    PLAN_INTENT_PATTERNS,
    CHAT_TOOL_INTENT_GATE_ENABLED, AGENT_TASK_INTENT_PATTERNS,
} from '../../config/runtime-limits';
import { webSearchDirectiveOf } from '../../tools/web-search/search-directive';
import { createLogger } from '../../utils/logger';
import type { ToolDefinition } from '../../llm';

const logger = createLogger('ChatService');

export function selectTurnTools(params: {
    /** 역할 필터를 지난 전체 도구 */
    allTools: ToolDefinition[];
    /** 사용자 토글·프로파일 필수·스킬 바인딩 머지 결과 */
    merged: ToolDefinition[];
    /** 설치한 사용자 MCP 자동 노출분 */
    userMcpAutoOn: ToolDefinition[];
    message?: string;
    /** 이 대화에서 이어지고 있는 설치 이야기 — 후보 목록에서 고르는 턴인지 본다 */
    installTalk?: InstallTalk;
    tailWebGround?: boolean;
    /** 산출물을 이 답변에 바로 쓰는 턴 */
    artifactTurn?: boolean;
    /** 요청이 web_search 를 명시적으로 껐다(`enabledTools.web_search === false`) — 기본 제공도 의도 강제 포함도 하지 않는다 */
    webSearchOff?: boolean;
}): ToolDefinition[] {
    const { allTools, merged, userMcpAutoOn, tailWebGround } = params;
    const msg = params.message ?? '';
    // 사용자가 이 턴의 웹 검색을 메시지로 막았다("웹 검색은 하지 마") — 웹 토글을 끈 턴과 같은 길로 보낸다(2026-12-19).
    // 이름을 적어 부탁한 다른 도구(extract_webpage 등)는 그대로 실린다. 판정은 tools/web-search/search-directive.
    const searchDirective = webSearchDirectiveOf(msg);
    const userBlockedSearch = searchDirective === 'prohibited';
    if (userBlockedSearch && params.webSearchOff !== true) {
        logger.info('[WebSearch] 사용자가 이 턴의 웹 검색을 막았다 — web_search 기본 제공·강제 포함 안 함');
    }
    const webSearchOff = params.webSearchOff === true || userBlockedSearch;
    // 토글 없이 항상 제공: 에이전트 작업 조회 + 웹 검색 + (플래그 ON 시) MCP 진행적 공개 메타 도구.
    // 프롬프트 다이어트(2026-09-05): agent_task_list/get 은 작업 상태를 묻는 턴에만 —
    // 7일 실측 호출 0회인데 매 턴 ≈470 토큰. 게이트 OFF 면 종전(상시).
    const agentTaskWanted = !CHAT_TOOL_INTENT_GATE_ENABLED
        || AGENT_TASK_INTENT_PATTERNS.some((re) => re.test(msg));
    // 웹 검색은 기본 능력이다(2026-12-15) — 검색이 필요한지는 문구 목록이 아니라 자기가 모르는 것을 아는 모델이 판단한다.
    // 종전엔 검색 의도 문구("검색해줘"·"조사해줘"·시점어+시세)에 걸린 턴에만 실려, "클로드 듀엣과 메타 뮤즈는 어떻게 달라?"
    // 같은 질문 4번에서 검색이 한 번도 일어나지 않았다(모델이 주소를 짐작해 extract_webpage 만 되풀이). 빼는 것은 두 경우뿐:
    // 산출물 턴(상시 도구가 산출물 대신 불리던 통제실험 — 검색 의도·토글·스킬로 온 web_search 는 아래·merged 로 그대로 남는다)과
    // 요청이 명시적으로 끈 턴(웹 토글을 끈 턴·사용자가 메시지로 막은 턴).
    const webSearchByDefault = params.artifactTurn !== true && !webSearchOff;
    const baseAlwaysOn = CHAT_ALWAYS_ON_TOOL_NAMES.filter((n) =>
        (agentTaskWanted || !n.startsWith('agent_task_')) && (webSearchByDefault || n !== WEB_SEARCH_TOOL_NAME));
    // MCP 메타 도구(F13.2 진행적 공개)는 MCP 런타임 add-on 이 `forceIncludeTools` 로 실어 준다 —
    // Base 는 그 도구 이름도, 노출 조건도 알지 않는다 (2026-09-19).
    const alwaysOnNames: string[] = baseAlwaysOn;
    const alwaysOn = allTools.filter(t =>
        alwaysOnNames.includes(t.function.name) && !merged.some(m => m.function.name === t.function.name));
    // merged ∪ alwaysOn ∪ userMcpAutoOn — 이름 기준 중복 제거.
    const seen = new Set([...merged, ...alwaysOn].map(t => t.function.name));
    const combined = [...merged, ...alwaysOn, ...userMcpAutoOn.filter(t => !seen.has(t.function.name))];
    logger.debug(`MCP 도구 머지: all=${allTools.length} merged=${merged.length} alwaysOn=${alwaysOn.length} userMcpAutoOn=${userMcpAutoOn.length}`);

    // 통합(add-on)이 의도 턴에 요구하는 도구를 강제 포함한다 — cap/relevance 선택에서 누락돼도
    // 그 통합의 렌더 체인(도구포함→tool_choice강제→블록주입)이 끊기지 않게 한다.
    let finalCombined = combined;
    const turn = { toolNames: allTools.map((t) => t.function.name), artifact: params.artifactTurn === true };
    for (const integration of getActiveChatTurnIntegrations()) {
        for (const { nameIncludes, reason } of integration.forceIncludeTools?.(msg, turn) ?? []) {
            const t = allTools.find((x) => x.function.name.includes(nameIncludes));
            if (t && !finalCombined.some((x) => x.function.name === t.function.name)) {
                finalCombined = [...finalCombined, t];
                logger.info(`[Integration:${integration.id}] ${reason} — ${nameIncludes} 강제 포함`);
            }
        }
    }
    // 명시적 웹 검색 요청이면 web_search 를 강제 포함한다 — 기본 제공에서 빠지는 산출물 턴("검색해서 보고서 작성해")에도
    // 검색이 실리게 한다(2026-07-17 Discord: 도구가 목록에 없어 모델이 "검색 불가" 로 답하던 결함). 포함되면 외부 경로의
    // 첫 턴 tool_choice 강제(external-tool-plan)까지 연쇄 작동한다. 요청이 명시적으로 끈 턴은 넣지 않는다(사전 검색과 같은 기준).
    // 검색 요청은 하지 말라는 말 안의 "웹 검색" 을 요청으로 읽지 않는 판정(search-directive)으로 본다.
    if (!webSearchOff && (searchDirective === 'requested' || tailWebGround === true)) {
        const ws = allTools.find((x) => x.function.name === WEB_SEARCH_TOOL_NAME);
        if (ws && !finalCombined.some((x) => x.function.name === ws.function.name)) {
            finalCombined = [...finalCombined, ws];
            logger.info(tailWebGround === true
                ? '[TailGate] Stage 2B factual tail — web_search 강제 포함'
                : '[WebSearch] 명시적 검색 요청 — web_search 강제 포함');
        }
    }
    // 명시적 계획수립 요청이면 create_plan 을 강제 포함한다 — create_plan(review role
    // 소비처)은 always-on 도, 스킬 바인딩도, 토글 UI 도 없어 채팅에서 도달 불가능하던
    // 갭 차단 (web_search 강제 포함과 동일 선례). 포함되면 외부 경로의 첫 턴
    // tool_choice 강제(external-tool-plan)까지 연쇄 작동한다.
    if (PLAN_INTENT_PATTERNS.some((re) => re.test(msg))) {
        const cp = allTools.find((x) => x.function.name === 'create_plan');
        if (cp && !finalCombined.some((x) => x.function.name === cp.function.name)) {
            finalCombined = [...finalCombined, cp];
            logger.info('[PlanMode] 계획수립 의도 — create_plan 강제 포함');
        }
    }
    // 설치 요청 턴에만 설치 도구를 싣는다 — 상시 노출이 아니고 토글도 없어, 싣지 않으면 모델이 다른 도구로 이탈한다
    if (detectInstallIntent(msg, params.installTalk).expose) {
        const it = allTools.find((x) => x.function.name === INSTALL_TOOL_NAME);
        if (it && !finalCombined.some((x) => x.function.name === it.function.name)) {
            finalCombined = [...finalCombined, it];
            logger.info(`[Install] 설치 요청 — ${INSTALL_TOOL_NAME} 포함`);
        }
    }
    // 운영 지표 도구는 관리자 + 운영 질의 의도 턴에만(상시 노출 금지 — 프롬프트 다이어트).
    // allTools 는 이미 역할 필터를 지났으므로 비관리자에겐 애초에 없다(2차 방어는 실행 게이트).
    if (OPS_METRICS_TOOL_ENABLED && OPS_METRICS_INTENT_PATTERNS.some((re) => re.test(msg))) {
        const om = allTools.find((x) => x.function.name === 'ops_metrics');
        if (om && !finalCombined.some((x) => x.function.name === om.function.name)) {
            finalCombined = [...finalCombined, om];
            logger.info('[OpsMetrics] 운영 질의 의도 — ops_metrics 포함');
        }
    }
    return finalCombined;
}
