/**
 * ============================================================
 * External Tool Plan — 채팅 턴의 도구 노출·억제·강제 결정
 * ============================================================
 *
 * external-provider 에서 분리(파일 크기 가드): 의도 프리필터 기반으로
 * "이 턴에 어떤 도구를 노출/억제하고 첫 턴에 무엇을 강제할지"를 한 곳에서 결정한다.
 *
 * - distractor 억제: 아티팩트/보고서 의도 → always-on 조회 도구 제외 (2026-06-23 통제실험)
 * - 통합(add-on) 의도 → 그 통합의 도구 강제(tool_choice), 명시 검색 의도 → web_search 강제
 * - 서브에이전트: delegate_expert · spawn_agents
 * - 오케스트레이션 자동 배정(Stage 1): 토론/작업위임 의도 프리필터 매칭 시에만
 *   start_discussion / delegate_agent_task 노출 (상시 노출 금지 — 도구폭주 방지)
 *
 * @module services/chat-service/external-tool-plan
 */
import { getActiveChatTurnIntegrations } from './turn-integrations';
import {
    ARTIFACT_REQUEST_SUPPRESSED_TOOLS,
    SPAWN_INTENT_PATTERNS, CHAT_TOOL_INTENT_GATE_ENABLED,
    PLAN_INTENT_PATTERNS, CHAT_ASK_USER,
} from '../../config/runtime-limits';
import { INSTALL_TOOL_NAME } from '../../config/install';
import { getTaskSandboxConfig } from '../../config/task-sandbox';
import { hasTaskDelegateIntent, needsTaskSandbox } from '@openmake/config';
import { detectInstallIntent, installTalkOf, picksAfterReading, type InstallIntent } from './install-intent';
import { buildChatDelegateTool } from './chat-delegate';
import { buildAskUserTool } from './ask-user';
import { buildSpawnAgentsTool } from '../agent-spawn/spawn-agents';
import { buildDelegateAgentTaskTool, contributedOrchestrationTools, DELEGATE_AGENT_TASK_TOOL_NAME } from './orchestration-dispatch';
import { isArtifactIntentTurn } from './artifact-intent-turn';
import type { ConfirmedDelegation } from './confirmed-delegation';
export { isArtifactIntentTurn } from './artifact-intent-turn';
import { webSearchDirectiveOf } from '../../tools/web-search/search-directive';
import type { ToolDefinition } from '../../llm';
import type { ToolRequirement } from '../../llm/external-tool-policy';
import type { ChatMessageRequest } from '../chat-service-types';
import { createLogger } from '../../utils/logger';

const logger = createLogger('ChatExternalProvider');

export interface OrchestrationIntents {
    /** 의도 프리필터에 걸린 add-on 기여 도구 이름 (등록 순서) */
    contributedTools: string[];
    taskDelegate: boolean;
}

/** 이 턴에 오케스트레이션 의도가 하나라도 있는가 — 배정 가이드 주입·관측 플래그가 공유 */
export function hasOrchestrationIntent(o: OrchestrationIntents | undefined): boolean {
    return !!o && (o.contributedTools.length > 0 || o.taskDelegate);
}

/** PURE: 오케스트레이션 자동 배정 의도 감지 — 프롬프트 가이드 주입과 도구 노출이 공유. */
export function detectOrchestrationIntents(message: string | undefined): OrchestrationIntents {
    const msg = message ?? '';
    return {
        contributedTools: contributedOrchestrationTools().filter((t) => t.detectIntent(msg)).map((t) => t.name),
        taskDelegate: hasTaskDelegateIntent(msg),
    };
}

/**
 * 이 턴에 실제로 보일 배정 의도 — 맡겨도 할 수 없는 턴이면 위임 도구를 보이지 않는다(위임 확정과 같은 조건, confirmed-delegation).
 * 작업은 로그인한 사용자만 만들 수 있다. 파일·코드 실행은 샌드박스에서만 되지만, 조사처럼 도구만 쓰는 백그라운드 일은 샌드박스 없이도 된다.
 */
export function offeredOrchestration(intents: OrchestrationIntents, req: Pick<ChatMessageRequest, 'message' | 'userId' | 'enabledTools'>): OrchestrationIntents {
    if (!intents.taskDelegate) return intents;
    const offered = !!req.userId && req.userId !== 'guest' && req.enabledTools?.[DELEGATE_AGENT_TASK_TOOL_NAME] !== false
        && (getTaskSandboxConfig().enabled || !needsTaskSandbox(req.message ?? ''));
    return offered ? intents : { ...intents, taskDelegate: false };
}

type PresetToolCalls = ReadonlyArray<{ name: string; args: Record<string, unknown> }>;

const installCalls = (calls: InstallIntent['calls']): PresetToolCalls => calls.map((args) => ({ name: INSTALL_TOOL_NAME, args: { ...args } }));

interface ExternalToolPlan {
    tools: ToolDefinition[];
    /** 첫 턴 tool_choice 강제 대상 (통합 의도 > web_search 우선순위). */
    forcedFirstTurnToolName?: string;
    /** 첫 턴 강제가 검색 의도(명시적 검색 요청·사실 꼬리 근거)에서 왔는가 — 서버 사전 검색이 대신할 수 있는 목적은 이것뿐이다 */
    forcedWebSearch: boolean;
    /** 모델을 부르지 않고 먼저 실행할 호출. 없으면 빈 배열 */
    presetToolCalls: PresetToolCalls;
    /** 요청이 그 호출들뿐이다 — 낸 답변이 그대로 답이다. 아니면 모델이 결과를 받아 이어 간다 */
    presetOnly: boolean;
    /** 확정한 위임을 실제로 하는 턴인가 — 위임 도구를 쓸 수 없으면(도구 호출을 못 하는 모델 등) 거짓 */
    delegating: boolean;
    /** 먼저 부른 것이 낸 답변을 보고 이어 부를 호출 — 요청이 이것으로 끝나지 않으면 빈 배열(모델이 이어 간다) */
    presetsAfter: (answer: string | undefined) => PresetToolCalls;
    /** 모델이 도구를 써야 하는가(외부 하네스 P1) — 서버가 먼저 실행하는 preset 은 모델의 몫이 아니다. 도구 목록 길이만으로 required 로 보지 않는다 */
    requirement: ToolRequirement;
}

/**
 * PURE: 이 턴에서 모델이 도구를 반드시 불러야 하는가. 첫 턴 강제 도구(통합·명시 검색·계획) 또는 활성 스킬이 required 로
 * 바인딩한 도구가 노출돼 있으면 required, 설치만 요청해 서버가 끝내는 턴·도구 없음은 none, 그 밖에 도구가 있으면 optional.
 */
export function toolRequirementOf(p: { tools: ToolDefinition[]; forcedFirstTurnToolName?: string; presetOnly: boolean; presetCount: number; skillRequiredToolNames?: readonly string[] }): ToolRequirement {
    if (p.tools.length === 0 || (p.presetOnly && p.presetCount > 0)) return 'none';
    const names = new Set(p.tools.map((t) => t.function.name));
    if (p.forcedFirstTurnToolName || (p.skillRequiredToolNames ?? []).some((n) => names.has(n))) return 'required';
    return 'optional';
}

/**
 * 이 턴의 도구 목록과 첫 턴 강제 도구를 결정한다.
 * (external-provider 의 기존 로직 이동 — 동작 동일, 오케스트레이션 노출만 추가)
 */
export function buildExternalToolPlan(params: {
    allowedTools: ToolDefinition[];
    req: ChatMessageRequest;
    toolCalling: boolean;
    tailWebGround?: boolean;
    orchestration: OrchestrationIntents;
    /** 활성 스킬이 required 로 바인딩한 도구 이름 — distractor 억제에서 면제. */
    skillRequiredToolNames?: readonly string[];
    /** 위임이 확정된 턴(confirmed-delegation) — 위임 도구가 이 턴에 실렸으면 모델의 선택에 맡기지 않는다 */
    delegation?: ConfirmedDelegation | null;
}): ExternalToolPlan {
    const { allowedTools, req, toolCalling, tailWebGround, orchestration } = params;
    const skillRequired = new Set(params.skillRequiredToolNames ?? []);

    // 명시적 아티팩트 생성 요청(사용자 아티팩트 토글 또는 메시지 패턴)이면 distractor
    // always-on 도구(agent_task_list 등)를 제외해 모델이 도구 호출 대신 <artifact> 산출물을
    // 쓰도록 유도 (2026-06-23 통제실험 근거).
    // 보고서 의도(P1 파이프라인)는 산출물이 reportdata→아티팩트이므로 아티팩트 의도와
    // 동일하게 distractor 를 억제한다 (web_search 는 억제 목록에 없어 조사 가능).
    const wantsArtifact = isArtifactIntentTurn(req);
    // 단, 활성 스킬이 required 로 바인딩한 도구는 억제 면제 — 스킬의 명시 의도가
    // 일반화된 distractor 휴리스틱보다 우선.
    const tools = toolCalling
        ? allowedTools.filter((t) =>
            skillRequired.has(t.function.name)
            || !(wantsArtifact && ARTIFACT_REQUEST_SUPPRESSED_TOOLS.includes(t.function.name)))
        : [];
    // 채팅 서브에이전트(chat-delegate): 전문가 위임 도구 노출 — 스키마 +1 은 문법 컴파일 무해.
    if (toolCalling) {
        tools.push(buildChatDelegateTool());
    }
    // 병렬 서브에이전트 fan-out(spawn_agents): 독립 하위 작업 N개 병렬 위임 — agent-spawn 공용 모듈.
    // spawn_agents 는 병렬 위임 의도(SPAWN_INTENT_PATTERNS) 턴에만 — 가이드 주입과 같은 게이트.
    // 게이트 OFF(CHAT_TOOL_INTENT_GATE_ENABLED=false) 면 종전대로 상시 노출.
    if (toolCalling
        && (!CHAT_TOOL_INTENT_GATE_ENABLED || SPAWN_INTENT_PATTERNS.some((re) => re.test(req.message ?? '')))) {
        tools.push(buildSpawnAgentsTool());
    }
    // 오케스트레이션 자동 배정(Stage 1): 의도 프리필터 매칭 턴에만 노출.
    if (toolCalling) {
        for (const t of contributedOrchestrationTools()) {
            if (!orchestration.contributedTools.includes(t.name)) continue;
            tools.push(t.buildTool());
            logger.info(`[Orchestration] ${t.exposureLog} — ${t.name} 노출`);
        }
    }
    // 아티팩트 의도가 위임 의도보다 우선 — "html 파일 하나로 만들어줘" 가 `파일…만들` 위임 패턴에도
    // 걸려 백그라운드 위임으로 새면, 결과 통로(WS 이벤트·웹 푸시)가 없는 REST 클라이언트(Discord 봇)는
    // 산출물을 영영 못 받는다(2026-10-14 운영). 응답 아티팩트만이 모든 클라이언트에 도달한다.
    // 사용자가 위임 도구를 끈 턴(작업 카드의 "채팅으로 다시 보내기")은 노출하지 않는다 — 같은 문장이 다시 위임되지 않게.
    if (orchestration.taskDelegate && toolCalling && req.enabledTools?.[DELEGATE_AGENT_TASK_TOOL_NAME] !== false) {
        if (wantsArtifact) {
            logger.info('[Orchestration] 작업 위임 의도 감지 — 아티팩트 의도 턴이라 delegate_agent_task 억제');
        } else {
            tools.push(buildDelegateAgentTaskTool());
            logger.info('[Orchestration] 작업 위임 의도 감지 — delegate_agent_task 노출');
        }
    }
    // 사용자 확인 질문(ask_user): 큰 산출물을 만들기 전에 모호한 요청을 되묻는 출구 — 아티팩트·보고서
    // 의도 턴에만 노출한다(상시 노출 금지). 호출 처리는 external-provider 루프(도구 미실행·턴 종료).
    if (CHAT_ASK_USER.ENABLED && wantsArtifact && toolCalling) {
        tools.push(buildAskUserTool());
    }
    if (wantsArtifact && toolCalling) {
        logger.info(`[Artifact] 명시적 아티팩트 요청 감지 — distractor 도구${orchestration.taskDelegate ? '·delegate_agent_task' : ''} 억제 (잔여 도구 ${tools.length}종)`);
    }
    // 주소를 설치해 달라는 턴이면 사용자가 적은 그 주소로 설치 도구를 먼저 부른다 — 모델에게 맡기면 다른 도구(스크래핑·파일)로
    // 이탈하거나 페이지에서 본 다른 주소를 부른다. 도구는 확인할 계획만 만들고 설치는 사용자가 누를 때 된다.
    // 설치뿐이면 그 결과가 답이고, 다른 말이 섞였으면 이 턴에 그 도구를 쓰는 모델이 결과를 받아 이어 간다.
    // 아래의 강제보다 먼저 본다 — 주소 속 단어(…-websearch)가 다른 도구를 부르지 않게.
    const install = detectInstallIntent(req.message, installTalkOf(req.history));
    const installPresets = (install.only ? allowedTools : tools).some((t) => t.function.name === INSTALL_TOOL_NAME)
        ? installCalls(install.calls)
        : [];
    const installFirst = installPresets.length > 0;
    // 문서 파일 제작 요청 — 이 메시지가 그대로 목표면 서버가 바로 위임하고, 앞 대화를 봐야 하면 모델이 목표를 쓰되 도구는 강제한다
    const delegation = !installFirst && tools.some((t) => t.function.name === DELEGATE_AGENT_TASK_TOOL_NAME) ? params.delegation ?? null : null;
    const delegatePreset = delegation?.goalFrom === 'message';
    const presetToolCalls: PresetToolCalls = delegatePreset
        ? [{ name: DELEGATE_AGENT_TASK_TOOL_NAME, args: { goal: (req.originalMessage ?? req.message ?? '').trim() } }]
        : installPresets;
    const presetOnly = install.only || delegatePreset;
    if (delegation) logger.info(`[Orchestration] 문서 파일 제작 요청 — 위임 확정(목표: ${delegatePreset ? '메시지 그대로' : '모델이 작성'})`);
    if (installFirst) {
        logger.info(`[Install] ${install.only ? '설치만 요청한 턴' : '주소 설치 요청'} — ${INSTALL_TOOL_NAME} 을 먼저 부른다 (${installPresets.length}건)`);
    }
    // 통합(add-on) 의도 시 첫 턴에 그 통합의 도구를 강제 호출(tool_choice)한다 — 넛지만으론 qwen 이
    // web_search/자체아티팩트로 이탈한다. 등록 순서대로 첫 건이 이긴다.
    const toolNames = tools.map((t) => t.function.name);
    let forcedIntegrationToolName: string | undefined;
    if (toolCalling && !installFirst && !delegation) {
        for (const integration of getActiveChatTurnIntegrations()) {
            forcedIntegrationToolName = integration.forcedFirstTurnTool?.(req.message ?? '', toolNames);
            if (forcedIntegrationToolName) {
                logger.info(`[Integration:${integration.id}] 첫 턴 tool_choice 강제: ${forcedIntegrationToolName}`);
                break;
            }
        }
    }
    // 명시적 웹 검색 요청이면 첫 턴에 web_search 를 강제한다 — 봇 히스토리에 남은
    // "검색 불가/오프라인" 자기 발언 재주입 시 qwen 이 시스템 지시로도 교정되지 않고
    // 도구 호출을 거부하는 환각의 결정적 차단 (카카오 tool_choice 강제와 동일 선례).
    // "웹 검색은 하지 마" 는 요청이 아니다(search-directive) — 사용자가 메시지 전체로 막은 턴은 사실 꼬리 근거로도 강제하지 않는다
    // (웹 토글을 끈 턴처럼 선별 단계가 이미 빼지만, 토글·스킬로 실린 web_search 를 여기서 강제하지 않게 한 번 더 본다).
    const searchDirective = webSearchDirectiveOf(req.message);
    const forcedWebSearchToolName = !installFirst && !delegation && !forcedIntegrationToolName
        && (searchDirective === 'requested' || (tailWebGround === true && searchDirective !== 'prohibited'))
        ? tools.find((t) => t.function.name === 'web_search')?.function.name
        : undefined;
    if (forcedWebSearchToolName) {
        logger.info(tailWebGround === true
            ? '[TailGate] Stage 2B factual tail — 첫 턴 tool_choice 강제: web_search'
            : '[WebSearch] 명시적 검색 요청 — 첫 턴 tool_choice 강제: web_search');
    } else if (searchDirective === 'prohibited' && toolNames.includes('web_search')) {
        logger.info('[WebSearch] 사용자가 이 턴의 웹 검색을 막았다 — 첫 턴 web_search 강제 안 함');
    }
    // 명시적 계획수립 요청이면 첫 턴에 create_plan 을 강제한다 — 넛지만으론 qwen 이
    // 도구 대신 자체 계획 텍스트로 이탈해 review role(계획 모델 배정)이 발동하지 않는다
    // (web_search tool_choice 강제와 동일 선례). 도구는 getAllowedTools 강제 포함으로 실려온다.
    const forcedPlanToolName = !installFirst && !delegation && !forcedIntegrationToolName && !forcedWebSearchToolName
        && PLAN_INTENT_PATTERNS.some((re) => re.test(req.message ?? ''))
        ? tools.find((t) => t.function.name === 'create_plan')?.function.name
        : undefined;
    if (forcedPlanToolName) {
        logger.info('[PlanMode] 계획수립 의도 — 첫 턴 tool_choice 강제: create_plan');
    }
    const forcedDelegateToolName = delegation && !delegatePreset ? DELEGATE_AGENT_TASK_TOOL_NAME : undefined;
    const forcedFirstTurnToolName = forcedDelegateToolName ?? forcedIntegrationToolName ?? forcedWebSearchToolName ?? forcedPlanToolName;

    return {
        tools,
        ...(forcedFirstTurnToolName ? { forcedFirstTurnToolName } : {}),
        forcedWebSearch: forcedWebSearchToolName !== undefined,
        presetToolCalls,
        presetOnly,
        delegating: delegation !== null,
        presetsAfter: (answer) => installCalls(picksAfterReading(req.message, answer)),
        requirement: toolRequirementOf({ tools, forcedFirstTurnToolName, presetOnly, presetCount: presetToolCalls.length, skillRequiredToolNames: params.skillRequiredToolNames }),
    };
}
