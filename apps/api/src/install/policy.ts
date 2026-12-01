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
import type { InstallPlan, PlanMcpServer } from './types';

export async function recheckPolicies(plan: InstallPlan, selected: ReadonlySet<string>, userId: string): Promise<void> {
    if (!EXTENSION_INGEST.enabled) throw new InstallError('EXTENSION_INGEST_DISABLED', '확장 설치가 꺼져 있습니다');
    const { url, request } = plan.source;
    await assertExtensionSourceAllowed({ url: request.url, ref: request.ref, path: request.catalogSubpath, userId, action: 'install' });
    if (url !== request.url) await assertExtensionSourceAllowed({ url, userId, action: 'entry' });
    const servers = plan.components.filter((c): c is PlanMcpServer => c.kind === 'mcp' && selected.has(c.id));
    if (servers.length === 0) return;
    const gate = await loadExtensionMcpServerGate(userId);
    for (const s of servers) {
        const verdict = gate?.evaluate({ name: s.serverKey, transport: s.transport, command: s.command, args: s.args, url: s.url });
        if (verdict && !verdict.allowed) throw new ExtensionMcpServerBlockedError(await recordMcpServerBlocked(userId, 'extension-install', verdict));
        if (s.transport === 'stdio') continue;
        const url = await checkRemoteMcpUrl(s.url, 'install');
        if (!url.allowed) throw new InstallError(url.code, url.reason);
    }
}
