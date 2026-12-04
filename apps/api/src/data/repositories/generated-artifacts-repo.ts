/**
 * 생성 산출물 소유 레코드 저장소 (마이그레이션 168, P04 2026-09-23).
 * 파일 자체는 `tools/generated-media`(비공개 디렉토리), 판정은 `runtime-ports/artifact-store`.
 *
 * @module data/repositories/generated-artifacts-repo
 */
import { BaseRepository } from './base-repository';

export type ArtifactStorage = 'private' | 'legacy_public';
/**
 * 소유 형태(223) — guest 는 요청에 신원이 없던 생성물이라 로그인 없이 공개한다. user 행은 소유자 계정이 지워져
 * owner_user_id 가 NULL 이 돼도 user 그대로다(공개 판정을 owner NULL 로 하지 않는다 — runtime-ports/artifact-store).
 */
export type ArtifactOwnerKind = 'user' | 'guest';

export interface GeneratedArtifactRow {
    id: number;
    fileName: string;
    ownerUserId: string | null;
    ownerKind: ArtifactOwnerKind;
    sessionId: string | null;
    mime: string;
    sizeBytes: number;
    sha256: string | null;
    storage: ArtifactStorage;
    capability: string | null;
    createdAt: Date;
    deletedAt: Date | null;
}

interface RawRow {
    id: string; file_name: string; owner_user_id: string | null; owner_kind: ArtifactOwnerKind; session_id: string | null; mime: string; size_bytes: string;
    sha256: string | null; storage: ArtifactStorage; capability: string | null; created_at: Date; deleted_at: Date | null;
}

function map(r: RawRow): GeneratedArtifactRow {
    return {
        id: Number(r.id), fileName: r.file_name, ownerUserId: r.owner_user_id, ownerKind: r.owner_kind, sessionId: r.session_id, mime: r.mime,
        sizeBytes: Number(r.size_bytes), sha256: r.sha256, storage: r.storage, capability: r.capability, createdAt: r.created_at, deletedAt: r.deleted_at,
    };
}

export class GeneratedArtifactsRepository extends BaseRepository {
    /** ownerKind 는 호출자가 정한다(필수) — 빠뜨린 INSERT 는 열 기본값 'user'(비공개)가 된다 */
    async insert(input: { fileName: string; ownerUserId: string | null; ownerKind: ArtifactOwnerKind; sessionId: string | null; mime: string; sizeBytes: number; sha256: string; storage: ArtifactStorage; capability: string | null }): Promise<GeneratedArtifactRow> {
        const r = await this.query<RawRow>(
            `INSERT INTO generated_artifacts (file_name, owner_user_id, owner_kind, session_id, mime, size_bytes, sha256, storage, capability)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING *`,
            [input.fileName, input.ownerUserId, input.ownerKind, input.sessionId, input.mime, input.sizeBytes, input.sha256, input.storage, input.capability],
        );
        return map(r.rows[0]);
    }

    async getByFileName(fileName: string): Promise<GeneratedArtifactRow | null> {
        const r = await this.query<RawRow>('SELECT * FROM generated_artifacts WHERE file_name = $1', [fileName]);
        return r.rows[0] ? map(r.rows[0]) : null;
    }

    /** 보존 스윕이 지운 파일 — 행은 남기고 삭제 시각만 적는다(삭제된 파일은 반환하지 않는다) */
    async markDeleted(fileNames: string[]): Promise<number> {
        if (fileNames.length === 0) return 0;
        const r = await this.query('UPDATE generated_artifacts SET deleted_at = NOW() WHERE file_name = ANY($1) AND deleted_at IS NULL', [fileNames]);
        return r.rowCount ?? 0;
    }

    /** 주어진 파일명 중 삭제 표시된 것 — 보존 스윕이 디스크에 남은 삭제본(계정 삭제 때 지우지 못한 파일)을 찾는다 */
    async listDeletedAmong(fileNames: string[]): Promise<string[]> {
        if (fileNames.length === 0) return [];
        const r = await this.query<{ file_name: string }>(
            'SELECT file_name FROM generated_artifacts WHERE file_name = ANY($1) AND deleted_at IS NOT NULL', [fileNames]);
        return r.rows.map((row) => row.file_name);
    }
}
