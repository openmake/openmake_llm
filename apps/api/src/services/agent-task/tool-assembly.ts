/**
 * Agent Task LLM 도구 세트 조립 — AgentTaskService 에서 분리 (파일 크기 가드).
 *
 * 샌드박스 활성 시: 샌드박스 도구 + 정적 extraTools 화이트리스트 + add-on 이 고른 소수(includeTools) + (2-A) 목표 관련 동적 도구를
 * 조립한다. 전체 MCP 카탈로그(~150)는 vLLM 문법 컴파일 폭주를 유발하므로 예산으로 캡한다.
 * extraToolNames 는 호스트 실행(비-샌드박스) 도구 집합 — 디스패치가 HITL 승인 게이트 적용에 쓴다.
 *
 * @module services/agent-task/tool-assembly
 */
import type { ToolDefinition } from '../../llm/types';
import { MCP_NAMESPACE_SEPARATOR } from '../../tool-contract/types';
import { getToolRuntime, type McpServerNameState } from '../../runtime-ports/tool-runtime';
import type { TaskRuntime } from '../task-sandbox/runtime';
import type { TaskSandboxConfig } from '../../config/task-sandbox';
import { AGENT_TASK_LIMITS } from '../../config/runtime-limits';
import { splitInternalOnlyTools } from '../../config/internal-only-policy';
import { floorDeniedUnderPolicy } from '../task-sandbox/approval-floor';
import { isMcpServerToolName, requiredToolsAllBlocked } from '../../config/tool-policy';
import { getSkillRuntime, LOAD_SKILL_TOOL_NAME } from '../../runtime-ports/skill-runtime';
import { selectRelevantTools } from './tool-selector';
import { selectRelevantToolsEmbedding } from './tool-selector-embedding';
import { createLogger } from '../../utils/logger';

const logger = createLogger('AgentTaskService');

/** 카탈로그에 없다고 이미 알린 것 — 작업마다 같은 줄이 되풀이되지 않게 프로세스마다 처음 한 번만 알리고 그 뒤로는 debug. */
const warnedMissingExtraTools = new Set<string>();

/** 테스트 전용 — 경고 기록을 비운다. */
export function __resetMissingExtraToolWarningsForTest(): void { warnedMissingExtraTools.clear(); }

/** 서버가 통째로 안 보일 때의 까닭과 심각도 — 고칠 것이 있으면 warn, 개인 연결이라 당연한 것은 info */
const ABSENT_SERVER: Readonly<Record<McpServerNameState | 'untold', { level: 'info' | 'warn'; why: string }>> = {
    on: { level: 'warn', why: '이 작업의 소유자에게 켜져 있는데 도구가 하나도 없음 — 연결에 실패했을 수 있다(설정의 MCP 서버에서 상태 확인)' },
    off: { level: 'info', why: '이 작업의 소유자에게 있지만 꺼져 있거나 자동 연결이 꺼졌거나 승인 전' },
    elsewhere: { level: 'info', why: '이 작업의 소유자에게 없음 — 그 서버를 연결한 사용자의 작업에만 실린다' },
    unknown: { level: 'warn', why: '아무에게도 없는 서버 — TASK_SANDBOX_EXTRA_TOOLS 의 이름이 틀렸거나 지워진 서버일 수 있다' },
    untold: { level: 'info', why: '도구가 하나도 없음 — 소유자에게 그 서버가 없거나, 연결에 실패했거나, TASK_SANDBOX_EXTRA_TOOLS 의 이름이 틀렸을 수 있다' },
};

/**
 * 카탈로그에 없는 extraTools 를 알린다. TASK_SANDBOX_EXTRA_TOOLS 는 서버 전체 설정이지만 개인 MCP 서버의 도구(`서버::도구`)는
 * 그 서버를 연결한 사용자의 카탈로그에만 있다. 서버가 통째로 안 보이면 그 이름의 처지를 물어 한 줄로 알리고(ABSENT_SERVER),
 * 서버는 있는데 도구만 없거나(이름이 바뀜) 내장 도구 이름이면 이름마다 warn 으로 남긴다. 처지를 묻다 실패해도 작업은 그대로 간다.
 */
async function reportMissingExtraTools(missing: readonly string[], catalog: readonly ToolDefinition[], owner?: string): Promise<void> {
    const tell = (key: string, level: 'info' | 'warn', msg: string): void => {
        if (warnedMissingExtraTools.has(key)) { logger.debug(msg); return; }
        warnedMissingExtraTools.add(key);
        logger[level](msg);
    };
    const absent = new Map<string, string[]>();
    for (const name of missing) {
        const at = name.indexOf(MCP_NAMESPACE_SEPARATOR);
        if (at > 0 && !catalog.some((t) => t.function.name.startsWith(name.slice(0, at + MCP_NAMESPACE_SEPARATOR.length)))) {
            const server = name.slice(0, at);
            absent.set(server, [...(absent.get(server) ?? []), name.slice(at + MCP_NAMESPACE_SEPARATOR.length)]);
        } else {
            tell(name, 'warn', `[AgentTask] extraTools '${name}' 를 도구 카탈로그에서 찾지 못함 — 노출 생략 (TASK_SANDBOX_EXTRA_TOOLS 확인, 이 경고는 이름마다 한 번만)`);
        }
    }
    if (absent.size === 0) return;
    const states = await Promise.resolve(owner ? getToolRuntime().locateServers?.(owner, [...absent.keys()]) : undefined).catch((e: unknown) => {
        logger.debug(`[AgentTask] extraTools 의 MCP 서버 처지 조회 실패: ${e instanceof Error ? e.message : String(e)}`);
        return undefined;
    });
    for (const [server, tools] of absent) {
        const state = states?.[server] ?? 'untold';
        const { level, why } = ABSENT_SERVER[state];
        // 연결 실패는 소유자마다 다른 일이라 따로 알린다
        tell([server, state, state === 'on' ? owner : ''].join('\u0000'), level,
            `[AgentTask] extraTools 의 MCP 서버 '${server}' 의 도구 ${tools.length}개(${tools.join(', ')}) 생략 — ${why}`);
    }
}

interface AssembledTools {
    tools: ToolDefinition[];
    /** 내부 전용 실행에서 목록에서 뺀 추가 도구 이름 — 감사 기록용(내부 전용이 아니면 빈 배열) */
    removedForInternalOnly: string[];
    /** 호스트에서 실행되는 비-샌드박스 도구 이름(extra + 동적) — 디스패치가 승인 게이트 적용. */
    extraToolNames: Set<string>;
    /**
     * 정책 none 의 바닥 판정으로 외부 MCP 서버 도구(`server::tool`)를 하나라도 숨겼는가 — 모델에게 이유를 알리는 데 쓴다.
     * 범용 실행기·조회 도구만 빠진 경우(쓸 서버 도구가 없음)는 false — 알려도 할 수 있는 일이 없다.
     */
    serverToolsHiddenByPolicy: boolean;
}

/**
 * LLM 에 전달할 도구 세트를 조립. taskRuntime 유무·샌드박스 enabled 여부로 3분기.
 * (5-4: 임베딩 선별 모드가 비동기라 async — keyword 모드는 즉시 resolve.)
 */
export async function assembleAgentTools(params: {
    mcpTools: ToolDefinition[];
    taskRuntime: TaskRuntime | null;
    sandboxCfg: TaskSandboxConfig;
    goal: string;
    /**
     * 시스템 프롬프트로 이미 전문 주입된 스킬 id — load_skill 카탈로그에서 제외(중복 방지).
     * 미지정 시 전체 카탈로그 노출.
     */
    injectedSkillIds?: ReadonlySet<string>;
    /** 작업 소유자 id — 본인 소유 비공개 스킬(확장 설치분 등)을 카탈로그에 포함. */
    userId?: string;
    /**
     * 목표 관련성 선별과 무관하게 실을 도구를 고른다(add-on 훅 — 그 도구로 할 일이 있는 사용자에게만). 실을 수 있는 카탈로그
     * (내부 전용·정책 바닥을 거른 뒤)의 이름을 받아 그 안에서 고른다. 샌드박스·degrade 분기만 — legacy 는 이미 전체 카탈로그다.
     */
    includeTools?: (toolNames: readonly string[]) => Promise<readonly string[]>;
}): Promise<AssembledTools> {
    const { taskRuntime, sandboxCfg, goal, injectedSkillIds, userId } = params;
    const extraToolNames = new Set<string>();
    // 내부 전용 실행(config/internal-only-policy) — 호스트에서 도는 추가 도구는 허용 목록만 남긴다. 카탈로그 자체를 좁혀
    // 정적·동적·degrade·legacy 어느 분기에서도 외부 도구가 모델에 보이지 않게 한다(작업 도구는 taskRuntime 이 따로 준다).
    const split = sandboxCfg.internalOnly ? splitInternalOnlyTools(params.mcpTools) : { kept: params.mcpTools, removed: [] as string[] };
    const removedForInternalOnly = split.removed;
    if (removedForInternalOnly.length > 0) logger.info(`[AgentTask] 내부 전용 — 추가 도구 ${removedForInternalOnly.length}개 제외`);
    // 정책 none 에서 인자와 무관하게 늘 거절되는 바닥 도구(외부 MCP 등)는 모델에 보이지 않게 한다(#1470) — 호출 시도·거절·재시도 낭비 방지.
    // 판정은 실행 게이트와 같은 floorDeniedUnderPolicy(인자 {}) — memory_save·사이트 쓰기처럼 묻는 바닥과 인자 의존 도구는 남는다.
    // 카탈로그 단계에서 좁혀 정적·동적·degrade·legacy 모두에 적용하고(동적 예산도 쓸 수 있는 도구에 쓴다), 조립 결과에도 한 번 더 건다.
    // 실행 시점 거절(ApprovalRegistry policy_floor)은 방어선으로 그대로 둔다.
    // 결과를 쓰려면 다른 도구가 필요한 도구(add-on 선언 — 예: 목록 조회 → 실행기)는 그 도구가 모두 같은 판정으로 막히면 함께 뺀다
    // — 목록만 받고 실행하지 못해 질문으로 멈추던 막다른 길. 숨긴 도구를 이름으로 불러도 실행은 종전대로다.
    const hiddenByFloor = new Set<string>();
    const isFloorDenied = (name: string): boolean => floorDeniedUnderPolicy(sandboxCfg.approvalPolicy, name, {}) !== null;
    const hideFloorDenied = (tools: ToolDefinition[]): ToolDefinition[] => tools.filter((t) => {
        if (!isFloorDenied(t.function.name) && !requiredToolsAllBlocked(t.function.name, isFloorDenied)) return true;
        hiddenByFloor.add(t.function.name);
        extraToolNames.delete(t.function.name);
        return false;
    });
    const mcpTools = hideFloorDenied(split.kept);
    if (hiddenByFloor.size > 0) logger.info(`[AgentTask] 승인 정책 none — 늘 거절되는 바닥 도구(와 그것으로만 쓰는 도구) ${hiddenByFloor.size}개 제외`);
    // 세 분기의 공용 반환 — 마지막 hideFloorDenied 가 끝난 뒤(인자 평가 뒤) 숨긴 목록을 본다.
    const assembled = (tools: ToolDefinition[]): AssembledTools => ({
        tools, extraToolNames, removedForInternalOnly,
        serverToolsHiddenByPolicy: [...hiddenByFloor].some(isMcpServerToolName),
    });

    /**
     * 조립된 도구 세트에 load_skill(스킬 카탈로그 포함)을 합류시킨다.
     *
     * 에이전트 작업은 산업 agent 페르소나를 우회해 `__agent_task__` 스코프 스킬만
     * 프롬프트로 주입받는다(실측 1개). 나머지 스킬 라이브러리는 이 도구로만 닿을 수
     * 있는데, 카탈로그가 없으면 모델이 이름을 몰라 호출 자체를 못 한다 —
     * 실제로 load_skill 호출이 0건이었다(2026-07-26). 스키마 1종 추가라 도구 예산
     * 영향은 무시할 수준이고, 카탈로그가 비거나
     * 조회에 실패하면 공용 헬퍼가 알아서 제거한다.
     */
    const withSkillCatalog = async (tools: ToolDefinition[]): Promise<ToolDefinition[]> => {
        const before = tools.length;
        const next = await getSkillRuntime().applyCatalogToTools(tools, mcpTools, {
            ...(injectedSkillIds ? { excludeIds: injectedSkillIds } : {}),
            ...(userId ? { userId } : {}),
        });
        const added = next.some((t) => t.function.name === LOAD_SKILL_TOOL_NAME)
            && !tools.some((t) => t.function.name === LOAD_SKILL_TOOL_NAME);
        if (added) {
            extraToolNames.add(LOAD_SKILL_TOOL_NAME); // 호스트 실행 — 승인 게이트 대상
            logger.info(`[AgentTask] load_skill 카탈로그 합류 (도구 ${before} → ${next.length})`);
        }
        return next;
    };

    // 샌드박스로 대체 불가한 소수 고가치 내장 도구(extraTools 화이트리스트)를 이름으로 선별.
    const buildExtra = async (sandboxToolNames: Set<string>): Promise<ToolDefinition[]> => {
        const extra: ToolDefinition[] = [];
        const missing: string[] = [];
        for (const name of sandboxCfg.extraTools) {
            // 샌드박스 도구와 이름 충돌 시 제외(중복 function.name 으로 인한 요청 거부·섀도잉 방지).
            if (sandboxToolNames.has(name)) {
                logger.warn(`[AgentTask] extraTools '${name}' 가 샌드박스 도구와 이름 충돌 — 무시`);
                continue;
            }
            const tool = mcpTools.find((t) => t.function.name === name);
            if (!tool) {
                if (removedForInternalOnly.includes(name) || hiddenByFloor.has(name)) continue; // 내부 전용·정책 none 으로 뺀 것 — 설정 오류가 아니다
                missing.push(name);
                continue;
            }
            extra.push(tool);
            extraToolNames.add(name);
        }
        await reportMissingExtraTools(missing, params.mcpTools, userId);
        return extra;
    };

    // add-on 이 고른 도구(includeTools) — 이미 실린 이름은 건너뛰고 호스트 실행 도구로 올린다(승인 게이트 대상). 고르기 실패는 없는 것으로(fail-open).
    const buildIncluded = async (taken: ReadonlySet<string>): Promise<ToolDefinition[]> => {
        if (!params.includeTools) return [];
        let names: ReadonlySet<string>;
        try {
            names = new Set(await params.includeTools(mcpTools.map((t) => t.function.name)));
        } catch (e) {
            logger.warn(`[AgentTask] 포함 도구 고르기 실패 — 없이 진행: ${e instanceof Error ? e.message : String(e)}`);
            return [];
        }
        const included = mcpTools.filter((t) => names.has(t.function.name) && !taken.has(t.function.name));
        for (const t of included) extraToolNames.add(t.function.name);
        if (included.length > 0) logger.info(`[AgentTask] 포함 도구 ${included.length}개 합류 (${included.map((t) => t.function.name).join(', ')})`);
        return included;
    };

    if (taskRuntime) {
        const sandboxTools = taskRuntime.getLLMTools();
        const sandboxNames = new Set(sandboxTools.map((t) => t.function.name));
        const staticExtra = await buildExtra(sandboxNames);
        const included = await buildIncluded(new Set([...sandboxNames, ...extraToolNames]));
        // 2-A/5-4 동적 도구: 목표 관련성 top-K MCP 도구를 예산 내에서 합류. 호스트 실행이므로
        // extraToolNames 에 등록해 디스패치가 extra 도구와 동일하게 HITL 승인 게이트를 적용한다.
        // 관련성/유사도 임계 미만은 제외 → 문법 컴파일 폭주 재유발 없음. 포함 도구도 정적 도구처럼 예산에서 뺀다(총량 그대로).
        const budget = AGENT_TASK_LIMITS.DYNAMIC_TOOLS_BUDGET - sandboxTools.length - staticExtra.length - included.length;
        const selectOpts = { budget, exclude: new Set<string>([...sandboxNames, ...extraToolNames]), costUserId: userId };
        const dynamicExtra: ToolDefinition[] = AGENT_TASK_LIMITS.DYNAMIC_TOOLS_MODE === 'embedding'
            ? await selectRelevantToolsEmbedding(goal, mcpTools, selectOpts) // 실패 시 내부 키워드 폴백
            : selectRelevantTools(goal, mcpTools, selectOpts);
        for (const t of dynamicExtra) extraToolNames.add(t.function.name);
        if (dynamicExtra.length > 0) {
            logger.info(`[AgentTask] 동적 도구 ${dynamicExtra.length}개 합류 (${AGENT_TASK_LIMITS.DYNAMIC_TOOLS_MODE}, 예산 ${budget}, 총 ${sandboxTools.length + staticExtra.length + included.length + dynamicExtra.length})`);
        }
        return assembled(hideFloorDenied(await withSkillCatalog([...staticExtra, ...included, ...dynamicExtra, ...sandboxTools])));
    }

    if (sandboxCfg.enabled) {
        // 샌드박스 ENABLED 인데 생성 실패(degrade): 전체 카탈로그(~150)는 hang 을 유발하므로
        // 화이트리스트 도구(+ add-on 이 고른 소수)만으로 진행 — 셸 작업은 불가하나 검색·이미지·작성 작업은 계속 가능.
        const tools = await buildExtra(new Set<string>());
        logger.warn(`[AgentTask] 샌드박스 미가용 — extraTools(${extraToolNames.size}개)만으로 진행 (전체 카탈로그 미전달)`);
        const included = await buildIncluded(new Set(extraToolNames));
        return assembled(hideFloorDenied(await withSkillCatalog([...tools, ...included])));
    }

    // 샌드박스 OFF(legacy) 경로 — 기존대로 전체 MCP 도구 사용.
    // 이 경로엔 이미 전체 카탈로그(load_skill 포함)가 들어있으므로 카탈로그 주입만 적용.
    // 모든 도구가 호스트에서 실행되므로 전부 extraToolNames 에 올려 샌드박스 ON 과 같은 승인 게이트를 태운다(#1469).
    const tools = hideFloorDenied(await withSkillCatalog(mcpTools));
    for (const t of tools) extraToolNames.add(t.function.name);
    return assembled(tools);
}
