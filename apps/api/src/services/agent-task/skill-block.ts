/**
 * Agent Task 스킬 프롬프트 블록 — AgentTaskService 에서 분리 (파일 크기 가드).
 * @module services/agent-task/skill-block
 */
import { getSkillRuntime, type ActiveSkillBinding } from '../../runtime-ports/skill-runtime';
import type { ToolDefinition } from '../../llm/types';
import { mergeToolsWithSkills } from '../chat-service/tool-merger';
import { getAgentTaskSystemPrompt, getAgentTaskParallelGuide } from '../../prompts/agent-task-prompt';
import { getReportGuideForTask } from '../../prompts/report-guide';
import { REPORT_INTENT_PATTERNS } from '../../config/runtime-limits';
import { buildLearningBlock } from './task-learning';
import { rankMemoriesForGoal } from './memory-rank';
import { MEMORY_RANKING } from '../../config/agent-task-skill-memory';
import { buildUserMemoryBlock } from '../chat-service/user-context-blocks';
import { resolveMemoryLearning } from '../chat-service/memory-policy';
import { buildArtifactGuideBlock } from '../chat-service/artifact-guide-block';
import { createLogger } from '../../utils/logger';

const logger = createLogger('AgentTaskService');

/**
 * Agent Task 는 페르소나/산업 agent 를 우회하므로 고유 agentId 가 없다.
 * 스킬 스코프 조회 시 어떤 실제 agent_id(산업 agent id · uuid · __global__ · user:*)
 * 와도 겹치지 않는 sentinel 을 넘겨, __global__ + user:{userId} 스킬만 매칭시킨다.
 */
const AGENT_TASK_SKILL_AGENT_ID = '__agent_task__';

/**
 * 활성 스킬(global + user)의 prompt_md 지식 블록을 만든다.
 * execute 의 status 머신(try)이 켜지기 전에 호출되므로 절대 throw 하지 않는다 —
 * 실패/부재 시 '' 를 반환해 task row 가 stuck 되지 않게 한다.
 */
async function buildSkillPromptBlock(userId: string): Promise<string> {
    try {
        const block = await getSkillRuntime().buildManifestPrompt(AGENT_TASK_SKILL_AGENT_ID, userId);
        return block?.prompt ?? '';
    } catch (e) {
        logger.debug('[AgentTask] 스킬 프롬프트 주입 실패 — 무시', e);
        return '';
    }
}

/**
 * 신규 task 의 system 메시지 콘텐츠 조립 — 기본 프롬프트 + 3-tier 메모리:
 * semantic(user_memories, #3) · procedural(스킬 지식·재사용 절차 #1) · episodic(크로스-task 학습).
 * 각 블록은 실패 시 '' 라 조립을 막지 않는다. (resume 은 old system 유지)
 */
export async function buildAgentTaskSystemContent(userId: string, goal: string, taskId: string): Promise<string> {
    const { head, tail } = await buildAgentTaskSystemParts(userId, goal, taskId);
    return head + tail;
}

/**
 * 신규 task 의 system 을 두 토막으로 — head 는 작업마다 같은 공통 정적 부분(작업 프롬프트·병렬 안내·산출물 안내),
 * tail 은 목표에 따라 바뀌는 부분(보고서 안내·목표 순위 메모리·스킬·학습·절차). 사용자별 고정 조각(연결된 서버 목록 등)은
 * 둘 사이에 끼운다(agent-task/user-prompt-parts) — 같은 사용자의 작업끼리 그 조각까지 앞부분이 같다.
 */
export async function buildAgentTaskSystemParts(userId: string, goal: string, taskId: string): Promise<{ head: string; tail: string }> {
    // 설정 "장기 기억" OFF 는 에이전트 작업에도 적용(memory-policy — 그전엔 채팅 경로만 게이팅).
    // 순위 매김(기본 켜짐)은 최신순 대신 목표 관련도 × 신뢰도 × 시간 감쇠 순으로 싣는다(memory-rank).
    const memory = (await resolveMemoryLearning(userId))
        ? await buildUserMemoryBlock(userId, MEMORY_RANKING.ENABLED ? { poolSize: MEMORY_RANKING.POOL_SIZE, rank: (ms) => rankMemoriesForGoal(goal, ms) } : {})
        : '';
    // 보고서 파이프라인 (P1 Phase 2): goal 이 보고서 의도면 reportdata 계약 가이드를 주입한다.
    // 최종 답변의 reportdata 블록은 AgentTaskService 가 applyReportRender 로 렌더해 아티팩트화.
    const goalLang = /[가-힣]/.test(goal) ? 'ko' : 'en';
    const reportGuide = REPORT_INTENT_PATTERNS.some((re) => re.test(goal))
        ? getReportGuideForTask(goalLang)
        : '';
    if (reportGuide) logger.info(`[AgentTask] 보고서 의도 goal — reportdata 계약 가이드 주입: ${taskId}`);
    // 아티팩트 가이드 — 채팅 경로(message-pipeline)와 동일한 블록을 공유한다.
    // 이전에는 agent-task-prompt 의 짧은 요약 규칙만 받아, html 디자인 규칙(디자인 토큰·
    // 시멘틱 마크업·반응형)이 에이전트 작업 산출물에는 적용되지 않았다.
    // 사용자의 artifacts_enabled=false 는 buildArtifactGuideBlock 이 ''를 반환해 그대로 존중된다.
    // 단 채팅 전용 "산출물 전달" 절(응답 아티팩트로 직접, MCP create_artifact·위임 금지)은 뺀다 —
    // 에이전트 작업은 파일 산출·open-design 저장이 본업이라 위 작업 프롬프트의 저장 지시와 충돌한다.
    const artifactGuide = await buildArtifactGuideBlock(userId, goalLang, { deliverableClause: false });
    // 병렬 분담 안내
    const parallelGuide = getAgentTaskParallelGuide();
    return {
        head: getAgentTaskSystemPrompt()
            + parallelGuide
            + artifactGuide,
        tail: reportGuide
            + memory
            + (await buildSkillPromptBlock(userId))
            + (await buildLearningBlock(userId, goal, taskId))
            + (await getSkillRuntime().buildProceduralSkillBlock(userId, goal)),
    };
}

/**
 * 활성 스킬 바인딩 해석 + 도구 머지 — AgentTaskService 에서 이동 (파일 크기 가드).
 *
 * base 가 전체 도구라 바인딩의 실효는 사실상 denied(특정 도구 차단)뿐이다.
 * 조회 실패는 작업을 실패시키지 않고 빈 바인딩으로 흡수한다.
 *
 * @param allowedSkills 범위 지정 시 해당 skill_id 집합으로 제한 (미지정/빈 배열이면 전체)
 * @returns 머지된 도구 목록과 적용된 바인딩(카탈로그 dedup 용 skill_id 확보)
 */
export async function resolveSkillToolBindings(params: {
    userId: string;
    allTools: ToolDefinition[];
    allowedSkills?: string[];
}): Promise<{ mcpTools: ToolDefinition[]; skillBindings: ActiveSkillBinding[] }> {
    const { userId, allTools, allowedSkills } = params;
    let skillBindings: ActiveSkillBinding[] = [];
    try {
        skillBindings = await getSkillRuntime().getActiveSkillBindings(AGENT_TASK_SKILL_AGENT_ID, userId);
    } catch (e) {
        logger.debug('[AgentTask] 스킬 도구 바인딩 조회 실패 — 빈 배열', e);
    }
    if (allowedSkills && allowedSkills.length > 0) {
        const allow = new Set(allowedSkills);
        const before = skillBindings.length;
        skillBindings = skillBindings.filter((b) => allow.has(b.skill_id));
        logger.debug(`[AgentTask] 스킬 범위 제한: ${before} → ${skillBindings.length} (allowedSkills=${allowedSkills.length})`);
    }
    const mcpTools = skillBindings.length > 0
        ? mergeToolsWithSkills({ allTools, userToggled: allTools, profileRequired: [], skillBindings })
        : allTools;
    return { mcpTools, skillBindings };
}
