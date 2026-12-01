/**
 * 확장이 설치한 원격 서버는 그 확장의 네트워크 권한이 열려 있을 때만 켠다(사용·승인).
 *
 * @module addons/mcp-runtime/server-network
 */
import type { Pool } from 'pg';
import { extensionNetworkOpen } from '../../runtime-ports/extension-remote-mcp';
import { AppError } from '../../utils/error-handler';

export class McpServerPermissionError extends AppError {
    constructor() {
        super('이 서버를 설치한 확장에 네트워크 권한이 없어 사용할 수 없습니다 — 확장 화면에서 권한을 확인하세요', 409, true, 'PERMISSION_DENIED');
        this.name = 'McpServerPermissionError';
    }
}

export async function assertNetworkPermitted(pool: Pool, server: { transport_type: string; extension_id?: string | null }): Promise<void> {
    if (server.transport_type === 'stdio' || !server.extension_id) return;
    if (!(await extensionNetworkOpen(pool, server.extension_id))) throw new McpServerPermissionError();
}
