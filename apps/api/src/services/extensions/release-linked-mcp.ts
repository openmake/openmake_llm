/**
 * 확장에 연결된 MCP 서버의 떠 있는 연결을 닫는다 — 권한 철회·재승인으로 DB 를 고친 뒤 실행 중인 프로세스가
 * 옛 설정으로 계속 돌지 않게 한다. (설치·업데이트·제거의 연결 정리는 `install/connect` 가 한다.)
 *
 * 닫은 서버는 다음 사용 때 DB 의 새 설정으로 다시 뜨고, 꺼진(enabled=false) 서버는 다시 뜨지 않는다.
 * 서버 소유자 = 확장 소유자(설치 때 createdBy). 실패해도 DB 변경은 유지한다 — 호출자는 닫은 수만 응답·감사에 남긴다.
 *
 * @module services/extensions/release-linked-mcp
 */
import type { Pool } from 'pg';
import { UserExtensionPermissionRepository } from '../../data/repositories/user-extension-permission-repository';
import { getToolRuntime } from '../../runtime-ports/tool-runtime';
import { createLogger } from '../../utils/logger';

const log = createLogger('ReleaseLinkedMcp');

/** @returns 실제로 떠 있어서 닫은 서버 수(실패 시 0) */
export async function releaseLinkedMcpServers(pool: Pool, extensionId: string, ownerId: string): Promise<number> {
    try {
        const ids = await new UserExtensionPermissionRepository(pool).listLinkedMcpServerIds(extensionId);
        if (ids.length === 0) return 0;
        return await getToolRuntime().releaseServers(ownerId, ids);
    } catch (e) {
        log.warn(`확장 ${extensionId} 의 MCP 연결 정리 실패(DB 변경은 유지)`, e);
        return 0;
    }
}
