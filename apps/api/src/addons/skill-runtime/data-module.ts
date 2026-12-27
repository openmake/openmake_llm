/**
 * 스킬 add-on 의 데이터 의무 — 꺼져 있어도 호스트가 불러온다(addon-host/data-data.ts). 런타임·매니저 없이 SQL 만 쓴다.
 * 종전 Base 의 사용자 삭제(data/user-manager.ts)·내보내기(controllers/export.controller.ts)에 있던 스킬 부분과, Base 확장
 * 플랫폼이 쓰는 스킬 구성요소 저장 연산(stores.skills)을 싣는다(2026-10-18).
 *
 * @module addons/skill-runtime/data-module
 */
import type { AddonDataModule } from '../../runtime-ports/addon-data';
import { getPool } from '../../runtime-ports/db-access';
import { skillComponentStore } from './data/skill-component-store';

/**
 * 남이 먼저 만든 계정에 남아 있는 스킬을 센다(지우거나 끄지 않는다 — 주인이 보고 정한다).
 * assignedSkills 는 본인에게 배정된 활성 스킬로 모든 대화에 자동으로 들어간다(누가 만들었든 — 만든 사람이 비공개로 바꿔 지금은 빠지는 것도
 * 다시 공개하면 들어가므로 센다). skills 는 배정하지 않은 본인
 * 스킬로 주인이나 모델이 골라야 쓰인다 — 승인 전 초안도 세고, 보관된 것은 세지 않는다.
 */
const countPlantedSkills: NonNullable<AddonDataModule['onCredentialsRevoked']> = async (tx, userId) => {
    const row = (await tx.query(
        `WITH mine AS (
             SELECT s.status, s.created_by,
                    EXISTS (SELECT 1 FROM agent_skill_assignments a WHERE a.skill_id = s.id AND a.agent_id = $2) AS assigned
               FROM agent_skills s
              WHERE s.created_by = $1 OR s.id IN (SELECT skill_id FROM agent_skill_assignments WHERE agent_id = $2)
         )
         SELECT COUNT(*) FILTER (WHERE assigned AND status = 'active')::int AS assigned_skills,
                COUNT(*) FILTER (WHERE created_by = $1 AND status <> 'archived' AND NOT (assigned AND status = 'active'))::int AS skills
           FROM mine`,
        [userId, `user:${userId}`],
    )).rows[0] as { assigned_skills: number; skills: number };
    return { closed: {}, review: { assignedSkills: row.assigned_skills, skills: row.skills } };
};

export const skillDataModule: AddonDataModule = {
    onCredentialsRevoked: countPlantedSkills,
    stores: { skills: skillComponentStore },

    async exportUserData(userId) {
        const pool = getPool();
        const [manifests, skills] = await Promise.all([
            // skill_manifests 에는 updated_at 이 없다(#783 배포 후 failedCategories 로 드러난 옛 컬럼 참조).
            pool.query(
                `SELECT id, version, manifest_yaml, prompt_md, examples_md, checksum, is_public, created_by, created_at
                 FROM skill_manifests WHERE created_by = $1 ORDER BY created_at DESC`,
                [userId],
            ),
            pool.query(
                `SELECT id, name, description, content, category, is_public, created_by, created_at, updated_at
                 FROM agent_skills WHERE created_by = $1 ORDER BY created_at DESC`,
                [userId],
            ),
        ]);
        return { skillManifests: manifests.rows, agentSkills: skills.rows };
    },

    async onUserDelete(tx, userId) {
        await tx.query('DELETE FROM agent_skills WHERE created_by = $1', [userId]);
        // [GDPR Phase A Fix 1] skill_manifests.created_by FK 는 ON DELETE SET NULL — 사용자 삭제 시 manifest 가 system 소유
        // (created_by=NULL)로 바뀌어 다른 사용자에게 implicit grant 된다. SET NULL 이 발동하기 전에 is_public=false 를 강제해
        // 어떤 사용자에게도 노출되지 않는 행으로 남긴다(운영자가 처음부터 system 으로 만든 manifest 는 영향 없음).
        await tx.query('UPDATE skill_manifests SET is_public = FALSE WHERE created_by = $1 AND is_public = TRUE', [userId]);
        // 스킬 사용 기록·자동 선택 기록 — user_id 가 NOT NULL 이고 FK 가 없어 지우지 않으면 누가 무엇을 썼는지가 남는다
        await tx.query('DELETE FROM skill_audit_log WHERE user_id = $1', [userId]);
        await tx.query('DELETE FROM skill_auto_select_log WHERE user_id = $1', [userId]);
    },
};
