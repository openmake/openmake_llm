/**
 * ============================================================
 * Agent Skill Manager - 에이전트 스킬 CRUD 및 주입 관리
 * ============================================================
 *
 * 에이전트 스킬(재사용 가능한 전문 지식/지시 블록)의 생성, 수정, 삭제,
 * 에이전트 연결 및 채팅 파이프라인 주입을 담당합니다.
 *
 * SkillRepository를 통해 DB 접근을 위임하며,
 * 직접 Pool 접근이나 require()를 사용하지 않습니다.
 *
 * @module agents/skill-manager
 * @description
 * - CRUD: createSkill(), updateSkill(), deleteSkill(), searchSkills()
 * - Status workflow: updateStatus(), listDrafts()
 * - 연결: assignSkillToAgent(), removeSkillFromAgent(), getSkillsForAgent()
 * - 주입: buildSkillPrompt() - 에이전트 시스템 프롬프트에 스킬 내용 삽입
 * - 소유권: getSkillOwner() - 스킬 소유자 확인
 * - 싱글톤: getSkillManager()
 */

import { createLogger } from '../../utils/logger';
import { SkillRepository, AGENT_PERSONA_SKILL_ID_PREFIX } from './data/skill-repository';
import type { Pool } from 'pg';

import type {
    AgentSkill,
    CreateSkillInput,
    UpdateSkillInput,
    SkillSearchOptions,
    SkillSearchResult,
    SkillStatus,
    DraftListOptions,
    DraftListResult,
} from './data/skill-repository';
import { assignmentVisibleSql } from './data/skill-authz';
import { isModelInvocationDisabled, modelInvocationSql } from './model-invocation';
import { SLASH_COMMAND_MAX_CHARS, slugify } from '../../chat/slash-command';
import { findByCallName, findByCommand, skillCallNames, skillCommands, type CommandRule, type FoundSkill } from './skill-call-names';
import { recordSkillUsage } from './skill-usage-log';
import { filterByAddonEntitlement } from './skill-entitlement-filter';
import { shouldInjectManifestSkill } from './manifest-injection-filter';
import { planManifestInjection, buildManifestOfferBlock, manifestYamlField } from './manifest-injection-plan';
import { clipText, skillBlock } from './skill-load-text';
import { SKILL_VERSION_LATEST_ORDER_SQL } from './data/skill-manifest-sync';
import { SKILL_MANIFEST_INJECT_MAX_CHARS, SKILL_MANIFEST_PER_SKILL_MAX_CHARS } from '../../config/runtime-limits';
import { SKILL_CATALOG_MAX_ITEMS, SKILL_CATALOG_EXCLUDE_PERSONAS, SKILL_CATALOG_EXCLUDE_CATEGORIES, formatSkillCatalog, warnIfCatalogTruncated } from './skill-catalog';

const logger = createLogger('SkillManager');

/** 스킬 내용 최대 길이 (프롬프트 인젝션 완화용) */
const MAX_SKILL_CONTENT_LENGTH = 10_000;

/**
 * Skill 과포화 임계값 (Harness Engineering: 스킬은 5~10개로 집중·과확장 경계).
 * 초과 시 비차단 경고만 — 컨텍스트 잠식을 운영자가 인지하도록 surface.
 */
const SKILL_OVERLOAD_MAX_ACTIVE = Number(process.env.SKILL_OVERLOAD_MAX_ACTIVE) || 12;
const SKILL_OVERLOAD_MAX_TOTAL_CHARS = Number(process.env.SKILL_OVERLOAD_MAX_TOTAL_CHARS) || 50_000;

/** 채팅의 `/이름` 규칙 — Base 의 것을 이름표에 넘긴다 */
const COMMAND_RULE: CommandRule = { slugify, maxChars: SLASH_COMMAND_MAX_CHARS };
/** 스킬 자동 호출(LLM self-select) 선택 상한 — env override (No-Hardcoding). 카탈로그 설정은 skill-catalog.ts. */
const SKILL_AUTO_SELECT_TOP_K = Number(process.env.SKILL_AUTO_SELECT_TOP_K) || 3;

/**
 * 한 에이전트에 주입될 스킬 묶음의 과포화 여부를 평가합니다 (순수 함수).
 * formatSkillsAsPrompt 에서 호출해 경고 로깅에 사용.
 *
 * @param skills - 주입 예정 스킬 (content 보유)
 * @param limits - 임계값 (기본 env 값)
 * @returns 활성 개수/누적 문자수/과포화 여부/사유
 */
export function assessSkillOverload(
    skills: ReadonlyArray<{ content: string }>,
    limits: { maxActive: number; maxTotalChars: number } = {
        maxActive: SKILL_OVERLOAD_MAX_ACTIVE,
        maxTotalChars: SKILL_OVERLOAD_MAX_TOTAL_CHARS,
    },
): { overloaded: boolean; activeCount: number; totalChars: number; reasons: string[] } {
    const activeCount = skills.length;
    const totalChars = skills.reduce((sum, s) => sum + (s.content?.length ?? 0), 0);
    const reasons: string[] = [];
    if (activeCount > limits.maxActive) {
        reasons.push(`활성 스킬 ${activeCount}개 > 임계 ${limits.maxActive}개`);
    }
    if (totalChars > limits.maxTotalChars) {
        reasons.push(`누적 스킬 content ${totalChars}자 > 임계 ${limits.maxTotalChars}자`);
    }
    return { overloaded: reasons.length > 0, activeCount, totalChars, reasons };
}

// 스킬 triggers 파싱·주입 게이트는 skill-triggers.ts 로 분리 (파일 크기 가드).
// 기존 사용처 호환을 위해 여기서 re-export 한다.
import {
    formatTriggerHint,
    parseManifestTriggers,
    readMetaTriggers,
    matchesSkillTriggers,
} from './skill-triggers';

export { formatTriggerHint, parseManifestTriggers, readMetaTriggers, matchesSkillTriggers };

// ========================================
// SkillManager 클래스
// ========================================

export class SkillManager {
    private repo: SkillRepository | null = null;
    private initPromise: Promise<void> | null = null;

    /**
     * SkillRepository 초기화 (Promise 기반 싱글톤 락)
     * 동시 요청이 들어와도 한 번만 초기화됩니다.
     */
    private async ensureInitialized(): Promise<SkillRepository> {
        if (this.repo) return this.repo;

        if (!this.initPromise) {
            this.initPromise = this.doInit();
        }
        await this.initPromise;
        if (!this.repo) throw new Error('SkillRepository initialization failed');
        return this.repo;
    }

    private async doInit(): Promise<void> {
        // 지연 로딩: 순환 참조 방지를 위해 동적 import 사용
        const { getUnifiedDatabase } = await import('../../data/models/unified-database');
        const pool: Pool = getUnifiedDatabase().getPool();
        this.repo = new SkillRepository(pool);
        logger.info('📋 SkillManager 초기화 완료 (SkillRepository 연결)');
    }

    /**
     * SkillRepository에 직접 접근 (라우트에서 카테고리 조회 등에 사용)
     */
    async getRepository(): Promise<SkillRepository> {
        return this.ensureInitialized();
    }

    // ------------------------------------------------
    // 스킬 CRUD
    // ------------------------------------------------

    async createSkill(input: CreateSkillInput): Promise<AgentSkill> {
        const repo = await this.ensureInitialized();
        const skill = await repo.createSkill(input);
        logger.info(`스킬 생성됨: ${skill.id} (${skill.name})`);
        return skill;
    }

    async updateSkill(id: string, input: UpdateSkillInput, actor?: { userId: string; userRole: string }): Promise<AgentSkill | null> {
        const repo = await this.ensureInitialized();
        const updated = await repo.updateSkill(id, input, actor);
        if (updated) logger.info(`스킬 수정됨: ${id}`);
        return updated;
    }

    async deleteSkill(id: string, actor?: { userId: string; userRole: string }): Promise<boolean> {
        const repo = await this.ensureInitialized();
        const deleted = await repo.deleteSkill(id, actor);
        if (deleted) logger.info(`스킬 삭제됨: ${id}`);
        return deleted;
    }

    async getSkillById(id: string): Promise<AgentSkill | null> {
        const repo = await this.ensureInitialized();
        return repo.getSkillById(id);
    }

    async searchSkills(options: SkillSearchOptions): Promise<SkillSearchResult> {
        const repo = await this.ensureInitialized();
        return repo.searchSkills(options);
    }

    // ------------------------------------------------
    // 소유권 조회
    // ------------------------------------------------

    async getSkillOwner(skillId: string): Promise<string | null> {
        const repo = await this.ensureInitialized();
        return repo.getSkillOwner(skillId);
    }

    // ------------------------------------------------
    // Status workflow (draft → active → archived)
    // ------------------------------------------------

    async updateStatus(id: string, status: SkillStatus, actor?: { userId: string; userRole: string }): Promise<AgentSkill | null> {
        const repo = await this.ensureInitialized();
        const updated = await repo.updateStatus(id, status, actor);
        if (updated) logger.info(`스킬 status 변경: ${id} → ${status} (by ${actor?.userId ?? 'system'})`);
        return updated;
    }

    async listDrafts(options: DraftListOptions): Promise<DraftListResult> {
        const repo = await this.ensureInitialized();
        return repo.listDrafts(options);
    }

    // ------------------------------------------------
    // 에이전트-스킬 연결
    // ------------------------------------------------

    async assignSkillToAgent(agentId: string, skillId: string, priority: number = 0): Promise<void> {
        const repo = await this.ensureInitialized();
        await repo.assignSkillToAgent(agentId, skillId, priority);
        logger.info(`스킬 연결됨: 에이전트=${agentId}, 스킬=${skillId}`);
    }

    async removeSkillFromAgent(agentId: string, skillId: string): Promise<void> {
        const repo = await this.ensureInitialized();
        await repo.removeSkillFromAgent(agentId, skillId);
        logger.info(`스킬 연결 해제: 에이전트=${agentId}, 스킬=${skillId}`);
    }

    async getSkillsForAgent(agentId: string, userId?: string, agentCategory?: string, opts: { excludeModelDisabled?: boolean } = {}): Promise<AgentSkill[]> {
        const repo = await this.ensureInitialized();
        return repo.getSkillsForAgent(agentId, userId, agentCategory, opts);
    }

    async getSkillIdsForAgent(agentId: string, userId?: string): Promise<string[]> {
        const repo = await this.ensureInitialized();
        return repo.getSkillIdsForAgent(agentId, userId);
    }

    // ------------------------------------------------
    // 사용자 개인 스킬
    // ------------------------------------------------

    async assignSkillToUser(userId: string, skillId: string, priority: number = 0): Promise<void> {
        const repo = await this.ensureInitialized();
        await repo.assignSkillToUser(userId, skillId, priority);
        logger.info(`개인 스킬 할당: 사용자=${userId}, 스킬=${skillId}`);
    }

    async removeSkillFromUser(userId: string, skillId: string): Promise<void> {
        const repo = await this.ensureInitialized();
        await repo.removeSkillFromUser(userId, skillId);
        logger.info(`개인 스킬 할당 해제: 사용자=${userId}, 스킬=${skillId}`);
    }

    async getUserSkills(userId: string): Promise<AgentSkill[]> {
        const repo = await this.ensureInitialized();
        return repo.getUserSkills(userId);
    }

    async getUserSkillIds(userId: string): Promise<string[]> {
        const repo = await this.ensureInitialized();
        return repo.getUserSkillIds(userId);
    }

    // ------------------------------------------------
    // 프롬프트 주입
    // ------------------------------------------------

    /**
     * 에이전트 스킬 프롬프트 블록 생성
     * 시스템 프롬프트에 추가할 스킬 내용 문자열을 반환합니다.
     * `<skill_context>` 경계 태그로 격리하여 프롬프트 인젝션을 완화합니다.
     * userId가 주어지면 개인 할당 스킬도 포함합니다.
     */
    async buildSkillPrompt(agentId: string, userId?: string, agentCategory?: string): Promise<string> {
        const skills = await this.getSkillsForAgent(agentId, userId, agentCategory, { excludeModelDisabled: true });
        return this.formatSkillsAsPrompt(skills);
    }

    /**
     * Custom Agent (#A 2026-05-26) \u2014 \uc0ac\uc6a9\uc790 \uc815\uc758 agent \uc758 allowed_skills \ubc30\uc5f4\ub85c
     * skill prompt \uad6c\uc131. \uc0b0\uc5c5 agent \uc758 buildSkillPrompt \uc640 \ub3d9\uc77c \ud615\uc2dd.
     *
     * @param skillIds - user_agents.allowed_skills \uc758 skill_manifests id \ubc30\uc5f4
     * @param userId - skill_permissions / is_public \uac00\uc2dc\uc131 \uac80\uc99d\uc6a9
     * @returns prepend \ud560 skill prompt \ube14\ub85d (skill 0\uac1c \ub610\ub294 \ubaa8\ub450 \ubbf8\uc811\uadfc \uad8c\ud55c \uc2dc \ube48 \ubb38\uc790\uc5f4)
     */
    async buildSkillPromptForIds(skillIds: string[], userId?: string): Promise<string> {
        if (!Array.isArray(skillIds) || skillIds.length === 0) return '';
        const repo = await this.ensureInitialized();
        const skills: (AgentSkill | null)[] = await Promise.all(
            skillIds.map(async (id): Promise<AgentSkill | null> => {
                try {
                    const s = await repo.getSkillById(id);
                    if (!s) return null;
                    // \uad8c\ud55c \uac80\uc99d \u2014 public \ub610\ub294 \ubcf8\uc778 \uc18c\uc720\ub9cc (manifest \uad8c\ud55c \uccb4\uacc4\ub294 \ubbf8\uc138\ud654 \uac00\ub2a5).
                    // rowToSkill \uc740 camelCase \ub9e4\ud551(isPublic \uae30\ubcf8 false)\uc774\ubbc0\ub85c snake_case \ub85c \uc77d\uc73c\uba74
                    // \ud56d\uc0c1 undefined\u2192\uacf5\uac1c\ub85c \uc624\ud310\ud574 \ube44\uacf5\uac1c \uc2a4\ud0ac\uc774 \ub178\ucd9c\ub41c\ub2e4(2026-06-22 \uc218\uc815).
                    const isPublic = s.isPublic === true;
                    const isOwner = userId !== undefined && s.createdBy === userId;
                    if (!isPublic && !isOwner) return null;
                    return s;
                } catch {
                    return null;
                }
            }),
        );
        const validSkills = skills.filter((s): s is AgentSkill => s !== null && !isModelInvocationDisabled(s.manifestMeta));
        return this.formatSkillsAsPrompt(validSkills);
    }

    /**
     * active \uc2a4\ud0ac\uc744 "\uc774\ub984: \uc124\uba85" \ud55c \uc904 \uce74\ud0c8\ub85c\uadf8\ub85c \uc9c1\ub82c\ud654 (LLM self-select \uc6a9).
     * load_skill \ub3c4\uad6c description \uc5d0 \uc2e4\ub824 \ubaa8\ub378\uc774 \uad00\ub828 \uc2a4\ud0ac\uc744 \uc2a4\uc2a4\ub85c \uace0\ub974\uac8c \ud55c\ub2e4.
     *
     * @param opts.excludeIds \uc774\ubbf8 \uc8fc\uc785\ub41c \ubc14\uc778\ub529 \uc2a4\ud0ac \u2014 \uc774\uc911 \ub178\ucd9c \ubc29\uc9c0(dedup)
     */
    async buildSkillCatalog(opts: { excludeIds?: ReadonlySet<string>; userId?: string } = {}): Promise<{ catalog: string; count: number }> {
        const result = await this.searchCallable(opts.userId);
        warnIfCatalogTruncated(result);
        return formatSkillCatalog(result.skills, opts.excludeIds, skillCallNames(result.skills, opts.userId));
    }

    /**
     * 모델이 load_skill 로 부를 수 있는 스킬 — 카탈로그와 이름 조회가 같은 조건으로 읽는다(보이는 스킬을 못 부르는 일이 없게).
     * 모델이 스스로 부를 수 없는 스킬은 뺀다.
     * userId 전달 시 본인 소유 비공개 스킬 포함(public OR own) — 미전달이면 public 전용.
     * 확장 설치 스킬(전부 비공개)이 카탈로그에 안 실려 자동 호출이 불가능하던 갭 (2026-08-16).
     */
    private async searchCallable(userId?: string, opts: Pick<SkillSearchOptions, 'omitContent' | 'modelInvocation'> = {}): Promise<SkillSearchResult> {
        const repo = await this.ensureInitialized();
        return repo.searchSkills({
            status: 'active', sortBy: 'name', limit: SKILL_CATALOG_MAX_ITEMS, userId, modelInvocation: 'enabled', ...opts,
            excludeAgentPersonas: SKILL_CATALOG_EXCLUDE_PERSONAS,
            excludeCategories: SKILL_CATALOG_EXCLUDE_CATEGORIES,
        });
    }

    /**
     * 이름으로 찾은 스킬(load_skill) — 카탈로그의 이름(대소문자 무관)이나 slug 와 맞는 것, 부른 순서대로 topK 개까지.
     * 내 스킬과 공개 스킬만 본다. 같은 이름이면 내 것 → 시스템 → 다른 사용자가 공개한 것 순이고, 가르는 이름은 skill-call-names 가 짓는다.
     * 모델이 스스로 부를 수 없는 스킬도 맞춘다 — 거절은 load_skill 이 한다(숨기면 같은 이름의 다른 스킬이 열린다). 따로 읽어 카탈로그의 자리를 뺏지 않는다.
     */
    async findSkillsByNames(names: readonly string[], userId?: string, topK: number = SKILL_AUTO_SELECT_TOP_K): Promise<FoundSkill[]> {
        if (names.length === 0) return [];
        const [open, closed] = await Promise.all([this.searchCallable(userId), this.searchCallable(userId, { modelInvocation: 'disabled' })]);
        return findByCallName([...open.skills, ...closed.skills], names.slice(0, Math.max(1, topK)), slugify, userId);
    }

    /** 채팅에서 `/이름` 이 겹치는 스킬의 id → 가르는 명령 — 자동 완성이 보여 준다 */
    async listCommands(userId?: string): Promise<Map<string, string>> {
        return skillCommands(await (await this.ensureInitialized()).listVisibleNames(userId), COMMAND_RULE, userId);
    }

    /** 사람이 채팅에서 이 스킬을 부르는 명령(`/` 없이) — 겹치면 가른 것 */
    async commandOf(skill: AgentSkill, userId?: string): Promise<string> {
        return (await this.listCommands(userId)).get(skill.id) ?? slugify(skill.name.normalize('NFC'));
    }

    /** 채팅의 `/명령` 이 여는 스킬 */
    async findSkillByCommand(command: string, userId?: string): Promise<AgentSkill | null> {
        const repo = await this.ensureInitialized();
        const skill = findByCommand(await repo.listVisibleNames(userId), command, COMMAND_RULE, userId);
        return skill ? repo.getSkillById(skill.id) : null;
    }

    /**
     * AgentSkill \ubc30\uc5f4\uc744 system prompt \ube14\ub85d\uc73c\ub85c \ud3ec\ub9f7.
     * buildSkillPrompt / buildSkillPromptForIds \uacf5\ud1b5 helper.
     */
    private formatSkillsAsPrompt(skills: AgentSkill[]): string {
        if (skills.length === 0) return '';
        // Harness 과포화 가드 — 비차단 경고 (스킬은 계속 주입).
        const overload = assessSkillOverload(skills);
        if (overload.overloaded) {
            logger.warn(`[Skill 과포화] ${overload.reasons.join('; ')} — 스킬 통합/축소 검토 권장`);
        }
        const skillBlocks = skills.map((s) => skillBlock({ ...s, content: clipText(s.content, MAX_SKILL_CONTENT_LENGTH) })).join('\n\n');
        return `\n\n## \uc801\uc6a9\ub41c \uc2a4\ud0ac\n${skillBlocks}`;
    }

    /**
     * \ud65c\uc131\ud654\ub41c skill \uc758 tool_bindings \uc870\ud68c.
     *
     * \ud65c\uc131\ud654 \uae30\uc900 = agent_skill_assignments \uc758 agent_id \uac00 \ub2e4\uc74c \uc911 \ud558\ub098:
     *   - \uc778\uc790 agentId (\ud604\uc7ac \ucc44\ud305\uc758 \uc5d0\uc774\uc804\ud2b8)
     *   - '__global__' (\ubaa8\ub4e0 \uc5d0\uc774\uc804\ud2b8 \uacf5\ud1b5)
     *   - 'user:{userId}' (\uc0ac\uc6a9\uc790 \uac1c\uc778 \ud560\ub2f9)
     *
     * manifest \ud14c\uc774\ube14 (021 \ub9c8\uc774\uadf8\ub808\uc774\uc158) \ubd80\uc7ac \uc2dc \ube48 \ubc30\uc5f4 \ubc18\ud658 (graceful) \u2014
     * \ubcf8 \uba54\uc11c\ub4dc \ub3c4\uc785\uc740 \ubb34\uc601\ud5a5. ChatService.mergeToolsWithSkills() \uac00 \ube48 \ubc30\uc5f4\uc774\uba74
     * \uae30\uc874 \ub3d9\uc791 \uadf8\ub300\ub85c.
     *
     */
    /**
     * Manifest 모델 (021 마이그레이션) 의 prompt_md 를 시스템 프롬프트 블록으로 구성.
     *
     * 활성화 기준 = `getActiveSkillBindings` 와 동일 (agent + global + user:{userId}).
     * 같은 skill 의 최신 version 만 사용.
     *
     * manifest 테이블 부재 시 null 반환 (graceful) — system-prompt 가 legacy
     * `buildSkillPrompt` 로 fallback.
     *
     */
    /**
     * @returns prompt - 주입할 스킬 컨텍스트, skillNames - 실제로 주입된 스킬 이름(없으면 id).
     *
     * 종전에는 프롬프트 문자열만 돌려주고 어떤 스킬이 붙었는지는 버렸다. 그 탓에 호출부
     * (system-prompt)의 skillNames 가 항상 비었고 onSkillsActivated 콜백이 한 번도 호출되지
     * 않아 프론트의 "스킬 활성화" 표시가 뜨지 않았다(2026-08-02 실측: 21/21 주입인데 이름 0개).
     */
    async buildManifestPrompt(
        agentId: string, userId?: string, agentCategory?: string, query?: string,
        options: { offerOnOverflow?: boolean } = {},
    ): Promise<{ prompt: string; skillNames: string[] } | null> {
        let pool: Pool;
        try {
            await this.ensureInitialized();
            const { getUnifiedDatabase } = await import('../../data/models/unified-database');
            pool = getUnifiedDatabase().getPool();
        } catch (e) {
            logger.debug('manifest prompt — DB 미초기화', e);
            return null;
        }

        const params: unknown[] = [agentId, '__global__'];
        let userClause = '';
        if (userId) {
            userClause = ' OR asa.agent_id = $3';
            params.push(`user:${userId}`);
        }

        // agent_skills.status='active' 게이트 — git-ingest 가 draft 시점에 manifest 를 함께
        // 만들므로(2026-08-16 근본 개선) 승인 전 draft·확장 제거/업데이트로 archived 된
        // 스킬의 잔존 manifest 가 주입되지 않게 막는다. 할당된 manifest 는 전부
        // agent_skills 행을 가진다(git-ingest 동시 INSERT).
        //
        // 같은 스킬이 여러 배정(에이전트 + __global__ + user:)으로 중복 조회되면 DISTINCT ON 으로
        // 스킬당 1행만 남기되 **비-global 배정 행을 우선**한다 — global 행이 남으면 카테고리
        // 필터가 다시 걸려 명시 배정이 무시된다. LIMIT 은 dedupe 뒤에 걸어 중복 행이 15 슬롯을
        // 소모하지 않게 한다 (2026-08-30 — 종전엔 JS dedupe 가 priority 순 첫 행을 남겼고 LIMIT 이 먼저였다).
        const sql = `
            SELECT id, name, version, prompt_md, manifest_yaml, assigned_to, addon_id
            FROM (
                SELECT DISTINCT ON (sm.id)
                    sm.id, sm.version, sm.prompt_md, sm.manifest_yaml,
                    asa.agent_id AS assigned_to, asa.priority, ags.addon_id, ags.name
                FROM skill_manifests sm
                INNER JOIN agent_skill_assignments asa ON asa.skill_id = sm.id
                INNER JOIN agent_skills ags ON ags.id = sm.id AND ags.status = 'active'
                WHERE (asa.agent_id = $1 OR asa.agent_id = $2${userClause})
                  AND ${assignmentVisibleSql('asa', 'ags')}
                  AND ${modelInvocationSql('ags', 'enabled')}
                  AND sm.version = (
                      SELECT version FROM skill_manifests WHERE id = sm.id
                      ORDER BY ${SKILL_VERSION_LATEST_ORDER_SQL} LIMIT 1
                  )
                ORDER BY sm.id, (asa.agent_id = $2) ASC, asa.priority DESC NULLS LAST
            ) dedup
            ORDER BY priority DESC NULLS LAST, id ASC
            LIMIT 15
        `;
        let rows: Array<{ id: string; name: string; version: string; prompt_md: string; manifest_yaml: string; assigned_to: string; addon_id: string | null }>;
        try {
            const result = await pool.query<(typeof rows)[number]>(sql, params);
            rows = result.rows;
        } catch (e) {
            logger.debug('skill_manifests 조회 실패 (021 마이그레이션 미적용?) — null', e);
            return null;
        }
        if (rows.length === 0) return null;

        // 사용권(entitlement) 게이트 — 팩 스킬은 그 add-on 이 켜져 있고 조직 정책 `ADDON_ALLOWLIST` 에
        // 들어 있을 때만 주입한다(조직이 허용 목록을 둔 경우에만 걸린다 — add-on 은 전부 무료). 판정은 분리 모듈에.
        rows = await filterByAddonEntitlement(rows, userId);
        if (rows.length === 0) return null;

        // 주입 필터 — manifest-injection-filter.ts (순수): triggers 게이트 + `__global__` 배정만
        // 카테고리 필터. 에이전트/개인 명시 배정은 카테고리와 무관하게 주입한다 (2026-08-29 정정 —
        // 종전엔 명시 배정도 걸러 user 3 의 ecc 스킬이 배정돼 있어도 한 번도 주입되지 않았다).
        const filtered = rows.filter(r => shouldInjectManifestSkill(
            { id: r.id, manifestYaml: r.manifest_yaml, assignedTo: r.assigned_to },
            { agentId, agentCategory, query },
        ));
        if (filtered.length === 0) return null;

        // 주입 합계 상한 (프롬프트 다이어트 2026-09-05) — manifest-injection-plan.ts (순수): 페르소나 우선, 넘치면
        // 모델 선택(후보 목록 → load_skill) 또는 종전 결정적 규칙(순서대로 담고 나머지 건너뜀).
        // 모델이 load_skill 로 부르는 이름 — 조회(findSkillsByNames)가 보는 저장 이름이라야 부를 수 있다. 이름이 겹치면 가르는 이름
        // 조회에 없는 것(카탈로그 상한 밖, 조회 실패)은 부르라고 알리지 않는다 — 저장 이름으로 부르면 이름이 같은 다른 스킬이 열린다
        const callable = await this.searchCallable(userId, { omitContent: true }).then((r) => r.skills, (e: unknown): AgentSkill[] => {
            logger.warn(`부를 수 있는 스킬 조회 실패 — load_skill 안내 없이 배정된 본문만 싣는다: ${e instanceof Error ? e.message : String(e)}`);
            return [];
        });
        const callableIds = new Set(callable.map((s) => s.id));
        const callNames = skillCallNames(callable, userId);
        const nameOf = (r: { id: string; name: string }): string => callNames.get(r.id) ?? (r.name || r.id);
        const plan = planManifestInjection(filtered, {
            maxChars: SKILL_MANIFEST_INJECT_MAX_CHARS, perSkillMaxChars: SKILL_MANIFEST_PER_SKILL_MAX_CHARS,
            offerOnOverflow: options.offerOnOverflow === true,
            isPersona: (r) => r.id === AGENT_PERSONA_SKILL_ID_PREFIX + r.assigned_to,
            canLoad: (r) => callableIds.has(r.id),
            nameOf,
        });
        const injectedRows = plan.injected;
        if (plan.skipped.length > 0) logger.info(`manifest 주입 상한(${SKILL_MANIFEST_INJECT_MAX_CHARS}자) — agent=${agentId} 주입 ${injectedRows.length}개(${plan.injectedChars}자), 건너뜀: ${plan.skipped.map(r => r.id).join(', ')}`);
        if (plan.withheld.length > 0) logger.info(`load_skill 로 열 수 없어 후보에서 뺀 스킬 — agent=${agentId}: ${plan.withheld.map(r => r.id).join(', ')}`);
        const blocks = injectedRows.map(r => {
            const safeName = nameOf(r).replace(/[<>"&]/g, '');
            return `<skill_context name="${safeName}">\n${r.prompt_md}\n</skill_context>`;
        });
        const skillNames = injectedRows.map(r => manifestYamlField(r.manifest_yaml, 'name') || r.name || r.id);

        // 사용 기록 — 주입된 스킬 id/version (개인 union 분은 아래서 추가)
        const injected: Array<{ skillId: string; skillVersion?: string }> = injectedRows.map(r => ({ skillId: r.id, skillVersion: r.version }));

        // 개인 지정(user-assign) 스킬 중 manifest 미보유분 union — 확장 설치 스킬 등은
        // agent_skills 에만 존재하는데, manifest 스킬이 하나라도 있으면 legacy fallback 이
        // 실행되지 않아 지정해도 조용히 누락되던 갭 (2026-08-16). agent/global 스킬은
        // 기존대로 manifest 가 지배하고, 개인 지정분만 보충한다 (전체 15개 상한 유지).
        if (userId) {
            try {
                const manifestIds = new Set(rows.map(r => r.id));
                const userSkills = (await this.getUserSkills(userId)).filter(s =>
                    !isModelInvocationDisabled(s.manifestMeta) &&
                    !manifestIds.has(s.id) &&
                    matchesSkillTriggers(readMetaTriggers(s.manifestMeta), query) &&
                    (!agentCategory || s.category === agentCategory || s.category === 'general'));
                for (const s of userSkills.slice(0, Math.max(0, 15 - blocks.length))) {
                    const safeName = nameOf(s).replace(/[<>"&]/g, '');
                    blocks.push(`<skill_context name="${safeName}">\n${clipText(s.content, MAX_SKILL_CONTENT_LENGTH)}\n</skill_context>`);
                    skillNames.push(s.name);
                    injected.push({ skillId: s.id });
                }
            } catch (e) {
                logger.debug('개인 지정 스킬 union 실패 (manifest 분만 주입)', e);
            }
        }
        if (plan.offered.length > 0) {
            blocks.push(buildManifestOfferBlock(plan.offered, nameOf));
            logger.info(`manifest 합계 상한 초과 — 모델 선택: agent=${agentId} 후보 ${plan.offered.length}개 (${plan.offered.map(r => r.id).join(', ')})`);
        }
        recordSkillUsage(injected.map(i => ({ ...i, kind: 'inject' as const, userId, args: { agentId } })));
        return { prompt: `\n\n## 적용된 스킬 (manifest)\n${blocks.join('\n\n')}`, skillNames };
    }

    async getActiveSkillBindings(agentId: string, userId?: string): Promise<ActiveSkillBinding[]> {
        let pool: Pool;
        try {
            await this.ensureInitialized();
            const { getUnifiedDatabase } = await import('../../data/models/unified-database');
            pool = getUnifiedDatabase().getPool();
        } catch (e) {
            logger.debug('skill binding \uc870\ud68c \u2014 DB \ubbf8\ucd08\uae30\ud654', e);
            return [];
        }

        const params: unknown[] = [agentId, '__global__'];
        let userClause = '';
        if (userId) {
            userClause = ' OR asa.agent_id = $3';
            params.push(`user:${userId}`);
        }

        const sql = `
            SELECT stb.skill_id, stb.skill_version, stb.tool_name, stb.binding_mode
            FROM skill_tool_bindings stb
            INNER JOIN agent_skill_assignments asa ON asa.skill_id = stb.skill_id
            -- ⚠️ status 게이트 필수 — 확장을 지우거나 업데이트하면 구 스킬은 archived 가 되지만 배정 행은 남는다.
            -- 이 조인이 없으면 지운 스킬의 denied 바인딩이 계속 도구를 막는다 (2026-09-20 발견).
            INNER JOIN agent_skills ags ON ags.id = stb.skill_id AND ags.status = 'active'
            WHERE (asa.agent_id = $1 OR asa.agent_id = $2${userClause})
              AND ${assignmentVisibleSql('asa', 'ags')}
            ORDER BY stb.skill_id, stb.tool_name
        `;
        try {
            const result = await pool.query<ActiveSkillBinding>(sql, params);
            return result.rows;
        } catch (e) {
            logger.debug('skill_tool_bindings \uc870\ud68c \uc2e4\ud328 (\ub9c8\uc774\uadf8\ub808\uc774\uc158 021 \ubbf8\uc801\uc6a9?) \u2014 \ube48 \ubc30\uc5f4 \ubc18\ud658', e);
            return [];
        }
    }
}

/**
 * \ud65c\uc131\ud654\ub41c skill \uc758 \ub2e8\uc77c \ub3c4\uad6c binding row.
 * @see services/chat-service/tool-merger.ts \uc758 \ub3d9\uc77c \ud0c0\uc785
 */
export interface ActiveSkillBinding {
    skill_id: string;
    skill_version: string;
    tool_name: string;
    binding_mode: 'required' | 'allowed' | 'denied';
}

// ========================================
// 싱글톤
// ========================================

let skillManagerInstance: SkillManager | null = null;

export function getSkillManager(): SkillManager {
    if (!skillManagerInstance) {
        skillManagerInstance = new SkillManager();
    }
    return skillManagerInstance;
}
