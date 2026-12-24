/**
 * skill_assets 저장소 — 스킬에 딸린 파일(scripts·references·assets 등)의 원본 바이트.
 *
 * 스킬 본문이 가리키는 파일을 `load_skill(asset_paths)` 로 열 수 있게 한다. 설치기는 텍스트 파일만 넣는다(install/skill-assets).
 * 스킬을 지우면 함께 지워진다(103 ON DELETE CASCADE).
 *
 * @module addons/skill-runtime/data/skill-asset-repository
 */
import { v4 as uuidv4 } from 'uuid';
import { BaseRepository } from '../../../runtime-ports/db-access';

interface InsertSkillAssetInput {
    skillId: string;
    relPath: string;
    contentType?: string;
    content: Buffer;
}

export class SkillAssetRepository extends BaseRepository {
    /** 저장 — 같은 경로면 내용을 바꾼다(uq_skill_assets_path) */
    async upsert(input: InsertSkillAssetInput): Promise<void> {
        await this.query(
            `INSERT INTO skill_assets (id, skill_id, rel_path, content_type, size_bytes, content)
             VALUES ($1, $2, $3, $4, $5, $6)
             ON CONFLICT (skill_id, rel_path) DO UPDATE
               SET content_type = EXCLUDED.content_type,
                   size_bytes   = EXCLUDED.size_bytes,
                   content      = EXCLUDED.content`,
            [`skill-asset-${uuidv4()}`, input.skillId, input.relPath, input.contentType ?? 'text/plain', input.content.length, input.content],
        );
    }

    /** 딸린 파일을 입력과 같게 맞춘다 — 새 판에 없는 파일은 지운다 */
    async replaceAll(skillId: string, files: ReadonlyArray<Omit<InsertSkillAssetInput, 'skillId'>>): Promise<void> {
        await this.query(
            'DELETE FROM skill_assets WHERE skill_id = $1 AND NOT (rel_path = ANY($2::text[]))', [skillId, files.map((f) => f.relPath)],
        );
        for (const f of files) await this.upsert({ skillId, ...f });
    }

    /** 스킬들에 딸린 파일의 경로(본문 없이) */
    async listPaths(skillIds: readonly string[]): Promise<Array<{ id: string; skill_id: string; rel_path: string }>> {
        if (skillIds.length === 0) return [];
        const r = await this.query<{ id: string; skill_id: string; rel_path: string }>(
            'SELECT id, skill_id, rel_path FROM skill_assets WHERE skill_id = ANY($1::text[]) ORDER BY skill_id, rel_path', [[...skillIds]],
        );
        return r.rows;
    }

    /** 파일 본문 — id 로 */
    async readContents(ids: readonly string[]): Promise<Map<string, Buffer>> {
        if (ids.length === 0) return new Map();
        const r = await this.query<{ id: string; content: Buffer }>('SELECT id, content FROM skill_assets WHERE id = ANY($1::text[])', [[...ids]]);
        return new Map(r.rows.map((row) => [row.id, row.content]));
    }
}
