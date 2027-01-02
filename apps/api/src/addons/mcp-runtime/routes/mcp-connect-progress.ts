/**
 * 수동 연결의 진행 — 목록·상태·연결 응답이 "시작 중"을 같은 모양으로 말한다.
 *
 * @module addons/mcp-runtime/routes/mcp-connect-progress
 */
import type { Response } from 'express';
import { MCP_CONNECT_REQUEST_WAIT_MS } from '../../../config/timeouts';
import { notFound, success } from '../../../utils/api-response';
import { createLogger } from '../../../utils/logger';
import { connectFailureFor, connectionStatusFor } from '../connect-error-view';
import type { UserMcpServerRow } from '../data/mcp-catalog-repository';
import { getUnifiedMCPClient } from '../index';
import { getLifecycleSupervisor } from '../lifecycle-supervisor';
import type { MCPServerRegistry } from '../server-registry';
import { settledWithin, type ServerStarting } from '../server-starting';
import type { Actor } from './mcp-visibility';

const logger = createLogger('McpConnectProgress');

/** registry 가 알려 주는 연결 상태 */
type MCPConnectionStatus = NonNullable<ReturnType<MCPServerRegistry['getServerStatus']>>;

interface ServerRef {
    id: string;
    name: string;
    user_id: string | null;
    visibility: UserMcpServerRow['visibility'];
    transport_type: string;
}

/** 이 서버가 시작 중이면 그 단계. 이미 연결돼 있으면 시작 중이 아니다. 목록과 같이 유저풀과 전역 registry 를 함께 본다. */
export function startingOf(server: ServerRef, current: MCPConnectionStatus | undefined): (ServerStarting & { previousError?: string }) | undefined {
    if (current?.status === 'connected') return undefined;
    const own = server.user_id ? getLifecycleSupervisor()?.getStarting(String(server.user_id), server.id) : undefined;
    return own ?? getUnifiedMCPClient().getServerRegistry().getStarting(server.id);
}

/** 상태 조회와 202 응답의 본문 */
export function connectionBody(server: ServerRef, current: MCPConnectionStatus | undefined, viewer: Actor): { status: MCPConnectionStatus; connecting: ServerStarting | null } {
    const starting = startingOf(server, current);
    const base = current ? connectionStatusFor(viewer, server, current) : { serverId: server.id, serverName: server.name, status: 'disconnected' as const, toolCount: 0 };
    return {
        status: starting ? { ...base, status: 'connecting' } : base,
        connecting: starting ? { phase: starting.phase, startedAt: starting.startedAt } : null,
    };
}

/** 시작을 정한 시간까지만 기다려 답한다. 넘으면 202 — 시작은 이어지고, 결과는 목록·상태 조회가 말한다. 실패는 보는 사람에 맞춰 throw. */
export async function answerConnect(res: Response, server: ServerRef, start: Promise<MCPConnectionStatus | null | undefined>, viewer: Actor): Promise<void> {
    const settled = await settledWithin(start, MCP_CONNECT_REQUEST_WAIT_MS, (e) => {
        logger.warn(`응답한 뒤 연결하지 못했다 s=${server.id}: ${e instanceof Error ? e.message : String(e)}`);
    }).catch((e: unknown) => { throw connectFailureFor(viewer, server, e); });
    if (!settled) {
        res.status(202).json(success({
            status: { serverId: server.id, serverName: server.name, status: 'connecting', toolCount: 0 },
            connecting: connectionBody(server, undefined, viewer).connecting,
        }));
        return;
    }
    if (settled.value === null) {
        res.status(404).json(notFound('서버'));
        return;
    }
    res.json(success({ status: settled.value && connectionStatusFor(viewer, server, settled.value) }));
}
