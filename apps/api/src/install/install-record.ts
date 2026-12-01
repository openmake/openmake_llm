/**
 * 설치 기록 — `user_extensions.manifest` 의 모양. 조회 화면·카탈로그 판정·다음 업데이트가 읽는다.
 *
 * @module install/install-record
 */
import { createHash } from 'crypto';
import { declObject } from '../utils/mcp-server-declaration';
import type { PastedConfig } from './pasted-config';
import { SOURCE_SCHEMES } from './source';
import type { InstallPlan, InstallResult, PlanMcpServer, StoredSourceRequest } from './types';

export interface InstallRecord {
    declaredName: string | null;
    deselected: string[];
    /** 구성요소 id → 그 설치가 만든 행 id */
    installed: Map<string, string>;
    /** 에이전트 행 id → 설치한 내용의 지문. 지금 행의 지문과 다르면 사용자가 고친 것이다 */
    agentHashes: Map<string, string>;
    /** 업데이트 때 다시 찾을 원본 — 이 기록이 없는 설치는 null */
    request: StoredSourceRequest | null;
    address: string | null;
    /** 붙여 넣은 설정으로 설치했으면 그 설정 — 환경변수 값은 남아 있지 않다 */
    config: PastedConfig | null;
}

const rec = (v: unknown): Record<string, unknown> => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : {});
const list = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const text = (v: unknown): string | null => (typeof v === 'string' && v !== '' ? v : null);

function readRequest(v: unknown): StoredSourceRequest | null {
    const r = rec(v);
    const url = text(r.url);
    if (!url) return null;
    return { url, ref: text(r.ref), path: text(r.path), choice: text(r.choice), catalogSubpath: text(r.catalogSubpath), pinEntrySha: r.pinEntrySha === true };
}

export const agentHash = (agent: { description: string; systemPrompt: string }): string =>
    createHash('sha256').update(`${agent.description}\u001f${agent.systemPrompt}`).digest('hex');

export function readInstallRecord(manifest: unknown): InstallRecord {
    const m = rec(manifest);
    const components = rec(m.components);
    const installed = new Map<string, string>();
    for (const [group, key] of [['skills', 'skillId'], ['agents', 'agentId'], ['mcpServers', 'serverId']] as const) {
        for (const item of list(components[group]).map(rec)) {
            const componentId = text(item.componentId);
            const rowId = text(item[key]);
            if (componentId && rowId) installed.set(componentId, rowId);
        }
    }
    const agentHashes = new Map(list(components.agents).map(rec).flatMap((a): Array<[string, string]> => {
        const [id, hash] = [text(a.agentId), text(a.hash)];
        return id && hash ? [[id, hash]] : [];
    }));
    const request = readRequest(m.request);
    const servers = declObject(rec(m.plugin).mcpServers);
    return {
        declaredName: text(m.declaredName),
        deselected: list(m.deselected).filter((x): x is string => typeof x === 'string'),
        installed,
        agentHashes,
        request,
        address: text(m.address),
        config: servers && request?.url.startsWith(SOURCE_SCHEMES.config)
            ? { name: request.url.slice(SOURCE_SCHEMES.config.length), servers: servers as PastedConfig['servers'], warnings: [] } : null,
    };
}

/** 적용한 계획 → 설치 기록. 막힌 구성요소도 사유와 함께 남긴다(무엇이 왜 빠졌는지) */
export function buildInstallRecord(
    plan: InstallPlan, selected: ReadonlySet<string>, rowIds: ReadonlyMap<string, string>, result: Pick<InstallResult, 'notices'>,
): Record<string, unknown> {
    const errorOf = (c: InstallPlan['components'][number]) => (c.blocked ? { error: `${c.blocked.code}: ${c.blocked.message}` } : {});
    const listed = plan.components.filter((c) => selected.has(c.id) || c.blocked);
    const server = (m: PlanMcpServer) => ({
        componentId: m.id, name: m.name, serverKey: m.serverKey, transportType: m.transport,
        blockedByConvention: m.blocked?.code === 'CONVENTION_BLOCKED',
        ...(rowIds.has(m.id) ? { serverId: rowIds.get(m.id) } : {}), ...errorOf(m),
    });
    return {
        plugin: plan.manifest,
        declaredName: plan.extension.declaredName,
        request: plan.source.request,
        address: plan.source.address,
        sourceKind: plan.source.kind,
        deselected: plan.components.filter((c) => !c.blocked && !selected.has(c.id)).map((c) => c.id),
        components: {
            skills: listed.flatMap((c) => (c.kind !== 'skill' ? [] : [{
                componentId: c.id, path: c.path, name: c.name, fromCommand: c.fromCommand,
                assets: c.assets.map((a) => a.relPath),
                ...(rowIds.has(c.id) ? { skillId: rowIds.get(c.id) } : {}), ...errorOf(c),
            }])),
            agents: listed.flatMap((c) => (c.kind !== 'agent' ? [] : [{
                componentId: c.id, path: c.path, name: c.name, storedName: c.storedName,
                ...(rowIds.has(c.id) ? { agentId: rowIds.get(c.id) } : {}), ...errorOf(c), ...(c.recordHash ? { hash: c.recordHash } : {}),
            }])),
            mcpServers: listed.flatMap((c) => (c.kind === 'mcp' ? [server(c)] : [])),
        },
        warnings: result.notices.map((n) => (n.code === 'NOTICE' ? n.message : `${n.code}: ${n.message}`)),
    };
}
