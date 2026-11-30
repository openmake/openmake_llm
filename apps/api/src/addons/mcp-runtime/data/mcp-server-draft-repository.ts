/**
 * 승인 대기 MCP 서버 저장소 — 사용자 확인 없이 들어온 설치(조직 배포)의 조회·승인·거절.
 *
 * 승인은 draft → active, 거절은 draft → archived 이고 본인 행 또는 관리자만 바꾼다. 행은 설치 엔진이
 * 구성요소 저장(`mcp-server-component-store`)으로 만든다.
 *
 * @module addons/mcp-runtime/data/mcp-server-draft-repository
 */
import { BaseRepository } from '../../../runtime-ports/db-access';
import { encryptToken } from '../../../utils/token-crypto';
import { isEnvPlaceholder, type EnvInputHint } from '../../../tool-contract/env-placeholder';
import { assertNoControlEnv } from './mcp-catalog-input';

/**
 * manifest_meta.envHints 에서 시크릿으로 선언된 env 키를 추린다.
 *
 * 힌트가 없거나 형태가 어긋난 매니페스트는 빈 집합 — 그 경우 값은 평문 저장되고,
 * 이는 이 저장소의 기존 동작이다(암호화는 선언된 키에만 적용하는 점증적 강화).
 */
function extractSensitiveEnvKeys(manifestMeta: Record<string, unknown> | null): Set<string> {
    const hints = (manifestMeta as { envHints?: EnvInputHint[] } | null)?.envHints;
    if (!Array.isArray(hints)) return new Set();
    return new Set(hints.filter(h => h?.sensitive === true && typeof h.key === 'string').map(h => h.key));
}

/** 선언된 필수 접속 값 중 아직 비어 있거나 자리표시자인 키 */
export function missingRequiredEnv(manifestMeta: Record<string, unknown> | null, env: Record<string, string>): string[] {
    const required = (manifestMeta as { requiredEnv?: string[] } | null)?.requiredEnv ?? [];
    return required.filter((key) => isEnvPlaceholder(env[key]));
}

interface ApproveInput {
    id: string;
    userId: string;
    isAdmin: boolean;
    envOverrides?: Record<string, string>;
    enableImmediately?: boolean;
}

interface McpServerRow {
    id: string;
    name: string;
    transport_type: 'stdio' | 'sse' | 'streamable-http';
    command: string | null;
    args: string[] | null;
    env: Record<string, string> | null;
    url: string | null;
    enabled: boolean;
    visibility: 'global' | 'user_private' | 'user_shared';
    user_id: string | null;
    status: 'draft' | 'active' | 'archived';
    manifest_meta: Record<string, unknown> | null;
    catalog_template_id: string | null;
    extension_id: string | null;
    auto_spawn: boolean;
    created_at: Date;
    updated_at: Date;
}

export class McpServerDraftRepository extends BaseRepository {
    async getById(id: string): Promise<McpServerRow | null> {
        const r = await this.query<McpServerRow>(
            `SELECT * FROM mcp_servers WHERE id=$1 LIMIT 1`,
            [id]
        );
        return r.rows[0] ?? null;
    }

    async listDrafts(userId: string, limit: number = 50): Promise<McpServerRow[]> {
        const r = await this.query<McpServerRow>(
            `SELECT * FROM mcp_servers
              WHERE user_id=$1 AND status='draft'
              ORDER BY created_at DESC
              LIMIT $2`,
            [userId, limit]
        );
        return r.rows;
    }

    /**
     * draft → active 전이.
     * 본인 row 또는 admin 만 가능. envOverrides 가 있으면 기존 env 와 merge.
     *
     * `auto_spawn=TRUE` 도 함께 켠다 — draft 는 spawn 되면 안 되므로 FALSE 로 들어오지만,
     * 승인 뒤에도 FALSE 로 남으면 lifecycle-supervisor 의 로그인/채팅 시작 후보에서
     * 영구 제외되어 재시작 때마다 손으로 [연결]을 눌러야 했다(2026-08-26 발견 — 확장 유래
     * 서버 5개가 실패도 아닌 채 "연결 끊김"). 사용 여부는 `enabled` 가 따로 가른다.
     */
    async approve(input: ApproveInput): Promise<McpServerRow | null> {
        const existing = await this.getById(input.id);
        if (!existing) return null;
        if (existing.status !== 'draft') return null;
        if (existing.user_id !== input.userId && !input.isAdmin) return null;

        // 승인 화면에서 받은 값 중 **시크릿으로 선언된 키만** 암호화해 저장한다.
        // 판정 근거는 매니페스트의 `userConfig.<key>.sensitive`(envHints 로 영속됨) —
        // 카탈로그 경로(mcp-catalog-repository.updateEnv)가 env_schema 의 secret 을
        // 쓰는 것과 같은 규칙이다. 읽기는 server-registry.decryptEnvValues 가 `v1:`
        // 접두사를 보고 복호화하므로 평문 값과 섞여 있어도 안전하다.
        // 실제로 저장될 env(draft.env + override)에 제어 키가 있으면 활성화 전에 거부한다(McpCatalogInputError → 라우트 400).
        assertNoControlEnv({ ...(existing.env || {}), ...(input.envOverrides || {}) });
        const sensitiveKeys = extractSensitiveEnvKeys(existing.manifest_meta);
        const encryptedOverrides = input.envOverrides
            ? Object.fromEntries(Object.entries(input.envOverrides).map(
                ([k, v]) => [k, sensitiveKeys.has(k) ? encryptToken(v) : v],
            ))
            : undefined;
        const mergedEnv = encryptedOverrides
            ? { ...(existing.env || {}), ...encryptedOverrides }
            : existing.env;
        const shouldEnable = input.enableImmediately !== false;

        const r = await this.query<McpServerRow>(
            `UPDATE mcp_servers
                SET status='active',
                    enabled=$1,
                    auto_spawn=TRUE,
                    env=$2::jsonb,
                    updated_at=NOW()
              WHERE id=$3
              RETURNING *`,
            [shouldEnable, JSON.stringify(mergedEnv), input.id]
        );
        return r.rows[0] ?? null;
    }

    /**
     * draft → archived 전이 (소프트 거부).
     */
    async reject(id: string, userId: string, isAdmin: boolean): Promise<McpServerRow | null> {
        const existing = await this.getById(id);
        if (!existing) return null;
        if (existing.status !== 'draft') return null;
        if (existing.user_id !== userId && !isAdmin) return null;

        const r = await this.query<McpServerRow>(
            `UPDATE mcp_servers
                SET status='archived', updated_at=NOW()
              WHERE id=$1
              RETURNING *`,
            [id]
        );
        return r.rows[0] ?? null;
    }
}
