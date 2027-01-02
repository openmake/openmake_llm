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
export async function settleConnections(userId: string, applied: Pick<AppliedInstall, 'activeServerIds' | 'changedServerIds' | 'removedServerIds'>, since: number): Promise<void> {
    const connecting = connectServers(userId, applied.activeServerIds, since, applied.changedServerIds); // 바뀐 서버의 옛 연결은 첫 기다림 전에 놓는다
    await disposeServers(userId, applied.removedServerIds);
    await connecting;
}

/** 지금의 해제 번호 — 요청의 첫 조회 전에 잡는다 */
export const releaseMark = (): number => getToolRuntime().releaseMark?.() ?? 0;

export async function connectServers(userId: string, serverIds: readonly string[], since: number, changedIds: readonly string[] = []): Promise<void> {
    if (serverIds.length + changedIds.length > 0) await quietly('연결 시작', async () => getToolRuntime().connectServers?.(userId, serverIds, since, changedIds));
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
