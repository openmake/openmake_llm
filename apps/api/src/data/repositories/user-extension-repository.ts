/**
 * user_extensions 저장소 — 확장 설치 행의 조회·저장·공개범위.
 *
 * 구성요소는 `extension_id` 로 묶인다. 설치·업데이트·제거의 쓰기 순서는 설치 엔진(`install/`)이 트랜잭션으로 정한다.
 *
 * @module data/repositories/user-extension-repository
 */
import { v4 as uuidv4 } from 'uuid';
import { BaseRepository, type QueryParam } from './base-repository';
import { getComponentStore } from '../../addon-host/addon-data';
import type { ExtensionPermissionState } from '../../config/addon-permissions';
import { jsonbParam, type SavePermissionStateInput } from './user-extension-permission-repository';

export interface UserExtensionRow {
    id: string;
    user_id: string;
    name: string;
    version: string;
    description: string | null;
    source_url: string;
    source_ref: string;
    source_path: string;
    source_hash: string;
    tracking_ref: string | null;
    manifest: Record<string, unknown>;
    status: 'active' | 'removed';
    visibility: ExtensionVisibility;
    /** visibility='organization' 일 때 대상 조직 (166) */
    org_id: string | null;
    /** 권한 상태 (190) — config/addon-permissions EXTENSION_PERMISSION_STATES */
    permission_state: ExtensionPermissionState;
    /** 승인한 권한 (190). legacy_unreviewed 는 NULL */
    permissions_granted: string[] | null;
    /** 마지막 설치·업데이트 번들이 요청한 권한 (190). 매니페스트 미동봉이면 NULL */
    permissions_requested: string[] | null;
    /** 마지막 승인·철회 시각 (190) */
    permissions_reviewed_at: Date | null;
    /** 마지막으로 승인·철회한 사용자 id (190, 백필 행은 'migration:190') */
    permissions_reviewed_by: string | null;
    created_at: Date;
    updated_at: Date;
}

/** private(소유자 전용) | shared(워크스페이스 갤러리 전원) | organization(org_id 조직 멤버의 갤러리) — 095·166 */
export type ExtensionVisibility = 'private' | 'shared' | 'organization';

interface InsertExtensionInput {
    userId: string;
    name: string;
    version: string;
    description?: string | null;
    sourceUrl: string;
    sourceRef: string;
    sourcePath: string;
    sourceHash: string;
    trackingRef?: string | null;
    manifest: Record<string, unknown>;
    /** 권한 상태(190) — 주면 행과 같은 문장으로 저장한다. 없으면 DB 기본값(legacy_unreviewed) */
    permission?: SavePermissionStateInput;
}

/**
 * 권한 상태(190) 파라미터 — 확장 행 쓰기와 **같은 문장**에 싣는다. 따로 UPDATE 하면 그 문장만 실패했을 때
 * 행은 바뀌고 상태는 이전(신규면 legacy_unreviewed)으로 남아, 다음 업데이트가 재승인 없이 권한을 넓힐 수 있다.
 */
function permissionParams(p: SavePermissionStateInput): QueryParam[] {
    return [p.state, jsonbParam(p.granted), jsonbParam(p.requested), p.reviewedBy];
}

export class UserExtensionRepository extends BaseRepository {
    /** 스킬·MCP 서버 구성요소는 각 add-on 소유 테이블 — 데이터 모듈의 저장 연산(같은 풀, SQL 동일)으로 다룬다(2026-10-18) */
    private skills() { return getComponentStore('skills', this.pool); }
    private mcpServers() { return getComponentStore('mcpServers', this.pool); }

    async insert(input: InsertExtensionInput): Promise<UserExtensionRow> {
        const id = `user-ext-${uuidv4()}`;
        const p = input.permission;
        const r = await this.query<UserExtensionRow>(
            `INSERT INTO user_extensions
               (id, user_id, name, version, description, source_url, source_ref, source_path, source_hash, tracking_ref, manifest, status${p ? `,
                permission_state, permissions_granted, permissions_requested, permissions_reviewed_by, permissions_reviewed_at` : ''})
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11::jsonb, 'active'${p ? `,
                $12, $13::jsonb, $14::jsonb, $15::text, CASE WHEN $15::text IS NULL THEN NULL ELSE NOW() END` : ''})
             RETURNING *`,
            [
                id,
                input.userId,
                input.name,
                input.version,
                input.description ?? null,
                input.sourceUrl,
                input.sourceRef,
                input.sourcePath,
                input.sourceHash,
                input.trackingRef ?? null,
                JSON.stringify(input.manifest),
                ...(p ? permissionParams(p) : []),
            ]
        );
        return r.rows[0];
    }

    /** 재설치(업데이트) — 기존 id 유지, 버전/ref/manifest 갱신. */
    async updateAfterReinstall(id: string, input: {
        version: string;
        description?: string | null;
        sourceRef: string;
        sourcePath: string;
        sourceHash: string;
        trackingRef?: string | null;
        manifest: Record<string, unknown>;
        /** 권한 상태(190) — 주면 같은 문장으로 저장한다(reviewedBy 가 null 이면 승인 기록 by·at 유지). 없으면 그대로 */
        permission?: SavePermissionStateInput;
        /**
         * 판정에 쓴(읽어 둔) 상태·승인 — permission 과 함께 주면 저장 값이 이와 같을 때만 쓴다. 업데이트 도중
         * 소유자·관리자가 철회했으면 0행(null) — 읽어 둔 승인으로 덮어써 철회를 되살리지 않는다.
         */
        expected?: { state: ExtensionPermissionState | null; granted: readonly string[] | null };
    }): Promise<UserExtensionRow | null> {
        const p = input.permission;
        const e = p ? input.expected : undefined;
        const r = await this.query<UserExtensionRow>(
            `UPDATE user_extensions
                SET version=$1, description=$2, source_ref=$3, source_path=$4,
                    source_hash=$5, tracking_ref=$6, manifest=$7::jsonb, updated_at=NOW()${p ? `,
                    permission_state=$9, permissions_granted=$10::jsonb, permissions_requested=$11::jsonb,
                    permissions_reviewed_by=COALESCE($12::text, permissions_reviewed_by),
                    permissions_reviewed_at=CASE WHEN $12::text IS NULL THEN permissions_reviewed_at ELSE NOW() END` : ''}
              WHERE id=$8 AND status='active'${e ? `
                AND permission_state IS NOT DISTINCT FROM $13
                AND permissions_granted IS NOT DISTINCT FROM $14::jsonb` : ''}
              RETURNING *`,
            [
                input.version,
                input.description ?? null,
                input.sourceRef,
                input.sourcePath,
                input.sourceHash,
                input.trackingRef ?? null,
                JSON.stringify(input.manifest),
                id,
                ...(p ? permissionParams(p) : []),
                ...(e ? [e.state, jsonbParam(e.granted)] : []),
            ]
        );
        return r.rows[0] ?? null;
    }

    async getByIdForUser(id: string, userId: string, isAdmin: boolean): Promise<UserExtensionRow | null> {
        const r = await this.query<UserExtensionRow>(
            isAdmin
                ? `SELECT * FROM user_extensions WHERE id=$1 LIMIT 1`
                : `SELECT * FROM user_extensions WHERE id=$1 AND user_id=$2 LIMIT 1`,
            isAdmin ? [id] : [id, userId]
        );
        return r.rows[0] ?? null;
    }

    async listActiveForUser(userId: string, limit: number = 50): Promise<UserExtensionRow[]> {
        const r = await this.query<UserExtensionRow>(
            `SELECT * FROM user_extensions
              WHERE user_id=$1 AND status='active'
              ORDER BY created_at DESC
              LIMIT $2`,
            [userId, limit]
        );
        return r.rows;
    }

    /** 같은 이름의 active 설치 존재 여부 (partial unique 위반 사전 감지). */
    async findActiveByName(userId: string, name: string): Promise<UserExtensionRow | null> {
        const r = await this.query<UserExtensionRow>(
            `SELECT * FROM user_extensions
              WHERE user_id=$1 AND name=$2 AND status='active'
              LIMIT 1`,
            [userId, name]
        );
        return r.rows[0] ?? null;
    }

    /**
     * visibility 변경 — 소유자 한정 (Phase 3 공유). `orgId` 는 organization 일 때만 남고 그 밖엔 NULL 로 지운다
     * (호출부가 요청자의 **활성 조직**을 넘긴다 — 임의 org_id 를 받지 않는다).
     */
    async setVisibility(id: string, userId: string, visibility: ExtensionVisibility, orgId: string | null = null): Promise<UserExtensionRow | null> {
        const r = await this.query<UserExtensionRow>(
            `UPDATE user_extensions SET visibility=$1, org_id=$4, updated_at=NOW()
              WHERE id=$2 AND user_id=$3 AND status='active'
              RETURNING *`,
            [visibility, id, userId, visibility === 'organization' ? orgId : null]
        );
        return r.rows[0] ?? null;
    }

    /** 워크스페이스 갤러리 — shared 전체 + 요청자가 멤버인 조직(`orgIds`)에 공개된 것 (소유자 무관, active 만). */
    async listShared(limit: number = 100, orgIds: readonly string[] = []): Promise<UserExtensionRow[]> {
        const r = await this.query<UserExtensionRow>(
            `SELECT * FROM user_extensions
              WHERE status='active'
                AND (visibility='shared' OR (visibility='organization' AND org_id = ANY($2::text[])))
              ORDER BY updated_at DESC
              LIMIT $1`,
            [limit, [...orgIds]]
        );
        return r.rows;
    }

    /** 갤러리 설치 대상 조회 — shared·본인 소유·요청자가 멤버인 조직에 공개된 active row. 목록(listShared)과 같은 조건이어야 한다. */
    async getInstallableById(id: string, userId: string, orgIds: readonly string[] = []): Promise<UserExtensionRow | null> {
        const r = await this.query<UserExtensionRow>(
            `SELECT * FROM user_extensions
              WHERE id=$1 AND status='active'
                AND (visibility='shared' OR user_id=$2 OR (visibility='organization' AND org_id = ANY($3::text[])))
              LIMIT 1`,
            [id, userId, [...orgIds]]
        );
        return r.rows[0] ?? null;
    }

    /** 링크된 구성요소의 현재 상태 (상세 조회용). */
    async listComponents(extensionId: string): Promise<{
        skills: Array<{ id: string; name: string; status: string }>;
        mcpServers: Array<{ id: string; name: string; status: string; enabled: boolean }>;
        agents: Array<{ id: string; name: string; status: string }>;
    }> {
        const skills = await this.skills().listLinked(extensionId);
        const servers = await this.mcpServers().listLinked(extensionId);
        const agents = await this.query<{ id: string; name: string; status: string }>(
            `SELECT id, name,
                    CASE WHEN NOT is_active THEN 'archived' WHEN approval_status = 'pending' THEN 'draft' ELSE 'active' END AS status
               FROM user_agents WHERE extension_id=$1 ORDER BY name`,
            [extensionId]
        );
        return {
            skills: skills.map(({ id, name, status }) => ({ id, name, status })),
            mcpServers: servers.map(({ id, name, status, enabled }) => ({ id, name, status, enabled: enabled === true })),
            agents: agents.rows,
        };
    }
}
