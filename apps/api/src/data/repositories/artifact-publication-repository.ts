/**
 * @module data/repositories/artifact-publication-repository
 * @description Artifact Publication CRUD — Claude Code Artifacts 동등 공유 모델.
 *
 * 도입 (2026-06-23): 채팅 내 artifact 를 독립 뷰어 URL 로 publish + 공유.
 * 논리적 artifact(session_id + artifact_id) 당 publication 1건 (upsert).
 *
 * visibility:
 *   - private       : 소유자 본인만
 *   - authenticated : 인증된 모든 사용자
 *   - link          : share_token 보유자 (비인증 허용)
 *
 * @see db/migrations/047_artifact_publications.sql
 */
import { randomBytes } from 'crypto';
import { BaseRepository } from './base-repository';

export type ArtifactVisibility = 'private' | 'authenticated' | 'link';

export interface ArtifactPublicationRow {
    publication_id: string;
    session_id: string;
    artifact_id: string;
    owner_user_id: string;
    visibility: ArtifactVisibility;
    share_token: string | null;
    shared_version: number | null;
    icon: string | null;
    title: string | null;
    created_at: string;
    updated_at: string;
}

interface UpsertPublicationInput {
    sessionId: string;
    artifactId: string;
    ownerUserId: string;
    visibility: ArtifactVisibility;
    sharedVersion?: number | null;
    icon?: string | null;
    title?: string | null;
}

/** link 공유용 불추측 토큰 (URL-safe, 32바이트 → 43자 base64url). */
function generateShareToken(): string {
    return randomBytes(32).toString('base64url');
}

/** UUID 형식 검증 — 비-UUID pubId 가 UUID 컬럼 쿼리에 들어가 DB 에러(500) 나는 것 방지. */
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
function isUuid(s: string): boolean {
    return UUID_RE.test(s);
}

export class ArtifactPublicationRepository extends BaseRepository {
    /**
     * publication upsert — 논리적 artifact 당 1건. 같은 (session_id, artifact_id) 가 있으면 UPDATE.
     *
     * share_token 은 link 인 동안만 산다. link 를 그대로 다시 게시하면 토큰을 유지하고(이미 나눠 준 주소가 계속 열린다),
     * 다른 공개 범위로 바꾸면 지운다 — 다시 link 로 바꿔도 새 토큰이라 예전에 나눠 준 `?k=` 는 되살아나지 않는다.
     * 판정은 저장된 행을 보고 SQL 안에서 한다(읽고 쓰는 사이에 다른 요청이 끼어도 옛 토큰이 남지 않게).
     */
    async upsert(input: UpsertPublicationInput): Promise<ArtifactPublicationRow> {
        const shareToken = input.visibility === 'link' ? generateShareToken() : null;

        const r = await this.query<ArtifactPublicationRow>(
            `INSERT INTO artifact_publications
                (session_id, artifact_id, owner_user_id, visibility, share_token, shared_version, icon, title)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
             ON CONFLICT (session_id, artifact_id) DO UPDATE SET
                visibility    = EXCLUDED.visibility,
                share_token   = CASE WHEN EXCLUDED.visibility = 'link' AND artifact_publications.visibility = 'link'
                                     THEN COALESCE(artifact_publications.share_token, EXCLUDED.share_token)
                                     ELSE EXCLUDED.share_token END,
                shared_version = EXCLUDED.shared_version,
                icon          = COALESCE(EXCLUDED.icon, artifact_publications.icon),
                title         = COALESCE(EXCLUDED.title, artifact_publications.title),
                updated_at    = CURRENT_TIMESTAMP
             RETURNING *`,
            [
                input.sessionId,
                input.artifactId,
                input.ownerUserId,
                input.visibility,
                shareToken,
                input.sharedVersion ?? null,
                input.icon ?? null,
                input.title ?? null,
            ]
        );
        return r.rows[0];
    }

    async getByPublicationId(pubId: string): Promise<ArtifactPublicationRow | null> {
        if (!isUuid(pubId)) return null; // 비-UUID → DB 에러(500) 대신 not-found
        const r = await this.query<ArtifactPublicationRow>(
            'SELECT * FROM artifact_publications WHERE publication_id = $1',
            [pubId]
        );
        return r.rows[0] ?? null;
    }

    async getByArtifact(sessionId: string, artifactId: string): Promise<ArtifactPublicationRow | null> {
        const r = await this.query<ArtifactPublicationRow>(
            'SELECT * FROM artifact_publications WHERE session_id = $1 AND artifact_id = $2',
            [sessionId, artifactId]
        );
        return r.rows[0] ?? null;
    }

    /** gallery — 소유자의 모든 publication (최근 수정순). */
    async listByOwner(ownerUserId: string): Promise<ArtifactPublicationRow[]> {
        const r = await this.query<ArtifactPublicationRow>(
            'SELECT * FROM artifact_publications WHERE owner_user_id = $1 ORDER BY updated_at DESC',
            [ownerUserId]
        );
        return r.rows;
    }

    async deleteByArtifact(sessionId: string, artifactId: string): Promise<number> {
        const r = await this.query(
            'DELETE FROM artifact_publications WHERE session_id = $1 AND artifact_id = $2',
            [sessionId, artifactId]
        );
        return r.rowCount ?? 0;
    }
}
