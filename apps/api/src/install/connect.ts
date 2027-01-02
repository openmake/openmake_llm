/**
 * 설치한 MCP 서버의 연결 — 켜기·상태 조회·정리. 연결은 도구 런타임이 맡고, 실패해도 설치(저장)는 유지된다.
 *
 * @module install/connect
 */
import { getToolRuntime, type McpServerConnection } from '../runtime-ports/tool-runtime';
import { createLogger } from '../utils/logger';
import type { AppliedInstall } from './apply';

const logger = createLogger('InstallConnect');

async function quietly(label: string, fn: () => Promise<unknown>): Promise<void> {
    try { await fn(); } catch (e) { logger.warn(`${label} 실패(저장은 유지): ${e instanceof Error ? e.message : String(e)}`); }
}

/** 적용 뒤 — 바뀐 서버는 옛 연결을 닫고, 회수한 서버는 치우고, 켜져 있어야 하는 서버를 띄우기 시작한다(기다리지 않는다) */
export async function settleConnections(userId: string, applied: Pick<AppliedInstall, 'activeServerIds' | 'changedServerIds' | 'removedServerIds'>): Promise<void> {
    const runtime = getToolRuntime();
    if (applied.changedServerIds.length > 0) await quietly('옛 연결 정리', () => runtime.releaseServers(userId, applied.changedServerIds));
    await disposeServers(userId, applied.removedServerIds);
    await connectServers(userId, applied.activeServerIds);
}

export async function connectServers(userId: string, serverIds: readonly string[]): Promise<void> {
    if (serverIds.length > 0) await quietly('연결 시작', async () => getToolRuntime().connectServers?.(userId, serverIds));
}

/** 회수한 서버 — 닫고 치운다(뒷정리라 기다리지 않는다) */
export async function disposeServers(userId: string, serverIds: readonly string[]): Promise<void> {
    if (serverIds.length === 0) return;
    await quietly('연결 닫기', () => getToolRuntime().releaseServers(userId, serverIds));
    void quietly('서버 자원 정리', async () => getToolRuntime().disposeServers?.(userId, serverIds));
}

export async function describeServers(userId: string, serverIds: readonly string[], role?: string): Promise<McpServerConnection[]> {
    if (serverIds.length === 0) return [];
    try {
        return await getToolRuntime().describeServers?.(userId, serverIds, role) ?? [];
    } catch (e) {
        logger.warn(`연결 상태 조회 실패: ${e instanceof Error ? e.message : String(e)}`);
        return [];
    }
}
