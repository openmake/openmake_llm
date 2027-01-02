/**
 * 사용자 서버의 진행 중인 시작 하나 — lifecycle-supervisor 가 서버마다 들고 있는다.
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
}

export async function closeQuietly(client: ExternalMCPClient | null): Promise<void> {
    try { await client?.disconnect(); } catch (e) { logger.warn(`연결 닫기 실패: ${e instanceof Error ? e.message : String(e)}`); }
}
