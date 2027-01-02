/**
 * 사용자별 MCP 서버 클라이언트 풀.
 *
 * 자료구조: Map<userId, Map<serverId, ExternalMCPClient>>
 *
 * 동시성:
 *   - get/add/has 는 동기 (Map 연산)
 *   - remove/closeUser/closeAll 은 async (disconnect 호출)
 *   - 동일 (userId, serverId) 에 대한 동시 add 는 외부 (LifecycleSupervisor)
 *     의 책임으로 단일 진입점 보장 — 여기서는 race 방어 안 함
 *
 */
import type { ExternalMCPClient } from './external-client';
import { createLogger } from '../../utils/logger';

const logger = createLogger('UserMCPPool');

export class UserMCPPool {
    private pools = new Map<string, Map<string, ExternalMCPClient>>();

    has(userId: string, serverId: string): boolean {
        return this.pools.get(userId)?.has(serverId) === true;
    }

    get(userId: string, serverId: string): ExternalMCPClient | undefined {
        return this.pools.get(userId)?.get(serverId);
    }

    add(userId: string, serverId: string, client: ExternalMCPClient): void {
        let userPool = this.pools.get(userId);
        if (!userPool) {
            userPool = new Map();
            this.pools.set(userId, userPool);
        }
        userPool.set(serverId, client);
    }

    *forUser(userId: string): IterableIterator<[string, ExternalMCPClient]> {
        const userPool = this.pools.get(userId);
        if (!userPool) return;
        for (const entry of userPool.entries()) yield entry;
    }

    /** 그 사용자 클라이언트들의 마지막 활동 시각(ms) 최댓값 — 클라이언트가 없으면 0 (R6 유휴 회수) */
    lastActivity(userId: string): number {
        let max = 0;
        for (const client of this.pools.get(userId)?.values() ?? []) max = Math.max(max, client.lastUsedAt);
        return max;
    }

    userIds(): IterableIterator<string> {
        return this.pools.keys();
    }

    /**
     * `client` 를 풀에서 빼고 닫는다. 그 자리에 다른 연결이 있으면 아무것도 하지 않는다 —
     * 닫기로 정한 뒤 기다리는 사이에 새로 붙은 연결을 닫지 않게. 빼는 것은 기다리지 않고 바로 한다.
     */
    async remove(userId: string, serverId: string, client: ExternalMCPClient): Promise<void> {
        const userPool = this.pools.get(userId);
        if (!userPool || userPool.get(serverId) !== client) return;
        userPool.delete(serverId);
        if (userPool.size === 0) this.pools.delete(userId);
        try {
            await client.disconnect();
        } catch (e) {
            logger.warn(`disconnect 실패 (무시): user=${userId} server=${serverId}`, e);
        }
    }

    async closeUser(userId: string): Promise<void> {
        const userPool = this.pools.get(userId);
        if (!userPool) return;
        const entries = [...userPool.entries()];
        this.pools.delete(userId);
        await Promise.all(entries.map(async ([serverId, client]) => {
            try {
                await client.disconnect();
            } catch (e) {
                logger.warn(`closeUser disconnect 실패: user=${userId} server=${serverId}`, e);
            }
        }));
    }

    async closeAll(): Promise<void> {
        const allUsers = [...this.pools.keys()];
        await Promise.all(allUsers.map(uid => this.closeUser(uid)));
    }

    size(): number {
        let total = 0;
        for (const userPool of this.pools.values()) total += userPool.size;
        return total;
    }
}

let _instance: UserMCPPool | null = null;
export function getUserMCPPool(): UserMCPPool {
    if (!_instance) _instance = new UserMCPPool();
    return _instance;
}
