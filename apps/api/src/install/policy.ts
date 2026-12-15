/**
 * 적용 직전 정책 재확인 — 계획을 만든 뒤 조직·관리자 정책이 바뀌었을 수 있다. 하나라도 거절이면 아무것도 저장하지 않는다.
 *
 * @module install/policy
 */
import { EXTENSION_INGEST } from '../config/constants';
import { ExtensionMcpServerBlockedError } from '../errors/extension-mcp-server-blocked.error';
import { InstallError } from '../errors/install.error';
import { loadExtensionMcpServerGate, recordMcpServerBlocked } from '../services/extensions/mcp-server-policy';
import { checkRemoteMcpUrl } from '../services/extensions/remote-mcp-registration';
import { assertExtensionSourceAllowed } from '../services/extensions/source-policy';
import { recordSecurityAudit } from '../runtime-ports/audit-port';
import { getToolRuntime } from '../runtime-ports/tool-runtime';
import { resolveEffectivePolicy } from '../services/org/effective-policy';
import { isLocalSource } from './source';
import type { InstallPlan, PlanMcpServer } from './types';

/** 밖에서 받아 오는 설치만 끌 수 있다 */
export function assertIngestEnabled(url: string): void {
    if (!EXTENSION_INGEST.enabled && !isLocalSource(url)) throw new InstallError('EXTENSION_INGEST_DISABLED', '확장 설치가 꺼져 있습니다');
}

/** 활성 조직이 허용 목록을 두면 목록 밖의 카탈로그 항목은 설치할 수 없다 */
export async function assertTemplateAllowed(templateId: string, userId: string): Promise<void> {
    const { mcpAllowedServers } = await resolveEffectivePolicy(userId);
    if (!mcpAllowedServers || mcpAllowedServers.includes(templateId)) return;
    void recordSecurityAudit({ action: 'mcp_server.register_denied', userId, resourceType: 'mcp_server', details: { reason: 'org_policy', templateId } }).catch(() => undefined);
    throw new InstallError('TEMPLATE_NOT_ALLOWED', '조직 정책으로 허용되지 않은 MCP 서버입니다');
}

/** 동봉 파일로 실행하는 서버는 샌드박스가 있어야 한다 — 계획을 만든 뒤 꺼졌을 수 있다 */
function assertBundledServerSupported(): void {
    const support = getToolRuntime().bundledServerSupport?.() ?? { supported: false as const, reason: 'MCP 런타임이 없습니다' };
    if (!support.supported) {
        throw new InstallError('MCP_BUNDLE_SANDBOX_REQUIRED', `플러그인 폴더의 프로그램은 샌드박스(Docker)에서만 실행합니다 — ${support.reason}`);
    }
}

export async function recheckPolicies(plan: InstallPlan, selected: ReadonlySet<string>, userId: string): Promise<void> {
    const { url, request } = plan.source;
    assertIngestEnabled(request.url);
    if (!isLocalSource(request.url)) {
        await assertExtensionSourceAllowed({ url: request.url, ref: request.ref, path: request.catalogSubpath, userId, action: 'install' });
        if (url !== request.url) await assertExtensionSourceAllowed({ url, userId, action: 'entry' });
    }
    const servers = plan.components.filter((c): c is PlanMcpServer => c.kind === 'mcp' && selected.has(c.id));
    if (servers.length === 0) return;
    const gate = await loadExtensionMcpServerGate(userId);
    for (const s of servers) {
        const verdict = gate?.evaluate({ name: s.serverKey, transport: s.transport, command: s.command, args: s.args, url: s.url });
        if (verdict && !verdict.allowed) throw new ExtensionMcpServerBlockedError(await recordMcpServerBlocked(userId, 'extension-install', verdict));
        if (s.catalogTemplateId !== null) await assertTemplateAllowed(s.catalogTemplateId, userId);
        if (s.bundle) assertBundledServerSupported();
        if (s.transport === 'stdio') continue;
        const url = await checkRemoteMcpUrl(s.url, 'install');
        if (!url.allowed) throw new InstallError(url.code, url.reason);
    }
}
