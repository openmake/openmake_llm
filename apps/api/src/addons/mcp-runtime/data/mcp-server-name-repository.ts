/**
 * 서버 이름으로 본 MCP 서버의 처지 — 설정에 이름으로 적힌 서버(`TASK_SANDBOX_EXTRA_TOOLS` 의 `서버::도구`)가 왜 안 보이는지 가른다.
 * 남의 서버는 있는지만 답한다(누구의 것인지·주소는 싣지 않는다).
 *
 * @module addons/mcp-runtime/data/mcp-server-name-repository
 */
import type { Pool } from 'pg';
import type { McpServerNameState } from '../../../runtime-ports/tool-runtime';

export class McpServerNameRepository {
    constructor(private readonly pool: Pool) {}

    /** 이름마다 하나 — 이 사용자가 쓰는 서버(본인 것과 전역)가 켜져 있으면 on, 꺼져 있거나 승인 전이면 off, 남에게만 있으면 elsewhere, 없으면 unknown */
    async locate(userId: string, names: readonly string[]): Promise<Record<string, McpServerNameState>> {
        if (names.length === 0) return {};
        const { rows } = await this.pool.query<{ name: string; state: McpServerNameState }>(
            `SELECT n.name,
                    CASE WHEN bool_or(COALESCE(s.mine AND s.usable, FALSE)) THEN 'on'
                         WHEN bool_or(COALESCE(s.mine, FALSE)) THEN 'off'
                         WHEN count(s.name) > 0 THEN 'elsewhere'
                         ELSE 'unknown' END AS state
               FROM unnest($2::text[]) AS n(name)
               LEFT JOIN (
                    SELECT name,
                           (visibility = 'global' OR user_id = $1) AS mine,
                           (enabled AND COALESCE(status, 'active') = 'active' AND (auto_spawn OR visibility = 'global')) AS usable
                      FROM mcp_servers
               ) s ON s.name = n.name
              GROUP BY n.name`,
            [userId, [...names]],
        );
        return Object.fromEntries(rows.map((r) => [r.name, r.state]));
    }
}
