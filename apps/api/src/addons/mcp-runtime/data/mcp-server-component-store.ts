/**
 * MCP 서버 구성요소 저장 — Base 확장 플랫폼(확장 설치·수명주기·권한·마켓 게시·팩 카탈로그 설치)이 쓰는 MCP 테이블 연산
 * (계약 `runtime-ports/component-stores.ts` `McpServerComponentStore`, 2026-10-18).
 *
 * 호출자가 넘긴 DB 연결(풀·트랜잭션 클라이언트)로 나간다. 트랜잭션 밖에서 부르는 조회·제거는 재시도 래퍼를 쓴다.
 * 데이터 모듈(`data-module.ts`)에 실려 꺼진 add-on 도 호스트가 불러온다 — 런타임에 기대지 말 것.
 *
 * @module addons/mcp-runtime/data/mcp-server-component-store
 */
import { randomUUID } from 'crypto';
import { isDeepStrictEqual } from 'util';
import {
    isEnvPlaceholder, type ExportMcpServer, type InstalledMcpBundle, type InstalledMcpServerInput, type McpServerComponentStore, type StoreDb,
} from '../../../runtime-ports/component-stores';
import { withRetry } from '../../../runtime-ports/db-access';
import { bundleDigest, isSafeBundlePath, sha256Hex } from '../../../runtime-ports/mcp-bundle';
import { encryptToken } from '../../../utils/token-crypto';
import { assertNoControlEnv } from './mcp-catalog-input';
import { renderServerTemplate } from './mcp-server-template';

const EXPORT_COLUMNS = `id, name, transport_type, command, args, url,
                    COALESCE((SELECT array_agg(k ORDER BY k) FROM jsonb_object_keys(COALESCE(env, '{}'::jsonb)) k), '{}') AS env_keys`;

/** Postgres undefined_table */
const UNDEFINED_TABLE = '42P01';

/** mcp_servers 이름 길이 상한 — 도구 이름(`<서버>::<도구>`)의 앞부분이라 짧게 둔다 */
const SERVER_NAME_MAX = 100;

/** 보관된(승인 거절) 행이 잡고 있던 이름을 비운다 — UNIQUE(user_id, name) 은 보관된 행에도 걸린다 */
const FREED_NAME_SQL = `left(name, ${SERVER_NAME_MAX - 16}) || '-archived-' || substr(md5(random()::text), 1, 6)`;

/** 떠 있는 연결이 쓰고 있는 설정 — 동봉 파일 지문까지(파일만 바뀌어도 다시 띄운다) */
type LaunchSettings = Record<'transport_type' | 'command' | 'args' | 'env' | 'url' | 'sandbox_network' | 'bundle_digest', unknown> & { env: Record<string, string> | null };

/** 저장할 env — 비밀로 선언된 키는 암호화한다. 자리표시자는 그대로 둬야 "값이 비었다" 를 알 수 있다 */
function storedEnv(input: Pick<InstalledMcpServerInput, 'env' | 'sensitiveKeys'>): Record<string, string> {
    assertNoControlEnv(input.env);
    const sensitive = new Set(input.sensitiveKeys);
    return Object.fromEntries(Object.entries(input.env ?? {}).map(
        ([k, v]) => [k, sensitive.has(k) && !isEnvPlaceholder(v) ? encryptToken(v) : v],
    ));
}

/** 서버 행 manifest_meta — 동봉 파일 요약은 실제로 저장하는 묶음에서 만든다(없으면 지운다) */
function installedMeta(input: Pick<InstalledMcpServerInput, 'manifestMeta' | 'serverKey' | 'bundle'>): string {
    const { bundle: declared, ...meta } = input.manifestMeta;
    const b = input.bundle;
    const summary = b ? { ...(declared && typeof declared === 'object' ? declared : {}), digest: b.digest, script: b.script, fileCount: b.fileCount, totalBytes: b.totalBytes } : null;
    return JSON.stringify({ ...meta, serverKey: input.serverKey, ...(summary ? { bundle: summary } : {}) });
}

/**
 * 서버의 동봉 파일을 묶음 그대로 바꾼다 — 경로·해시·지문을 다시 확인하고, 하나라도 어긋나면 던진다(트랜잭션이 되돌린다).
 * 묶음이 없으면 있던 파일을 지운다.
 */
async function writeBundleFiles(db: StoreDb, serverId: string, bundle: InstalledMcpBundle | null | undefined): Promise<void> {
    await db.query(`DELETE FROM mcp_server_files WHERE server_id = $1`, [serverId]);
    if (!bundle) return;
    const bad = bundle.files.find((f) => !isSafeBundlePath(f.path) || sha256Hex(f.content) !== f.sha256 || f.content.length !== f.size);
    if (bad || bundleDigest(bundle.files) !== bundle.digest || !bundle.files.some((f) => f.path === bundle.script)) {
        throw new Error(`MCP_BUNDLE_INVALID: ${bad?.path ?? bundle.digest}`);
    }
    if (bundle.files.length === 0) return;
    await db.query(
        `INSERT INTO mcp_server_files (server_id, rel_path, sha256, size, content)
         SELECT $1, p, s, z, c FROM unnest($2::text[], $3::text[], $4::int[], $5::bytea[]) AS t(p, s, z, c)`,
        [serverId, bundle.files.map((f) => f.path), bundle.files.map((f) => f.sha256), bundle.files.map((f) => f.size), bundle.files.map((f) => f.content)],
    );
}

export function mcpServerComponentStore(db: StoreDb): McpServerComponentStore {
    /** 종전 BaseRepository.query 와 같은 재시도 래퍼 */
    const retried = <T extends Record<string, unknown> = Record<string, unknown>>(sql: string, params: unknown[]) =>
        withRetry(() => db.query<T>(sql, params), { operation: sql.substring(0, 50) });

    return {
        async lockInstallableCatalogTemplate(id) {
            const result = await db.query(
                'SELECT id FROM mcp_server_catalog WHERE id = $1 AND is_enabled AND retired_at IS NULL FOR SHARE', [id],
            );
            return result.rows.length > 0;
        },

        async claimName(userId, candidates) {
            const bases = candidates.map((c) => c.slice(0, SERVER_NAME_MAX));
            const last = bases[bases.length - 1];
            for (let n = 0; ; n += 1) {
                const name = n < bases.length ? bases[n] : `${last.slice(0, SERVER_NAME_MAX - 5)}-${n - bases.length + 2}`;
                const row = (await db.query<{ id: string; status: string }>(
                    `SELECT id, status FROM mcp_servers WHERE user_id = $1 AND name = $2 FOR UPDATE`, [userId, name],
                )).rows[0];
                if (!row) return name;
                if (row.status !== 'archived') continue;
                await db.query(`UPDATE mcp_servers SET name = ${FREED_NAME_SQL}, updated_at = NOW() WHERE id = $1`, [row.id]);
                return name;
            }
        },

        async insertInstalled(input) {
            const id = `mcp-${randomUUID().slice(0, 8)}-${Date.now().toString(36)}`;
            await db.query(
                `INSERT INTO mcp_servers (
                    id, name, transport_type, command, args, env, url,
                    enabled, visibility, user_id, status, manifest_meta,
                    catalog_template_id, auto_spawn, sandbox_network, extension_id, created_at, updated_at
                 ) VALUES (
                    $1, $2, $3, $4, $5::jsonb, $6::jsonb, $7,
                    $8, 'user_private', $9, $10, $11::jsonb,
                    $14, $8, $12, $13, NOW(), NOW()
                 )`,
                [
                    id, input.name, input.transportType, input.command, JSON.stringify(input.args), JSON.stringify(storedEnv(input)), input.url,
                    input.activate, input.userId, input.activate ? 'active' : 'draft', installedMeta(input),
                    input.sandboxNetwork, input.extensionId, input.catalogTemplateId,
                ],
            );
            if (input.bundle) await writeBundleFiles(db, id, input.bundle);
            return { id };
        },

        async replaceInstalled(id, input) {
            const prev = (await db.query<LaunchSettings>(
                `SELECT transport_type, command, args, env, url, sandbox_network, manifest_meta->'bundle'->>'digest' AS bundle_digest
                   FROM mcp_servers WHERE id = $1 AND user_id = $2 FOR UPDATE`, [id, input.userId],
            )).rows[0];
            if (!prev) throw new Error(`MCP_SERVER_NOT_FOUND: ${id}`);
            const keep = Object.fromEntries(input.keepEnvKeys.flatMap((k) => (prev.env?.[k] === undefined ? [] : [[k, prev.env[k]]])));
            const next: LaunchSettings = {
                transport_type: input.transportType, command: input.command, args: input.args, env: { ...storedEnv(input), ...keep }, url: input.url,
                sandbox_network: input.sandboxNetwork, bundle_digest: input.bundle?.digest ?? null,
            };
            await writeBundleFiles(db, id, input.bundle);
            await db.query(
                `UPDATE mcp_servers
                    SET transport_type = $2, command = $3, args = $4::jsonb, env = $5::jsonb, url = $6, manifest_meta = $7::jsonb,
                        sandbox_network = $8, extension_id = $9, catalog_template_id = $11,
                        -- 이미 쓰던 서버는 사용자가 정한 대로 둔다. 권한 때문에 꺼졌던 것은 이 확인으로 다시 켠다
                        enabled = CASE WHEN status = 'active' AND NOT COALESCE(manifest_meta, '{}'::jsonb) ? 'disabledByPermission' THEN enabled ELSE TRUE END,
                        auto_spawn = CASE WHEN status = 'active' THEN auto_spawn ELSE TRUE END,
                        status = 'active',
                        sandbox_bridge_allowed = sandbox_bridge_allowed AND $10,
                        updated_at = NOW()
                  WHERE id = $1`,
                [
                    id, next.transport_type, next.command, JSON.stringify(next.args), JSON.stringify(next.env), next.url,
                    installedMeta(input), next.sandbox_network, input.extensionId, input.sameTarget, input.catalogTemplateId,
                ],
            );
            // 다른 서버가 됐다 — 앞 서버에 한 로그인을 보내지 않는다
            if (!input.sameTarget) await db.query(`DELETE FROM mcp_oauth_credentials WHERE mcp_server_id = $1`, [id]);
            return { launchChanged: !isDeepStrictEqual({ ...prev, env: prev.env ?? {} }, next) };
        },

        async listInstalled(extensionId) {
            const r = await db.query<{
                id: string; name: string; status: string; enabled: boolean; server_key: string | null; transport_type: string;
                command: string | null; args: unknown; url: string | null; env: Record<string, string> | null; sandbox_network: string;
                off_by_permission: boolean; bundle_digest: string | null;
            }>(
                `SELECT id, name, status, enabled, manifest_meta->>'serverKey' AS server_key, transport_type, command, args, url, env, sandbox_network,
                        COALESCE(manifest_meta, '{}'::jsonb) ? 'disabledByPermission' AS off_by_permission,
                        manifest_meta->'bundle'->>'digest' AS bundle_digest
                   FROM mcp_servers WHERE extension_id = $1 ORDER BY name`,
                [extensionId],
            );
            return r.rows.map((x) => ({
                id: x.id, name: x.name, status: x.status, enabled: x.enabled === true, serverKey: x.server_key, transport: x.transport_type,
                command: x.command, args: Array.isArray(x.args) ? x.args.map(String) : [], url: x.url,
                env: x.env ?? {}, sandboxNetwork: x.sandbox_network, offByPermission: x.off_by_permission,
                ...(x.bundle_digest ? { bundleDigest: x.bundle_digest } : {}),
            }));
        },

        // 로그인 토큰·연결 기록은 외래 키가 함께 지운다
        async removeByIds(ids) {
            if (ids.length > 0) await db.query(`DELETE FROM mcp_servers WHERE id = ANY($1::text[])`, [[...ids]]);
        },

        renderCatalogTemplate: (id, args) => renderServerTemplate(db, id, args),

        async restrictNetworkForExtension(extensionId) {
            const sandboxed = await retried(
                `UPDATE mcp_servers
                SET sandbox_network = 'none',
                    manifest_meta = COALESCE(manifest_meta, '{}'::jsonb) || jsonb_build_object('networkRestrictedByPermission', true),
                    updated_at = NOW()
              WHERE extension_id = $1
                AND transport_type = 'stdio'
                AND sandbox_network IS DISTINCT FROM 'none'`,
                [extensionId],
            );
            const disabled = await retried(
                `UPDATE mcp_servers
                SET enabled = FALSE,
                    manifest_meta = COALESCE(manifest_meta, '{}'::jsonb) || jsonb_build_object('disabledByPermission', true),
                    updated_at = NOW()
              WHERE extension_id = $1
                AND transport_type <> 'stdio'
                AND enabled = TRUE`,
                [extensionId],
            );
            return { sandboxed: sandboxed.rowCount ?? 0, disabled: disabled.rowCount ?? 0 };
        },

        async restoreNetworkForExtension(extensionId) {
            const r = await retried(
                `UPDATE mcp_servers
                SET sandbox_network = 'full',
                    manifest_meta = manifest_meta - 'networkRestrictedByPermission',
                    updated_at = NOW()
              WHERE extension_id = $1
                AND transport_type = 'stdio'
                AND sandbox_network = 'none'
                AND manifest_meta->>'networkRestrictedByPermission' = 'true'`,
                [extensionId],
            );
            return r.rowCount ?? 0;
        },

        async listLinked(extensionId) {
            const r = await retried<{ id: string; name: string; status: string; enabled: boolean }>(
                `SELECT id, name, status, enabled FROM mcp_servers WHERE extension_id=$1 ORDER BY name`,
                [extensionId],
            );
            return r.rows;
        },

        async listLinkedDetails(extensionIds) {
            if (extensionIds.length === 0) return [];
            type DetailRow = {
                id: string; extension_id: string; name: string; status: string; enabled: boolean; transport_type: string;
                auth_method: string | null; protocol_era: string | null; protocol_version: string | null;
                sdk_generation: string | null; observed_at: Date | string | null;
            };
            const base = `SELECT s.id, s.extension_id, s.name, s.status, s.enabled, s.transport_type`;
            let rows: DetailRow[];
            try {
                rows = (await retried<DetailRow>(
                    `${base}, o.auth_method, o.protocol_era, o.protocol_version, o.sdk_generation, o.observed_at
                       FROM mcp_servers s
                       LEFT JOIN mcp_negotiation_observations o ON o.server_id = s.id
                      WHERE s.extension_id = ANY($1::text[]) ORDER BY s.name`,
                    [extensionIds],
                )).rows;
            } catch (e) {
                // 관측 표(팩 마이그레이션 addon:mcp-runtime:001)가 없는 DB — 협상 열 없이 돌려준다
                if ((e as { code?: string }).code !== UNDEFINED_TABLE) throw e;
                rows = (await retried<DetailRow>(
                    `${base}, NULL AS auth_method, NULL AS protocol_era, NULL AS protocol_version, NULL AS sdk_generation, NULL AS observed_at
                       FROM mcp_servers s WHERE s.extension_id = ANY($1::text[]) ORDER BY s.name`,
                    [extensionIds],
                )).rows;
            }
            return rows.map((r) => ({
                id: r.id,
                extensionId: r.extension_id,
                name: r.name,
                status: r.status,
                enabled: r.enabled === true,
                transport: r.transport_type,
                negotiation: r.observed_at && r.auth_method && r.sdk_generation
                    ? {
                        authMethod: r.auth_method,
                        protocolEra: r.protocol_era,
                        protocolVersion: r.protocol_version,
                        sdkGeneration: r.sdk_generation,
                        observedAt: r.observed_at instanceof Date ? r.observed_at.toISOString() : String(r.observed_at),
                    }
                    : null,
            }));
        },

        async listLinkedConnections(extensionIds) {
            if (extensionIds.length === 0) return [];
            const r = await retried<{ id: string; extension_id: string; name: string; transport_type: string; command: string | null; args: unknown[] | null; url: string | null }>(
                `SELECT id, extension_id, name, transport_type, command, args, url
                   FROM mcp_servers
                  WHERE extension_id = ANY($1::text[]) AND status <> 'archived'
                  ORDER BY extension_id, name`,
                [extensionIds],
            );
            return r.rows.map((x) => ({ id: x.id, extensionId: x.extension_id, name: x.name, transport: x.transport_type, command: x.command, args: x.args, url: x.url }));
        },

        async removeLinked(extensionId) {
            await retried(`DELETE FROM mcp_servers WHERE extension_id = $1`, [extensionId]);
        },

        async listActiveNamesForUser(userId) {
            const r = await db.query<{ name: string }>(
                `SELECT name FROM mcp_servers WHERE user_id = $1 AND status IS DISTINCT FROM 'archived'`, [userId]);
            return r.rows.map((x) => x.name);
        },

        async listExportCandidates(userId) {
            const r = await db.query<ExportMcpServer>(
                `SELECT ${EXPORT_COLUMNS}
                   FROM mcp_servers
                  WHERE user_id = $1 AND status = 'active' AND extension_id IS NULL ORDER BY name`, [userId]);
            return r.rows;
        },

        async getForExport(userId, ids) {
            if (ids.length === 0) return [];
            const r = await db.query<ExportMcpServer>(
                `SELECT ${EXPORT_COLUMNS}
               FROM mcp_servers
              WHERE user_id = $1 AND id = ANY($2::text[]) AND status = 'active' AND extension_id IS NULL`, [userId, [...ids]]);
            return r.rows;
        },

        async installCatalogTemplate(template) {
            await db.query(
                `INSERT INTO mcp_server_catalog
                   (id, display_name, description, transport_type, command_template, url_template,
                    args_schema, env_schema, tool_allowlist, is_enabled)
                 VALUES ($1, $2, $3, $4, $5, $6, $7::jsonb, $8::jsonb, $9::jsonb, $10)
                 ON CONFLICT (id) DO NOTHING`,
                [
                    template.id, template.displayName, template.description, template.transportType,
                    template.commandTemplate ?? null, template.urlTemplate ?? null,
                    JSON.stringify(template.argsSchema), JSON.stringify(template.envSchema),
                    template.toolAllowlist ? JSON.stringify(template.toolAllowlist) : null,
                    template.defaultEnabled,
                ],
            );
        },

        async upgradeSupersededCatalogTemplate(template) {
            for (const prior of template.supersedes ?? []) {
                const r = await db.query(
                    `UPDATE mcp_server_catalog
                        SET transport_type = $2, command_template = $3, url_template = $4
                      WHERE id = $1 AND retired_at IS NULL
                        AND transport_type = $5
                        AND command_template IS NOT DISTINCT FROM $6
                        AND url_template IS NOT DISTINCT FROM $7`,
                    [
                        template.id, template.transportType, template.commandTemplate ?? null, template.urlTemplate ?? null,
                        prior.transportType, prior.commandTemplate ?? null, prior.urlTemplate ?? null,
                    ],
                );
                if ((r.rowCount ?? 0) > 0) return true;
            }
            return false;
        },
    };
}
