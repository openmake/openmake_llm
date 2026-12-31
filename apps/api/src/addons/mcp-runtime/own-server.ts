/**
 * 이름이 가리키는 내 서버 — 지금 풀에 떠 있는지와 상관없이 저장된 목록으로 본다.
 *
 * 승인을 거친 호출은 같은 이름의 내 서버와 전역 서버 가운데 내 서버만 본다(runtime.resolveCallServer, ToolRouter 의 bindServer 호출).
 * 목록을 읽지 못하면 던진다 — 어느 서버인지 모르는 채로 부르지 않는다.
 *
 * @module addons/mcp-runtime/own-server
 */
import { getPool } from '../../runtime-ports/db-access';
import { McpCatalogRepository } from './data/mcp-catalog-repository';
import { getUserMCPPool } from './user-pool';

export interface OwnServer { id: string; name: string }

/** 켜 뒀거나 지금 떠 있는 내 서버 가운데 matches 에 맞는 것 — 이름이 겹치는 서버는 풀이 붙이는 ` (id 끝 6자)` 꼴(collectUserPoolTools)로도 맞춘다. */
export async function ownServersNamed(userId: string, matches: (displayName: string) => boolean): Promise<OwnServer[]> {
    const rows = await new McpCatalogRepository(getPool()).listUserServers(userId);
    const pool = getUserMCPPool();
    return rows
        .filter((s) => s.user_id === userId && (s.enabled === true || pool.has(userId, s.id)) && (matches(s.name) || matches(`${s.name} (${s.id.slice(-6)})`)))
        .map((s) => ({ id: s.id, name: s.name }));
}

/** 이 이름의 내 서버가 있는가 — 있는데 연결되지 않은 것이 있으면 던진다(전역으로 넘어가지 않고 다시 부르게 한다). */
export async function hasConnectedOwnServer(userId: string, serverName: string, toolName: string): Promise<boolean> {
    const own = await ownServersNamed(userId, (n) => n === serverName);
    const pool = getUserMCPPool();
    if (own.some((s) => pool.get(userId, s.id)?.getStatus().status !== 'connected')) {
        throw new Error(`서버가 연결되지 않아 도구를 실행하지 않았습니다: ${toolName} — 같은 인자로 다시 호출하세요.`);
    }
    return own.length > 0;
}
