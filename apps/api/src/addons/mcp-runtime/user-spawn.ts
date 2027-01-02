/**
 * 사용자 서버의 진행 중인 시작 하나와 연결 닫기 — lifecycle-supervisor 와 사용자 풀이 함께 쓴다.
 *
 * @module addons/mcp-runtime/user-spawn
 */
import { createLogger } from '../../utils/logger';
import type { ExternalMCPClient } from './external-client';

const logger = createLogger('LifecycleSupervisor');

/** 진행 중인 서버 시작. `stopped` 면 연결되더라도 풀에 넣지 않고 닫는다 */
export interface Spawn {
    userId: string;
    serverId: string;
    run: { stopped: boolean; client: ExternalMCPClient | null; cancelWait?: () => void };
    done: Promise<ExternalMCPClient>;
    startedAt: string;
    since: number;
    /** 끝나기를 기다리는 쪽 — `done` 에는 처음 한 번만 붙고, 기다리는 쪽은 여기서 들고 난다 */
    waiters: Set<() => void>;
}

/** 시작 하나에 완료 통지를 하나만 단다 — 기다리는 쪽이 늘어도 `done` 에는 더 붙지 않는다 */
export function trackSpawn(start: Omit<Spawn, 'waiters'>): Spawn {
    const spawn: Spawn = { ...start, waiters: new Set() };
    void spawn.done
        .catch((e) => logger.warn(`spawn 실패 u=${spawn.userId} s=${spawn.serverId}: ${e}`))
        .then(() => { for (const end of [...spawn.waiters]) end(); });
    return spawn;
}

/** 모두 끝나면(실패도) 돌아온다. `signal` 이 끊기면 기다리기를 그만두고 걸어 둔 것을 걷는다 — 시작은 그대로 이어진다 */
export async function waitForSpawns(spawns: ReadonlyArray<Spawn | null>, signal?: AbortSignal): Promise<void> {
    if (signal?.aborted) return;
    await Promise.all(spawns.map((spawn) => spawn && new Promise<void>((resolve) => {
        const end = (): void => {
            spawn.waiters.delete(end);
            signal?.removeEventListener('abort', end);
            resolve();
        };
        spawn.waiters.add(end);
        signal?.addEventListener('abort', end, { once: true });
    })));
}

export async function closeQuietly(client: ExternalMCPClient | null): Promise<void> {
    try { await client?.disconnect(); } catch (e) { logger.warn(`연결 닫기 실패(무시): ${e instanceof Error ? e.message : String(e)}`); }
}

const closings = new WeakMap<ExternalMCPClient, Promise<void>>();

/**
 * 풀에서 빼는 쪽과 시작을 멈추는 쪽이 같은 연결을 함께 닫으면 닫기 하나를 같이 기다린다.
 * 연결 절차가 끝난 직후의 정리에는 쓰지 않는다 — 먼저 시작한 닫기가 그사이 붙은 연결을 못 봤을 수 있어 `closeQuietly` 로 다시 닫는다.
 */
export function closeShared(client: ExternalMCPClient | null): Promise<void> {
    if (!client) return Promise.resolve();
    const closing = closings.get(client) ?? closeQuietly(client).finally(() => closings.delete(client));
    closings.set(client, closing);
    return closing;
}
