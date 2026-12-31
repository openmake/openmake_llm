/**
 * 모델이 적은 서버 이름으로 서버를 고른다 — 승인 판정(runtime.resolveCallServer)·실행(mcp_call)·저장된 목록(own-server)·목록 조회가 함께 쓴다.
 *
 * 글자 그대로 같은 이름 → 대소문자만 다른 이름 → `mcp-`·`mcp_` 접두까지 뺀 이름 차례로 맞춘다. 한 단계에서 맞는 이름이 둘 이상이면 고르지 않는다.
 *
 * @module addons/mcp-runtime/server-name
 */
import type { ToolRouter } from './tool-router';

type Groups = Pick<ToolRouter, 'getUserPoolToolGroups' | 'getGlobalToolGroups'>;

/** 대소문자와 `mcp-`·`mcp_` 접두를 뺀 이름 — 가장 느슨한 단계 */
const loose = (s: string): string => s.toLowerCase().replace(/^mcp[-_]/, '');

/** `server` 에 느슨하게라도 맞는, 지금 떠 있는 서버 가운데 첫째(내 서버 먼저) — 없으면 undefined */
export const firstLooseServer = (router: Groups, userId: string, server: string): string | undefined =>
    [...router.getUserPoolToolGroups(userId), ...router.getGlobalToolGroups()].find((g) => loose(g.displayName) === loose(server))?.displayName;

/** 고른 이름 — 맞는 것이 없으면 null, 여럿이면 ambiguous 에 그 이름들 */
export function pickServerName(names: readonly string[], server: string): { name: string } | { ambiguous: string[] } | null {
    if (names.includes(server)) return { name: server };
    for (const same of [(s: string) => s.toLowerCase(), loose]) {
        const found = [...new Set(names.filter((n) => same(n) === same(server)))];
        if (found.length > 1) return { ambiguous: found };
        if (found.length) return { name: found[0] };
    }
    return null;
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

/** 승인 때 서버를 정하지 못한 호출이 갈 내 서버가 없다 — 그 사이 생긴 전역 서버로는 보내지 않는다. 다시 부르면 그 서버로 다시 묻는다. */
export const noOwnServerMessage = (server: string): string =>
    `서버를 찾을 수 없어 도구를 실행하지 않았습니다: '${server}' — 같은 인자로 다시 호출하면 지금 있는 서버로 다시 확인합니다.`;

export const ambiguousServerMessage = (server: string, names: readonly string[]): string =>
    `서버 이름이 여럿에 맞습니다: '${server}' → ${names.join(', ')}. 이 가운데 하나를 그대로 적어 다시 호출하세요.`;
