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
import { findCallServer } from './server-name';
import { getUserMCPPool } from './user-pool';
import { collectUserPoolTools } from './user-pool-tools';

export interface OwnServer { id: string; name: string }

/** 켜 뒀거나 지금 떠 있는 내 서버 가운데 이 이름의 것 — 이름이 겹치는 서버는 풀이 붙이는 ` (id 끝 6자)` 꼴(collectUserPoolTools)로도 맞춘다. */
export async function ownServersNamed(userId: string, serverName: string): Promise<OwnServer[]> {
    return (await ownServers(userId)).filter((s) => namesOf(s).includes(serverName));
}

/** 이름이 겹치는 서버를 가르는 이름 */
export const distinctName = (s: OwnServer): string => `${s.name} (${s.id.slice(-6)})`;
const namesOf = (s: OwnServer): string[] => [s.name, distinctName(s)];

async function ownServers(userId: string): Promise<OwnServer[]> {
    const rows = await new McpCatalogRepository(getPool()).listUserServers(userId);
    const pool = getUserMCPPool();
    return rows
        .filter((s) => s.user_id === userId && (s.enabled === true || pool.has(userId, s.id)))
        .map((s) => ({ id: s.id, name: s.name }));
}

/** 승인을 거치는 mcp_call 의 `server` 가 가리키는 서버 — 풀에 없는 내 서버까지 본다. 떠 있는 내 서버와 이름이 그대로 같으면 목록을 읽지 않는다. */
export async function findStoredCallServer(router: Parameters<typeof findCallServer>[0], userId: string, server: string): Promise<ReturnType<typeof findCallServer>> {
    const live = findCallServer(router, userId, server);
    if (live && 'displayName' in live && live.displayName === server && !live.globalGroup) return live;
    const stored = (await ownServers(userId)).flatMap((s) => namesOf(s).filter((n) => n === s.name || n === server));
    return findCallServer(router, userId, server, stored);
}

/** 리소스·프롬프트 메타 도구의 `server` 가 가리키는 내 서버 — mcp_call 과 같은 규칙으로 고르되, 전역 서버는 보지 않는다(이 도구들은 내 서버의 연결만 쓴다). */
export async function findOwnServer(router: Parameters<typeof findCallServer>[0], userId: string, server: string): Promise<OwnServer | { ambiguous: string[] } | null> {
    const mine = { getUserPoolToolGroups: (u: string) => router.getUserPoolToolGroups(u), getGlobalToolGroups: () => [] };
    const found = await findStoredCallServer(mine, userId, server);
    if (!found || 'ambiguous' in found) return found;
    const live = collectUserPoolTools(getUserMCPPool(), userId).find((e) => e.displayName === found.displayName);
    if (live) return { id: live.serverId, name: found.displayName };
    const own = await ownServersNamed(userId, found.displayName);
    return own.length > 1 ? { ambiguous: own.map(distinctName) } : own[0] ?? null;
}

/** 이 이름의 내 서버가 있는가 — 있는데 연결되지 않은 것이 있으면 던진다(전역으로 넘어가지 않고 다시 부르게 한다). */
export async function hasConnectedOwnServer(userId: string, serverName: string, toolName: string): Promise<boolean> {
    const own = await ownServersNamed(userId, serverName);
    const pool = getUserMCPPool();
    if (own.some((s) => pool.get(userId, s.id)?.getStatus().status !== 'connected')) {
        throw new Error(`서버가 연결되지 않아 도구를 실행하지 않았습니다: ${toolName} — 같은 인자로 다시 호출하세요.`);
    }
    return own.length > 0;
}
