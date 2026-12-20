/**
 * MCP 서버 소개 저장소 — 표 `mcp_server_introductions`(팩 마이그레이션 addon:mcp-runtime:002)와 채팅 서버 목록 조회.
 *
 * 쓰기는 서버당 1행 upsert(마지막 연결 기준). 값이 같으면 고치지 않는다. DB 에 없는 서버(설정 파일에서만 온 서버 등)는
 * `WHERE EXISTS` 로 조용히 건너뛴다.
 *
 * 목록 조회는 사용자가 쓸 수 있고 켜져 있는 서버만 — 채팅 시작이 띄우는 것과 같은 조건(본인 소유·enabled·auto_spawn·
 * 승인됨(status active)). 확장을 지우면 그 서버 행도 같은 트랜잭션에서 지워진다(install/remove). 가장 최근에 설치한 것부터
 * 상한만큼 고르고, 줄 순서는 호출부가 설치 순으로 되돌린다. 표가 아직 없으면(팩 마이그레이션 전) 소개 없이 조회한다.
 * 확장 설명은 Base 표라 SQL 로 읽지 않고 Base 데이터 포트로 받는다.
 * 같은 조건의 이름 조회(상한 없음)는 서버별 산출물 안내를 실을지 판정하는 데 쓴다(`server-guides`).
 *
 * @module addons/mcp-runtime/data/mcp-server-introduction-repository
 */
import type { Pool } from 'pg';
import { baseDataPort } from '../../../runtime-ports/base-data-port';
import type { IntroductionSink, ServerIntroduction } from '../server-introduction';

/** 채팅 서버 목록의 한 서버 — 소개 후보를 모두 싣고, 고르는 것은 호출부(`connected-servers`)다 */
export interface ConnectedServerRow {
    id: string;
    name: string;
    catalogDescription: string | null;
    extensionDescription: string | null;
    title: string | null;
    serverDescription: string | null;
    instructionsLine: string | null;
    toolNames: string[];
}

export interface ConnectedServerSource {
    /** 최근 설치 순으로 limit 개와 전체 개수 */
    listConnectedServers(userId: string, limit: number): Promise<{ rows: ConnectedServerRow[]; total: number }>;
}

/** 연결된 서버 이름만 — 목록과 같은 조건, 상한 없음(서버별 안내를 실을지 판정할 때) */
export interface ConnectedServerNameSource {
    listConnectedServerNames(userId: string): Promise<string[]>;
}

/** 확장 id → 설명(Base 데이터 포트) */
export type ExtensionDescriptions = (ids: readonly string[]) => Promise<Map<string, string>>;

interface Row {
    id: string;
    name: string;
    extension_id: string | null;
    catalog_description: string | null;
    title: string | null;
    server_description: string | null;
    instructions_line: string | null;
    tool_names: unknown;
    total: string | number;
}

const UNDEFINED_TABLE = '42P01';

/** 채팅이 쓸 수 있는 서버 — 본인 소유·enabled·auto_spawn·승인됨. 목록과 이름 조회가 같은 조건을 쓴다(`$1` = 사용자) */
const CONNECTED_SERVER_FILTER = "s.user_id = $1 AND s.enabled = TRUE AND s.auto_spawn = TRUE AND s.status = 'active'";

function listSql(withIntroductions: boolean): string {
    const intro = withIntroductions
        ? 'i.title, i.description AS server_description, i.instructions_line, i.tool_names'
        : 'NULL::text AS title, NULL::text AS server_description, NULL::text AS instructions_line, NULL::jsonb AS tool_names';
    return `SELECT s.id, s.name, s.extension_id, c.description AS catalog_description,
                   ${intro}, COUNT(*) OVER () AS total
              FROM mcp_servers s
              LEFT JOIN mcp_server_catalog c ON c.id = s.catalog_template_id
              ${withIntroductions ? 'LEFT JOIN mcp_server_introductions i ON i.server_id = s.id' : ''}
             WHERE ${CONNECTED_SERVER_FILTER}
             ORDER BY s.created_at DESC, s.id DESC
             LIMIT $2`;
}

const toolNamesOf = (raw: unknown): string[] => (Array.isArray(raw) ? raw.filter((n): n is string => typeof n === 'string') : []);

export class McpServerIntroductionRepository implements IntroductionSink, ConnectedServerSource, ConnectedServerNameSource {
    constructor(
        private readonly pool: Pool,
        private readonly extensionDescriptions: ExtensionDescriptions = (ids) => baseDataPort.userExtensions.descriptionsByIds(ids),
    ) {}

    async upsertIntroduction(i: ServerIntroduction): Promise<void> {
        await this.pool.query(
            `INSERT INTO mcp_server_introductions (server_id, title, description, instructions_line, tool_names)
             SELECT $1, $2, $3, $4, $5::jsonb
             WHERE EXISTS (SELECT 1 FROM mcp_servers WHERE id = $1)
             ON CONFLICT (server_id) DO UPDATE SET
                title = EXCLUDED.title,
                description = EXCLUDED.description,
                instructions_line = EXCLUDED.instructions_line,
                tool_names = EXCLUDED.tool_names,
                observed_at = NOW()
             WHERE (mcp_server_introductions.title, mcp_server_introductions.description,
                    mcp_server_introductions.instructions_line, mcp_server_introductions.tool_names)
                   IS DISTINCT FROM (EXCLUDED.title, EXCLUDED.description, EXCLUDED.instructions_line, EXCLUDED.tool_names)`,
            [i.serverId, i.title, i.description, i.instructionsLine, JSON.stringify(i.toolNames)],
        );
    }

    async listConnectedServers(userId: string, limit: number): Promise<{ rows: ConnectedServerRow[]; total: number }> {
        let rows: Row[];
        try {
            rows = (await this.pool.query<Row>(listSql(true), [userId, limit])).rows;
        } catch (err) {
            if ((err as { code?: string }).code !== UNDEFINED_TABLE) throw err;
            rows = (await this.pool.query<Row>(listSql(false), [userId, limit])).rows;
        }
        // 이 사용자의 서버가 가리키는 확장만 묻는다(본인 서버로 인가된 id)
        const extensionIds = rows.map((r) => r.extension_id).filter((id): id is string => id !== null);
        const descriptions = extensionIds.length > 0 ? await this.extensionDescriptions(extensionIds) : new Map<string, string>();
        return {
            rows: rows.map((r) => ({
                id: r.id,
                name: r.name,
                catalogDescription: r.catalog_description,
                extensionDescription: r.extension_id ? descriptions.get(r.extension_id) ?? null : null,
                title: r.title,
                serverDescription: r.server_description,
                instructionsLine: r.instructions_line,
                toolNames: toolNamesOf(r.tool_names),
            })),
            total: rows.length > 0 ? Number(rows[0].total) : 0,
        };
    }

    async listConnectedServerNames(userId: string): Promise<string[]> {
        const { rows } = await this.pool.query<{ name: string }>(
            `SELECT s.name FROM mcp_servers s WHERE ${CONNECTED_SERVER_FILTER} ORDER BY s.created_at, s.id`,
            [userId],
        );
        return rows.map((r) => r.name);
    }
}
