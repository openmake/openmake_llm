/**
 * 확장의 네트워크 권한 — 그 확장이 설치한 원격 MCP 서버를 켜기 전에 본다.
 * 권한을 거두면 원격 서버를 꺼 두는데, 켜는 쪽에서 보지 않으면 [사용] 한 번으로 되돌아간다.
 *
 * @module services/extensions/extension-network
 */
import type { Pool } from 'pg';
import { UserExtensionRepository } from '../../data/repositories/user-extension-repository';
import { allowsNetwork, evaluateStored } from './permission-state';

export async function extensionNetworkOpen(pool: Pool, extensionId: string): Promise<boolean> {
    const row = await new UserExtensionRepository(pool).getByIdForUser(extensionId, '', true);
    return row === null || allowsNetwork(evaluateStored(row));
}
