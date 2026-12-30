/**
 * SkillAssignmentRepository — 에이전트/사용자 ↔ 스킬 binding 관리.
 *
 * skill-repository.ts 에서 추출 (max-lines 정책 + 책임 분리).
 * `agent_skill_assignments` 테이블 전용. agent_id 가 '__global__' 또는
 * 'user:{userId}' 패턴인 경우도 같은 테이블로 표현.
 * 읽는 조회는 모두 assignmentVisibleSql 을 건다 — 배정한 뒤 비공개로 바뀐 스킬이 개인 배정으로 나가지 않게.
 *
 * @module data/repositories/skill-assignment-repository
 */
import { BaseRepository, type QueryParam } from '../../../data/repositories/base-repository';
import { assignmentVisibleSql } from './skill-authz';
import { modelInvocationSql } from '../model-invocation';
import type { AgentSkill } from './skill-repository';
import { rowToSkill } from './skill-row-mapper';

interface SkillIdRow {
    skill_id: string;
}

export class SkillAssignmentRepository extends BaseRepository {
    /** agent ↔ skill 명시 binding (priority 정렬 키) */
    async assignSkillToAgent(agentId: string, skillId: string, priority: number = 0): Promise<void> {
        await this.query(
            `INSERT INTO agent_skill_assignments (agent_id, skill_id, priority, created_at)
             VALUES ($1, $2, $3, NOW())
             ON CONFLICT (agent_id, skill_id) DO UPDATE
             SET priority = EXCLUDED.priority`,
            [agentId, skillId, priority]
        );
    }

    async removeSkillFromAgent(agentId: string, skillId: string): Promise<void> {
        await this.query(
            'DELETE FROM agent_skill_assignments WHERE agent_id = $1 AND skill_id = $2',
            [agentId, skillId]
        );
    }

    /**
     * 에이전트에 연결된 스킬 목록 반환.
     *   - 에이전트 고유 스킬 + '__global__' 가상 에이전트 스킬
     *   - userId 가 주어지면 'user:{userId}' 개인 스킬도 포함 (카테고리 일치 또는 'general')
     *   - status='active' 만 (draft/archived 는 prompt 주입 경로에서 차단)
     *   - excludeModelDisabled 면 모델이 스스로 부를 수 없는 스킬을 뺀다(시스템 프롬프트용). 사람이 보는 배정 목록은 주지 않는다
     */
    async getSkillsForAgent(agentId: string, userId?: string, agentCategory?: string, opts: { excludeModelDisabled?: boolean } = {}): Promise<AgentSkill[]> {
        const conditions: string[] = ['a.agent_id = $1', "a.agent_id = '__global__'"];
        const params: QueryParam[] = [agentId];

        if (userId) {
            if (agentCategory) {
                // 'general' 은 카테고리 무관 통과 — 확장 설치 스킬 등 기본 카테고리가 general 이라
                // 에이전트 선택 턴마다 제외돼 개인 지정(user-assign)이 무의미하던 갭 (2026-08-16).
                // 지정은 사용자의 명시적 opt-in 이고 아래 LIMIT 캡이 과주입을 막는다.
                conditions.push(`(a.agent_id = $${params.length + 1} AND (s.category = $${params.length + 2} OR s.category = 'general'))`);
                params.push(`user:${userId}`, agentCategory);
            } else {
                conditions.push(`a.agent_id = $${params.length + 1}`);
                params.push(`user:${userId}`);
            }
        }

        const whereClause = conditions.join(' OR ');
        const result = await this.query(
            `SELECT s.id, s.name, s.description, s.content, s.category, s.is_public,
                    s.created_by, s.created_at, s.updated_at, s.source_repo, s.source_path,
                    s.status, s.manifest_meta,
                    MIN(a.priority) AS priority
             FROM agent_skills s
             JOIN agent_skill_assignments a ON s.id = a.skill_id
             WHERE (${whereClause}) AND s.status = 'active' AND ${assignmentVisibleSql('a', 's')}${opts.excludeModelDisabled ? ` AND ${modelInvocationSql('s', 'enabled')}` : ''}
             GROUP BY s.id, s.name, s.description, s.content, s.category, s.is_public,
                      s.created_by, s.created_at, s.updated_at, s.source_repo, s.source_path,
                      s.status, s.manifest_meta
             ORDER BY MIN(a.priority) ASC, s.name ASC
             LIMIT $${params.length + 1}`,
            [...params, 15]
        );
        return result.rows.map((row) => rowToSkill(row));
    }

    /** 에이전트에 연결된 skill ID 목록 (__global__ 포함, userId 개인 스킬 포함) */
    async getSkillIdsForAgent(agentId: string, userId?: string): Promise<string[]> {
        const conditions: string[] = ['a.agent_id = $1', "a.agent_id = '__global__'"];
        const params: QueryParam[] = [agentId];

        if (userId) {
            conditions.push('a.agent_id = $2');
            params.push(`user:${userId}`);
        }

        const whereClause = conditions.join(' OR ');
        const result = await this.query<SkillIdRow>(
            `SELECT DISTINCT a.skill_id
             FROM agent_skill_assignments a
             JOIN agent_skills s ON s.id = a.skill_id
             WHERE (${whereClause}) AND ${assignmentVisibleSql('a', 's')}`,
            params
        );
        return result.rows.map((row) => row.skill_id);
    }

    /** 사용자 개인 스킬 할당 ('user:{userId}' 가상 에이전트 ID 패턴) */
    async assignSkillToUser(userId: string, skillId: string, priority: number = 0): Promise<void> {
        await this.query(
            `INSERT INTO agent_skill_assignments (agent_id, skill_id, priority, created_at)
             VALUES ($1, $2, $3, NOW())
             ON CONFLICT (agent_id, skill_id) DO UPDATE
             SET priority = EXCLUDED.priority`,
            [`user:${userId}`, skillId, priority]
        );
    }

    async removeSkillFromUser(userId: string, skillId: string): Promise<void> {
        await this.query(
            'DELETE FROM agent_skill_assignments WHERE agent_id = $1 AND skill_id = $2',
            [`user:${userId}`, skillId]
        );
    }

    async getUserSkillIds(userId: string): Promise<string[]> {
        const result = await this.query<SkillIdRow>(
            `SELECT a.skill_id
             FROM agent_skill_assignments a
             JOIN agent_skills s ON s.id = a.skill_id
             WHERE a.agent_id = $1 AND ${assignmentVisibleSql('a', 's')}`,
            [`user:${userId}`]
        );
        return result.rows.map((row) => row.skill_id);
    }

    /**
     * 사용자 개인 할당 스킬 전체 목록 (status='active' 만 — draft/archived 제외).
     */
    async getUserSkills(userId: string): Promise<AgentSkill[]> {
        const result = await this.query(
            `SELECT s.id, s.name, s.description, s.content, s.category, s.is_public,
                    s.created_by, s.created_at, s.updated_at, s.source_repo, s.source_path,
                    s.status, s.manifest_meta
             FROM agent_skills s
             JOIN agent_skill_assignments a ON s.id = a.skill_id
             WHERE a.agent_id = $1 AND s.status = 'active' AND ${assignmentVisibleSql('a', 's')}
             ORDER BY a.priority ASC, s.name ASC`,
            [`user:${userId}`]
        );
        return result.rows.map((row) => rowToSkill(row));
    }
}
