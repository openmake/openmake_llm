/**
 * 모델이 적은 서버 이름으로 서버를 고른다 — 승인 판정(runtime.resolveCallServer)·실행(mcp_call)·저장된 목록(own-server)·목록 조회가 함께 쓴다.
 *
 * 글자 그대로 같은 이름이 먼저다. 없으면 `mcp-`·`mcp_` 접두와 대소문자를 뺀 이름으로 맞추되, 그렇게 맞는 이름이 둘 이상이면 고르지 않는다.
 *
 * @module addons/mcp-runtime/server-name
 */
import type { ToolRouter } from './tool-router';

type Groups = Pick<ToolRouter, 'getUserPoolToolGroups' | 'getGlobalToolGroups'>;

const norm = (s: string): string => s.toLowerCase().replace(/^mcp[-_]/, '');

/** 고른 이름 — 맞는 것이 없으면 null, 여럿이면 ambiguous 에 그 이름들 */
export function pickServerName(names: readonly string[], server: string): { name: string } | { ambiguous: string[] } | null {
    if (names.includes(server)) return { name: server };
    const loose = [...new Set(names.filter((n) => norm(n) === norm(server) || n.toLowerCase() === server.toLowerCase()))];
    if (loose.length > 1) return { ambiguous: loose };
    return loose.length ? { name: loose[0] } : null;
}

export interface CallServer {
    displayName: string;
    /** 전역 서버로 정해졌으면 그 그룹 */
    globalGroup?: ReturnType<ToolRouter['getGlobalToolGroups']>[number];
    /** 저장된 내 서버인데 지금 풀에 도구가 없다 — 띄우고 확인하는 것은 실행이 맡는다 */
    resting: boolean;
}

/** `server` 가 가리키는 서버 — 이름이 같으면 내 서버가 전역보다 먼저다. stored 는 풀에 없는 것까지 저장된 내 서버의 이름. */
export function findCallServer(router: Groups, userId: string, server: string, stored: readonly string[] = []): CallServer | { ambiguous: string[] } | null {
    const own = router.getUserPoolToolGroups(userId).map((g) => g.displayName);
    const globals = router.getGlobalToolGroups();
    const picked = pickServerName([...own, ...stored, ...globals.map((g) => g.displayName)], server);
    if (!picked || 'ambiguous' in picked) return picked;
    const displayName = picked.name;
    if (own.includes(displayName)) return { displayName, resting: false };
    if (stored.includes(displayName)) return { displayName, resting: true };
    return { displayName, globalGroup: globals.find((g) => g.displayName === displayName), resting: false };
}

export const ambiguousServerMessage = (server: string, names: readonly string[]): string =>
    `서버 이름이 여럿에 맞습니다: '${server}' → ${names.join(', ')}. 이 가운데 하나를 그대로 적어 다시 호출하세요.`;
