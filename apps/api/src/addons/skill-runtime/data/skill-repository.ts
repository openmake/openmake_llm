/**
 * ============================================================
 * Skill Repository - 에이전트 스킬 데이터 접근 계층
 * ============================================================
 *
 * `agent_skills` / `agent_skill_assignments` 테이블의 CRUD 및 검색,
 * 에이전트-스킬 연결 관리를 담당합니다.
 *
 * @module data/repositories/skill-repository
 */

import { createLogger } from '../../../utils/logger';
import { skillFileRecords } from './skill-file-record';
import { upsertSkillManifest, extractPreservedManifestYaml, SKILL_VERSION_LATEST_ORDER_SQL, type SkillManifestRow } from './skill-manifest-sync';
import { BaseRepository, QueryParam } from '../../../data/repositories/base-repository';
import { assertResourceOwnerOrAdmin } from '../../../auth/ownership';
import { assertSkillMutationAllowed } from './skill-authz';
import { modelInvocationSql } from '../model-invocation';
import { rowToSkill } from './skill-row-mapper';
import { buildDraftQuery } from './skill-draft-query';
import { baseDataPort } from '../../../runtime-ports/base-data-port';
import { SkillAssignmentRepository } from './skill-assignment-repository';
import { SkillRevisionRepository, isRevisableChange } from './skill-revision-repository';
import type { SkillFileRecord } from '../../../runtime-ports/component-stores';
import type {
    ActorContext,
    AgentSkill,
    CategoryCountRow,
    CountRow,
    CreateSkillInput,
    DraftListOptions,
    DraftListResult,
    SkillOwnerRow,
    SkillSearchOptions,
    SkillSearchResult,
    SkillStatus,
    UpdateSkillInput,
} from './skill-repository-types';

const logger = createLogger('SkillRepository');

export type {
    AgentSkill,
    SkillStatus,
    DraftListOptions,
    DraftListResult,
    CreateSkillInput,
    UpdateSkillInput,
    SkillSearchOptions,
    SkillSearchResult,
} from './skill-repository-types';

/**
 * 산업 에이전트 페르소나 스킬 id 접두사 — skill-seeder 가 `system-skill-{agentId}` 로 만들어 그 에이전트에
 * 배정한다. `excludeAgentPersonas` 판정이 이 규칙과 한 쌍이다.
 */
export const AGENT_PERSONA_SKILL_ID_PREFIX = 'system-skill-';

export class SkillRepository extends BaseRepository {
    /** agent_skills ↔ skill_manifests 동기화 (fail-soft — 스킬 행은 이미 커밋됨) */
    private async syncManifest(row: SkillManifestRow): Promise<void> {
        try {
            await upsertSkillManifest((sql, params) => this.query(sql, params as QueryParam[]), row);
        } catch (e) {
            logger.warn(`skill_manifests 동기화 실패 (fail-soft): ${row.id} — ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    async createSkill(input: CreateSkillInput): Promise<AgentSkill> {
        const id = `skill-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
        const now = new Date();
        const nowIso = now.toISOString();

        await this.query(
            `INSERT INTO agent_skills (id, name, description, content, category, is_public, created_by, created_at, updated_at, source_repo, source_path)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)`,
            [
                id,
                input.name,
                input.description ?? null,
                input.content,
                input.category ?? 'general',
                input.isPublic ?? false,
                input.createdBy ?? null,
                nowIso,
                nowIso,
                input.sourceRepo ?? null,
                input.sourcePath ?? null,
            ]
        );

        await this.syncManifest({ id, name: input.name, description: input.description, category: input.category ?? 'general',
            content: input.content, createdBy: input.createdBy ?? null, isPublic: input.isPublic ?? false });

        const created = await this.getSkillById(id);
        return created ?? {
            id,
            name: input.name,
            description: input.description ?? '',
            content: input.content,
            category: input.category ?? 'general',
            isPublic: input.isPublic ?? false,
            createdBy: input.createdBy,
            createdAt: now,
            updatedAt: now,
            sourceRepo: input.sourceRepo,
            sourcePath: input.sourcePath,
        };
    }

    /**
     * 스킬을 수정합니다. actor가 주어지면 소유권을 검증합니다.
     * 시스템 스킬(createdBy=null)은 소유권 검증 없이 수정 가능합니다.
     * @param id - 스킬 ID
     * @param input - 수정 데이터
     * @param actor - (선택) 요청자 컨텍스트 (userId + userRole)
     */
    async updateSkill(id: string, input: UpdateSkillInput, actor?: ActorContext): Promise<AgentSkill | null> {
        const existing = await this.getSkillById(id);
        if (!existing) {
            return null;
        }

        // 소유권 검증: 사용자 스킬은 소유자/관리자, 시스템 스킬(createdBy NULL)은 관리자만.
        // skill_manifests.prompt_md 가 전 사용자 프롬프트 주입 SoT 라 시스템 스킬 본문 변경은 admin 한정
        if (actor) {
            assertSkillMutationAllowed(existing.createdBy, actor);
        }

        // 덮어쓰기 전 내용을 이력으로 남긴다(이전 버전 복원용, 203). 기록 실패는 수정을 막지 않는다.
        if (isRevisableChange(existing, input)) {
            await new SkillRevisionRepository(this.pool).snapshot(existing, actor?.userId ?? null)
                .catch((e) => logger.warn(`스킬 ${id} 수정 이력 기록 실패(수정은 계속): ${e instanceof Error ? e.message : String(e)}`));
        }

        const now = new Date();
        const nowIso = now.toISOString();
        const params: QueryParam[] = [
            input.name ?? existing.name,
            input.description !== undefined ? input.description : existing.description,
            input.content ?? existing.content,
            input.category ?? existing.category,
            input.isPublic !== undefined ? input.isPublic : existing.isPublic,
            nowIso,
            id,
        ];

        await this.query(
            `UPDATE agent_skills
             SET name = $1, description = $2, content = $3, category = $4, is_public = $5, updated_at = $6
             WHERE id = $7`,
            params
        );

        // ⚠️ 시스템 프롬프트 주입의 SoT 는 skill_manifests.prompt_md (buildManifestPrompt JOIN)이다.
        // agent_skills.content 만 바꾸면 실제 주입은 옛 내용 그대로라 "수정했는데 그대로"가 된다.
        // 2026-08-29: UPDATE 가 아니라 upsert — manifest 가 없던 레거시 스킬도 갱신 시점에 생긴다.
        if (input.content !== undefined && input.content !== existing.content) {
            const latest = await this.query<{ version: string; manifest_yaml: string | null }>(
                `SELECT version, manifest_yaml FROM skill_manifests WHERE id = $1 ORDER BY ${SKILL_VERSION_LATEST_ORDER_SQL} LIMIT 1`, [id]
            );
            await this.syncManifest({
                id, name: params[0] as string, description: params[1] as string | null, category: params[3] as string,
                content: input.content, createdBy: existing.createdBy ?? null, isPublic: params[4] as boolean,
                version: latest.rows[0]?.version,
                // triggers·tool_bindings 등 3키 밖 블록은 유지 — 다시 쓰면 트리거 게이트가 조용히 풀린다
                preservedYaml: extractPreservedManifestYaml(latest.rows[0]?.manifest_yaml),
            });
        }

        return this.getSkillById(id);
    }

    /**
     * 스킬을 삭제합니다. actor가 주어지면 소유권을 검증합니다.
     * 시스템 스킬(createdBy=null)은 소유권 검증 없이 삭제 가능합니다.
     * @param id - 스킬 ID
     * @param actor - (선택) 요청자 컨텍스트 (userId + userRole)
     */
    async deleteSkill(id: string, actor?: ActorContext): Promise<boolean> {
        // 소유권 검증 (updateSkill 과 동일 규칙 — 시스템 스킬 삭제는 관리자만)
        if (actor) {
            const existing = await this.getSkillById(id);
            if (existing) {
                assertSkillMutationAllowed(existing.createdBy, actor);
            }
        }

        const result = await this.query('DELETE FROM agent_skills WHERE id = $1', [id]);
        return (result.rowCount ?? 0) > 0;
    }

    /** 파일로 내보낼 때 함께 쓰는 판과 도구 사용 규칙 */
    async getFileRecord(id: string): Promise<SkillFileRecord> {
        return (await skillFileRecords((sql, params) => this.query(sql, params), [id])).get(id)!;
    }

    async getSkillById(id: string): Promise<AgentSkill | null> {
        const result = await this.query(
            `SELECT id, name, description, content, category, is_public, created_by, created_at, updated_at, source_repo, source_path, status, manifest_meta
             FROM agent_skills
             WHERE id = $1`,
            [id]
        );

        if (result.rows.length === 0) {
            return null;
        }

        return rowToSkill(result.rows[0]);
    }

    /** 이 사용자가 볼 수 있는 active 스킬 전부의 이름 — 이름이 겹치는지 가리는 데 쓰는 것만 읽는다(본문·설치 정보는 비어 있다) */
    async listVisibleNames(userId?: string): Promise<AgentSkill[]> {
        const result = await this.query(
            `SELECT id, name, is_public, created_by, status, jsonb_build_object('extensionName', manifest_meta->'extensionName') AS manifest_meta
             FROM agent_skills
             WHERE status = 'active' AND (created_by = $1 OR is_public = TRUE)`,
            [userId ?? null]
        );
        return result.rows.map((row) => rowToSkill(row));
    }

    async searchSkills(options: SkillSearchOptions): Promise<SkillSearchResult> {
        const conditions: string[] = [];
        const params: QueryParam[] = [];
        let paramIdx = 1;

        if (options.userId) {
            conditions.push(`(created_by = $${paramIdx} OR is_public = TRUE)`);
            params.push(options.userId);
            paramIdx += 1;
        } else {
            conditions.push('is_public = TRUE');
        }

        if (options.search) {
            conditions.push(`(name ILIKE $${paramIdx} OR description ILIKE $${paramIdx} OR content ILIKE $${paramIdx} OR id = ANY($${paramIdx + 1}::text[]))`);
            params.push(`%${this.escapeILike(options.search)}%`, [...(options.orIds ?? [])]);
            paramIdx += 2;
        }

        if (options.category) {
            conditions.push(`category = $${paramIdx}`);
            params.push(options.category);
            paramIdx += 1;
        }

        if (options.isPublic !== undefined) {
            conditions.push(`is_public = $${paramIdx}`);
            params.push(options.isPublic);
            paramIdx += 1;
        }

        // status 필터: 기본 'active'. 'all' 이면 필터 없음, 'draft' 면 draft 만.
        const statusFilter = options.status ?? 'active';
        if (statusFilter !== 'all') {
            conditions.push(`status = $${paramIdx}`);
            params.push(statusFilter);
            paramIdx += 1;
        }

        if (options.excludeAgentPersonas) {
            conditions.push(`NOT EXISTS (SELECT 1 FROM agent_skill_assignments asa WHERE asa.skill_id = agent_skills.id AND agent_skills.id = $${paramIdx}::text || asa.agent_id)`);
            params.push(AGENT_PERSONA_SKILL_ID_PREFIX);
            paramIdx += 1;
        }

        if (options.excludeCategories?.length) { conditions.push(`COALESCE(category, '') <> ALL($${paramIdx++}::text[])`); params.push([...options.excludeCategories]); }
        if (options.modelInvocation) conditions.push(modelInvocationSql('agent_skills', options.modelInvocation));
        const whereClause = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';

        const sortMap: Record<NonNullable<SkillSearchOptions['sortBy']>, string> = {
            newest: 'created_at DESC, id ASC',
            name: 'name ASC, id ASC',
            category: 'category ASC, name ASC, id ASC',
            updated: 'updated_at DESC, id ASC',
        };

        const sortKey = options.sortBy ?? 'newest';
        const orderBy = sortMap[sortKey] ?? sortMap.newest;

        const limit = Math.min(options.limit ?? 20, 200);
        const offset = Math.max(0, options.offset ?? 0);

        const countResult = await this.query<CountRow>(
            `SELECT COUNT(*) AS total
             FROM agent_skills
             ${whereClause}`,
            params
        );

        const dataParams: QueryParam[] = [...params, limit, offset];
        const dataResult = await this.query(
            `SELECT id, name, description, ${options.omitContent ? "''::text AS content" : 'content'}, category, is_public, created_by, created_at, updated_at, source_repo, source_path, status, manifest_meta
             FROM agent_skills
             ${whereClause}
             ORDER BY ${orderBy}
             LIMIT $${paramIdx} OFFSET $${paramIdx + 1}`,
            dataParams
        );

        return {
            skills: dataResult.rows.map((row) => rowToSkill(row)),
            total: parseInt(countResult.rows[0]?.total ?? '0', 10),
            limit,
            offset,
        };
    }

    async getCategories(): Promise<Array<{ category: string; count: number }>> {
        const result = await this.query<CategoryCountRow>(
            `SELECT COALESCE(category, 'general') AS category, COUNT(*)::text AS count
             FROM agent_skills
             GROUP BY COALESCE(category, 'general')
             ORDER BY category ASC`
        );

        return result.rows.map((row) => ({
            category: row.category,
            count: parseInt(row.count, 10),
        }));
    }

    /**
     * 시스템 스킬 업서트 (upsert) - 결정적 ID로 생성 또는 업데이트
     * 서버 시작 시 에이전트 스킬 자동 등록에 사용됩니다.
     * ID로 기존 스킬을 찾아 업데이트하거나 새로 생성합니다.
     * `manifestMeta` 는 준 칸만 바꾼다 — 저장된 다른 칸(043 이 채운 triggers 등)은 재시드해도 남는다.
     */
    async upsertSystemSkill(id: string, input: CreateSkillInput & { manifestMeta?: Record<string, unknown> }): Promise<AgentSkill> {
        const nowIso = new Date().toISOString();
        // 시스템 스킬 재시드 = active 강제. 누군가 system skill 을 archived 로 바꿔도
        // 부트스트랩 재실행 시 자동 복구됨 (시스템 스킬은 늘 active 가 invariant).
        const result = await this.query(
            `INSERT INTO agent_skills (id, name, description, content, category, is_public, created_by, created_at, updated_at, source_repo, source_path, status, manifest_meta)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'active', $12::jsonb)
             ON CONFLICT (id) DO UPDATE
             SET name = EXCLUDED.name,
                 description = EXCLUDED.description,
                 content = EXCLUDED.content,
                 category = EXCLUDED.category,
                 is_public = EXCLUDED.is_public,
                 updated_at = EXCLUDED.updated_at,
                 source_path = EXCLUDED.source_path,
                 status = 'active',
                 manifest_meta = COALESCE(agent_skills.manifest_meta || EXCLUDED.manifest_meta, EXCLUDED.manifest_meta, agent_skills.manifest_meta),
                 addon_id = NULL
             RETURNING id, name, description, content, category, is_public, created_by, created_at, updated_at, source_repo, source_path, status, manifest_meta`,
            [
                id,
                input.name,
                input.description ?? null,
                input.content,
                input.category ?? 'general',
                input.isPublic ?? true,
                input.createdBy ?? null,
                nowIso,
                nowIso,
                input.sourceRepo ?? null,
                input.sourcePath ?? null,
                input.manifestMeta ? JSON.stringify(input.manifestMeta) : null,
            ]
        );
        await this.syncManifest({ id, name: input.name, description: input.description, category: input.category ?? 'general',
            content: input.content, createdBy: input.createdBy ?? null, isPublic: input.isPublic ?? true });
        if (result.rows.length > 0) {
            return rowToSkill(result.rows[0]);
        }
        // fallback (should not normally happen)
        return {
            id,
            name: input.name,
            description: input.description ?? '',
            content: input.content,
            category: input.category ?? 'general',
            isPublic: input.isPublic ?? true,
            createdAt: new Date(),
            updatedAt: new Date(),
        };
    }

    // ────────────────────────────────────────────────────────────
    // Assignment facade — 실제 구현은 SkillAssignmentRepository.
    // 기존 호출자가 SkillRepository 하나만 사용해 둘 다 호출 가능.
    // ────────────────────────────────────────────────────────────
    private get assignments(): SkillAssignmentRepository {
        return new SkillAssignmentRepository(this.pool);
    }
    async assignSkillToAgent(agentId: string, skillId: string, priority: number = 0): Promise<void> {
        return this.assignments.assignSkillToAgent(agentId, skillId, priority);
    }
    async removeSkillFromAgent(agentId: string, skillId: string): Promise<void> {
        return this.assignments.removeSkillFromAgent(agentId, skillId);
    }
    async getSkillsForAgent(agentId: string, userId?: string, agentCategory?: string, opts: { excludeModelDisabled?: boolean } = {}): Promise<AgentSkill[]> {
        return this.assignments.getSkillsForAgent(agentId, userId, agentCategory, opts);
    }
    async getSkillIdsForAgent(agentId: string, userId?: string): Promise<string[]> {
        return this.assignments.getSkillIdsForAgent(agentId, userId);
    }
    async assignSkillToUser(userId: string, skillId: string, priority: number = 0): Promise<void> {
        return this.assignments.assignSkillToUser(userId, skillId, priority);
    }
    async removeSkillFromUser(userId: string, skillId: string): Promise<void> {
        return this.assignments.removeSkillFromUser(userId, skillId);
    }
    async getUserSkillIds(userId: string): Promise<string[]> {
        return this.assignments.getUserSkillIds(userId);
    }
    async getUserSkills(userId: string): Promise<AgentSkill[]> {
        return this.assignments.getUserSkills(userId);
    }

    /**
     * 스킬 status 를 변경합니다 (draft → active 승인, draft → archived 거절 등).
     * actor 가 주어지면 소유권을 검증합니다. 시스템 스킬(createdBy=null) 은 admin 만 변경 가능.
     */
    async updateStatus(id: string, status: SkillStatus, actor?: ActorContext): Promise<AgentSkill | null> {
        const existing = await this.getSkillById(id);
        if (!existing) {
            return null;
        }

        if (actor) {
            if (existing.createdBy) {
                assertResourceOwnerOrAdmin(existing.createdBy, actor.userId, actor.userRole);
            } else if (actor.userRole !== 'admin') {
                throw new Error('ADMIN_REQUIRED: 시스템 스킬 status 변경은 관리자만 가능합니다');
            }
        }

        const nowIso = new Date().toISOString();
        await this.query(
            `UPDATE agent_skills SET status = $1, updated_at = $2 WHERE id = $3`,
            [status, nowIso, id]
        );
        return this.getSkillById(id);
    }

    /**
     * draft 상태 스킬 목록 (페이지네이션).
     * target='user' → 본인 draft 만. 'system' → admin 이 본 system draft (createdBy IS NULL).
     * 'all' → admin 이 전체 draft (소유자 무관).
     */
    async listDrafts(options: DraftListOptions): Promise<DraftListResult> {
        const q = buildDraftQuery(options);
        const countResult = await this.query<CountRow>(q.countSql, q.params);
        const dataResult = await this.query(q.dataSql, q.dataParams);
        // 확장 이름은 Base 테이블(user_extensions)이라 포트로 채운다 — 확장 유래가 아닌 draft 는 이름 없이 그대로
        const extIds = dataResult.rows.map((row) => row.extension_id).filter((id): id is string => typeof id === 'string' && id !== '');
        const names = await baseDataPort.userExtensions.namesByIds(extIds);
        return {
            drafts: dataResult.rows.map((row) => rowToSkill(
                typeof row.extension_id === 'string' && names.has(row.extension_id) ? { ...row, extension_name: names.get(row.extension_id) } : row,
            )),
            total: parseInt(countResult.rows[0]?.total ?? '0', 10),
            limit: q.limit,
            offset: q.offset,
        };
    }

    async getSkillOwner(skillId: string): Promise<string | null> {
        const result = await this.query<SkillOwnerRow>(
            `SELECT created_by
             FROM agent_skills
             WHERE id = $1`,
            [skillId]
        );

        if (result.rows.length === 0) {
            return null;
        }

        return result.rows[0].created_by;
    }

    private escapeILike(str: string): string {
        return str.replace(/[%_]/g, '\\$&');
    }
}
