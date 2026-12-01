/**
 * 공식 MCP 레지스트리에서 서버 한 건(server.json)을 읽는다. 없으면 null.
 *
 * @module install/mcp-registry
 */
import { readBodyCapped } from '../agents/git-ingest/capped-body';
import { MCP_REGISTRY_LOOKUP, MCP_REGISTRY_SERVER_URL } from '../config/install-source';
import { InstallError } from '../errors/install.error';
import { safeFetch } from '../security/ssrf-guard';
import { createLogger } from '../utils/logger';
import { declObject } from '../utils/mcp-server-declaration';

const logger = createLogger('McpRegistryLookup');

export async function fetchRegistryServer(name: string): Promise<Record<string, unknown> | null> {
    try {
        const res = await safeFetch(MCP_REGISTRY_SERVER_URL(name), { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(MCP_REGISTRY_LOOKUP.TIMEOUT_MS) });
        if (res.status === 404) { await res.body?.cancel().catch(() => undefined); return null; }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const json = declObject(JSON.parse(new TextDecoder().decode(await readBodyCapped(res, MCP_REGISTRY_LOOKUP.MAX_BYTES, 'REGISTRY_TOO_LARGE:'))));
        return declObject(json?.server);
    } catch (e) {
        logger.warn(`레지스트리 조회 실패 ${name}: ${e instanceof Error ? e.message : String(e)}`);
        throw new InstallError('REGISTRY_UNAVAILABLE', 'MCP 레지스트리를 읽지 못했습니다 — 잠시 뒤 다시 시도하세요');
    }
}
