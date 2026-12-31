/**
 * 스킬 구성요소 저장 — Base 확장 플랫폼(설치 엔진·확장 수명주기·마켓 게시)이 쓰는 스킬 테이블 연산
 * (계약 `runtime-ports/component-stores.ts` `SkillComponentStore`, 2026-10-18).
 *
 * 호출자가 넘긴 DB 연결로 나간다. 트랜잭션 밖에서 부르는 조회·제거는 재시도 래퍼를 쓴다.
 * 데이터 모듈(`data-module.ts`)에 실려 꺼진 add-on 도 호스트가 불러온다 — 런타임에 기대지 말 것.
 *
 * @module addons/skill-runtime/data/skill-component-store
 */
import * as crypto from 'crypto';
import type { Pool } from 'pg';
import type {
    SkillComponentStore, StoreDb, ExportSkill, ExportSkillAsset, ExportSkillCandidate, ImportedSkillRow, InstalledSkillInput, SkillFileRecord, SkillToolBinding,
} from '../../../runtime-ports/component-stores';
import type { ModelInvocation } from '../../../config/skill-compat';
import { withRetry } from '../../../runtime-ports/db-access';
import { modelInvocationSql } from '../model-invocation';
import { SkillAssetRepository } from './skill-asset-repository';
import { skillFileRecords } from './skill-file-record';
import { SkillRevisionRepository } from './skill-revision-repository';

/**
 * 스킬 내용 지문 — 설명·본문·번들 파일(경로 + 바이트 sha256, 경로 바이트순). `installedSkillFingerprint` 와 같은 식이다.
 * 모델이 보는 것(설명은 목록·제안, 본문은 주입, 번들은 load_skill 자산)이 하나라도 바뀌면 지문이 달라진다.
 * `s` 는 agent_skills 별칭.
 */
const SKILL_FINGERPRINT_SQL = `encode(sha256(
        convert_to(coalesce(s.description, '') || chr(31) || coalesce(s.content, '') || chr(30)
            || coalesce((SELECT string_agg(a.rel_path || ':' || encode(sha256(a.content), 'hex'), chr(10) ORDER BY a.rel_path COLLATE "C")
                           FROM skill_assets a WHERE a.skill_id = s.id), ''), 'UTF8')), 'hex')`;

export function skillComponentStore(db: StoreDb): SkillComponentStore {
    /** 종전 BaseRepository.query 와 같은 재시도 래퍼 */
    const retried = <T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params: unknown[]) =>
        withRetry(() => db.query<T>(sql, params), { operation: sql.substring(0, 50) });

    /** 번들 파일을 입력과 같게 맞춘다 — 새 판에 없는 파일은 지운다 */
    const writeAssets = (skillId: string, assets: InstalledSkillInput['assets']): Promise<void> =>
        new SkillAssetRepository(db as unknown as Pool).replaceAll(skillId, assets);
    /** 저장 메타 — 업데이트가 같은 행을 찾는 식별자를 함께 남긴다 */
    const installedMeta = (input: InstalledSkillInput): string => JSON.stringify({ ...input.manifestMeta, componentId: input.componentId });
    const insertManifest = (id: string, input: InstalledSkillInput) => db.query(
        `INSERT INTO skill_manifests
           (id, version, manifest_yaml, prompt_md, checksum, signature, created_by, is_public, created_at)
         VALUES ($1, $2, $3, $4, $5, NULL, $6, FALSE, NOW())`,
        [id, input.manifest.version, input.manifest.rawYaml, input.content, input.manifest.checksum, input.createdBy],
    );
    /** 도구 사용 규칙을 입력과 같게 맞춘다 — 주입 manifest 행(판)에 묶인다 */
    const writeBindings = async (id: string, input: InstalledSkillInput): Promise<void> => {
        await db.query(`DELETE FROM skill_tool_bindings WHERE skill_id = $1`, [id]);
        if (input.toolBindings.length === 0) return;
        const version = (await db.query<{ version: string }>(
            `SELECT version FROM skill_manifests WHERE id = $1 ORDER BY created_at DESC LIMIT 1`, [id],
        )).rows[0]?.version;
        for (const b of input.toolBindings) {
            await db.query(
                `INSERT INTO skill_tool_bindings (skill_id, skill_version, tool_name, binding_mode, args_schema_json) VALUES ($1, $2, $3, $4, $5)`,
                [id, version, b.toolName, b.mode, b.argsSchema ? JSON.stringify(b.argsSchema) : null],
            );
        }
    };
    const assignToOwner = async (id: string, input: InstalledSkillInput): Promise<void> => {
        if (!input.assignToOwner || input.status !== 'active') return;
        await db.query(
            `INSERT INTO agent_skill_assignments (agent_id, skill_id, priority)
             VALUES ($1, $2, 0) ON CONFLICT (agent_id, skill_id) DO NOTHING`,
            [`user:${input.createdBy}`, id],
        );
    };

    return {
        async insertInstalled(input) {
            const id = `user-skill-${crypto.randomUUID()}`;
            await db.query(
                `INSERT INTO agent_skills
                   (id, name, description, content, category, is_public, created_by, status, manifest_meta, extension_id)
                 VALUES ($1, $2, $3, $4, $5, FALSE, $6, $7, $8::jsonb, $9)`,
                [id, input.name, input.description, input.content, input.category, input.createdBy, input.status, installedMeta(input), input.extensionId],
            );
            // 시스템 프롬프트 주입의 SoT 는 skill_manifests 라 함께 쓴다 — 트랜잭션 안이라 실패하면 설치 전체를 되돌린다
            await insertManifest(id, input);
            await writeBindings(id, input);
            await writeAssets(id, input.assets);
            await assignToOwner(id, input);
            return { id };
        },

        async replaceInstalled(id, input, replacedBy) {
            const prev = (await db.query<{ id: string; name: string; description: string | null; content: string; category: string | null }>(
                `SELECT id, name, description, content, category FROM agent_skills WHERE id = $1 FOR UPDATE`, [id],
            )).rows[0];
            if (!prev) throw new Error(`SKILL_NOT_FOUND: ${id}`);
            await new SkillRevisionRepository(db as unknown as Pool).snapshot(
                { ...prev, description: prev.description ?? '', category: prev.category ?? 'general' }, replacedBy,
            );
            await db.query(
                `UPDATE agent_skills
                    SET name = $2, description = $3, content = $4, category = $5, status = $6, manifest_meta = $7::jsonb,
                        extension_id = $8, updated_at = NOW()
                  WHERE id = $1`,
                [id, input.name, input.description, input.content, input.category, input.status, installedMeta(input), input.extensionId],
            );
            // 주입은 그 id 의 최신 manifest 행을 읽는다 — 판마다 행이 있을 수 있어 모두 새 본문으로 맞춘다(행 삭제는 도구 바인딩까지 지운다)
            const updated = await db.query(
                `UPDATE skill_manifests SET manifest_yaml = $2, prompt_md = $3, checksum = $4 WHERE id = $1`,
                [id, input.manifest.rawYaml, input.content, input.manifest.checksum],
            );
            if ((updated.rowCount ?? 0) === 0) await insertManifest(id, input);
            await writeBindings(id, input);
            await writeAssets(id, input.assets);
            await assignToOwner(id, input);
        },

        async listInstalled(extensionId) {
            const r = await db.query<{ id: string; name: string; status: string; component_id: string | null; fingerprint: string; bindings: SkillToolBinding[]; uploaded: Record<string, string> | null; model_invocation: ModelInvocation }>(
                `SELECT s.id, s.name, s.status, s.manifest_meta->>'componentId' AS component_id, s.manifest_meta->'uploadedVersions' AS uploaded, ${SKILL_FINGERPRINT_SQL} AS fingerprint,
                        CASE WHEN ${modelInvocationSql('s', 'disabled')} THEN 'disabled' ELSE 'enabled' END AS model_invocation,
                        COALESCE((SELECT json_agg(json_build_object('toolName', b.tool_name, 'mode', b.binding_mode, 'argsSchema', b.args_schema_json) ORDER BY b.tool_name COLLATE "C")
                                    FROM skill_tool_bindings b WHERE b.skill_id = s.id), '[]'::json) AS bindings
                   FROM agent_skills s WHERE s.extension_id = $1 ORDER BY s.name, s.id`,
                [extensionId],
            );
            return r.rows.map((x) => ({ id: x.id, name: x.name, status: x.status, componentId: x.component_id, fingerprint: x.fingerprint, toolBindings: x.bindings, uploadedVersions: x.uploaded ?? {}, modelInvocation: x.model_invocation }));
        },

        async removeByIds(ids) {
            if (ids.length === 0) return;
            await db.query(`DELETE FROM agent_skill_assignments WHERE skill_id = ANY($1::text[])`, [[...ids]]);
            await db.query(
                `UPDATE agent_skills SET status = 'archived', extension_id = NULL, updated_at = NOW() WHERE id = ANY($1::text[])`, [[...ids]],
            );
        },

        async getImportedSkill(skillId) {
            const r = await db.query<ImportedSkillRow>(
                `SELECT id, name, description, category, content, manifest_meta FROM agent_skills WHERE id=$1`,
                [skillId],
            );
            return r.rows[0] ?? null;
        },

        async listLinked(extensionId) {
            const r = await retried<{ id: string; name: string; status: string }>(
                `SELECT id, name, status FROM agent_skills WHERE extension_id=$1 ORDER BY name`,
                [extensionId],
            );
            return r.rows;
        },

        async removeLinked(extensionId) {
            // 배정도 함께 걷는다 — archived 스킬에 배정이 남으면 도구 바인딩이 계속 따라온다(2026-09-20).
            await retried(
                `DELETE FROM agent_skill_assignments WHERE skill_id IN (SELECT id FROM agent_skills WHERE extension_id=$1)`,
                [extensionId],
            );
            await retried(`UPDATE agent_skills SET status='archived' WHERE extension_id=$1`, [extensionId]);
        },

        async listExportCandidates(userId) {
            const r = await db.query<ExportSkillCandidate>(
                `SELECT id, name, description, category FROM agent_skills
                  WHERE created_by = $1 AND status = 'active' AND extension_id IS NULL ORDER BY updated_at DESC`, [userId]);
            return r.rows;
        },

        async getForExport(userId, ids) {
            if (ids.length === 0) return [];
            const r = await db.query<Omit<ExportSkill, keyof SkillFileRecord>>(
                `SELECT id, name, description, content, category, manifest_meta FROM agent_skills
              WHERE created_by = $1 AND id = ANY($2::text[]) AND status = 'active' AND extension_id IS NULL`, [userId, [...ids]]);
            const records = await skillFileRecords((sql, params) => db.query(sql, params), r.rows.map((s) => s.id));
            return r.rows.map((s) => ({ ...s, ...records.get(s.id)! }));
        },

        async getAssetsForExport(skillIds) {
            if (skillIds.length === 0) return [];
            const r = await db.query<ExportSkillAsset>(
                `SELECT skill_id, rel_path, content_type, content FROM skill_assets WHERE skill_id = ANY($1::text[]) ORDER BY skill_id, rel_path`, [[...skillIds]]);
            return r.rows;
        },
    };
}
