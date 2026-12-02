/**
 * 확장 제거 — 구성요소 회수·설치 행·상태 행을 한 트랜잭션으로 바꾼다. 접속 값과 로그인 토큰은 남기지 않는다.
 *
 * @module install/remove
 */
import type { Pool, PoolClient } from 'pg';
import { getComponentStore } from '../addon-host/addon-data';
import { extensionOrgDeploymentModesEnabled } from '../config/extension-org-deployment';
import { ExtensionOrgDeploymentRepository } from '../data/repositories/extension-org-deployment-repository';
import type { UserExtensionRow } from '../data/repositories/user-extension-repository';
import { withTransaction, type TransactionClient } from '../data/retry-wrapper';
import { clearAddonStateCache } from '../services/addon/addon-state';
import { getAuditService } from '../services/AuditService';
import { createLogger } from '../utils/logger';
import { archiveAgents, lockLinkedAgents } from './agent-store';
import { disposeServers } from './connect';

const logger = createLogger('ExtensionRemove');

async function write(client: PoolClient, id: string, userId: string): Promise<{ row: UserExtensionRow; serverIds: string[] } | null> {
    // 제거 기록으로 이름·원본만 남긴다 — 주소의 `?…` 와 설치 기록에는 접속 값이 있을 수 있다
    const row = (await client.query<UserExtensionRow>(
        `UPDATE user_extensions SET status = 'removed', manifest = '{}'::jsonb, source_url = split_part(source_url, '?', 1), updated_at = NOW()
          WHERE id = $1 AND user_id = $2 AND status = 'active' RETURNING *`, [id, userId],
    )).rows[0];
    if (!row) return null;
    if (extensionOrgDeploymentModesEnabled()) {
        await new ExtensionOrgDeploymentRepository(client as unknown as Pool).markInstalledExtensionRemoved(id, userId);
    }
    const servers = getComponentStore('mcpServers', client);
    const serverIds = (await servers.listInstalled(id)).filter((s) => s.status !== 'archived').map((s) => s.id);
    // 배정을 걷고 에이전트 이름을 비워 다시 설치할 때 겹치지 않게 한다
    await getComponentStore('skills', client).removeLinked(id);
    await archiveAgents(client, (await lockLinkedAgents(client, id)).map((a) => a.id), { unlink: false });
    await servers.removeLinked(id);
    await client.query('DELETE FROM addon_installations WHERE addon_id = $1', [`ext:${id}`]);
    return { row, serverIds };
}

/** 소유자의 확장을 제거한다. 없거나 남의 것이면 null */
export async function removeExtension(pool: Pool, id: string, userId: string): Promise<UserExtensionRow | null> {
    const removed = await withTransaction(pool, (client: TransactionClient) => write(client as unknown as PoolClient, id, userId));
    if (!removed) return null;
    clearAddonStateCache();
    const { row, serverIds } = removed;
    logger.info(`확장 제거: ${row.id} "${row.name}" (user=${userId}, mcp=${serverIds.length})`);
    await getAuditService().logAudit({
        action: 'extension.removed', userId, resourceType: 'extension', resourceId: row.id,
        details: { name: row.name, version: row.version, mcpServers: serverIds.length },
    }).catch((e) => logger.warn(`제거 감사 기록 실패(제거는 유지): ${e instanceof Error ? e.message : String(e)}`));
    await disposeServers(userId, serverIds);
    return row;
}
