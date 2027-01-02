/**
 * MCP Tool Runtime 구현 — Base 포트(`runtime-ports/tool-runtime`)에 꽂히는 어댑터 (2026-09-19).
 *
 * Base 의 내장 전용 런타임을 대체해 **외부 MCP 서버**(전역·사용자 풀)를 도구 목록과 실행에 더한다.
 * 거버넌스(서킷·역할 게이트·훅·오류 분류·경로 샌드박스·인자 검증·감사)는 여전히 Base 를 통과한다 —
 * 여기서 하는 일은 외부 라우팅·수명주기·메타 도구 정규화뿐이다.
 *
 * @module addons/mcp-runtime/runtime
 */
import type { MCPToolResult, ToolCallTarget, UserContext } from '../../tool-contract/types';
import { MCP_NAMESPACE_SEPARATOR } from '../../tool-contract/types';
import type { ToolDefinition } from '../../llm/types';
import type { McpServerConnection, ToolCallServer, ToolRuntime, ToolSummary, ToolUserInputContext } from '../../runtime-ports/tool-runtime';
import { createLogger } from '../../utils/logger';
import { getPool } from '../../runtime-ports/db-access';
import { MCP_SETTINGS_PATH } from '../../config/mcp-oauth';
import { McpCatalogRepository } from './data/mcp-catalog-repository';
import { McpServerNameRepository } from './data/mcp-server-name-repository';
import { parseConnectError } from './connect-error';
import { failureTextFor } from './connect-error-view';
import { releaseClock } from './release-clock';
import { getUnifiedMCPClient } from './index';
import { getLifecycleSupervisor } from './lifecycle-supervisor';
import { runWithElicitationContext } from './elicitation-bridge';
import { MCP_META_TOOL_NAMES, MCP_RESOURCE_META_TOOL_NAMES, mcpCallNames, mcpCallToolName, serverOfToolName } from './mcp-meta-tools';
import { distinctName, findOwnServer, findStoredCallServer, ownServersNamed } from './own-server';
import { firstLooseServer } from './server-name';
import { getUserMCPPool } from './user-pool';
import { removeSandboxCacheVolume } from './sandbox-bootstrap';
import { removeServerBundle } from './bundle-files';
import { defaultSandboxConfig, MCP_SANDBOX_REQUIRED_MESSAGE } from './sandbox-docker';
import { beginMcpShutdown } from './shutdown-state';

const logger = createLogger('McpToolRuntime');

/** 메타 도구 `mcp_call` — 모델이 서버·도구를 인자로 지목하는 진행적 공개 형태 */
const MCP_CALL_TOOL_NAME = MCP_META_TOOL_NAMES[1];
/** 내 서버의 리소스·프롬프트를 보는 메타 도구인가 — 도구 이름 없이 서버만 인자로 지목한다 */
const readsServer = (name: string): boolean => (MCP_RESOURCE_META_TOOL_NAMES as readonly string[]).includes(name);

/** 띄우는 중인 서버(사용자:서버) — 첫 실행은 패키지를 받느라 오래 걸려 상태를 따로 보여 준다 */
const connecting = new Map<string, symbol>();
const connectingKey = (userId: string, serverId: string): string => `${userId}:${serverId}`;

/** supervisor 훅은 미초기화(부팅 직후·테스트)면 조용히 건너뛴다 — 인증·채팅 흐름을 막지 않는다. */
async function withSupervisor(label: string, fn: (sv: NonNullable<ReturnType<typeof getLifecycleSupervisor>>) => Promise<void>): Promise<void> {
    const sv = getLifecycleSupervisor();
    if (!sv) return;
    try { await fn(sv); } catch (e) { logger.warn(`${label} 훅 실패`, e); }
}

/**
 * 정한 서버 말고 다른 서버로도 읽히는 mcp_call 인가 — 느슨하게 맞는 다른 서버가 먼저 떠 있거나, 그 서버에 없는 도구가 별칭으로 다른 서버에 이어진다.
 * 정한 서버로만 가는 것은 같지만, 묻지 않고 보내지는 않는다(mustAsk).
 */
async function readsElsewhere(router: ReturnType<ReturnType<typeof getUnifiedMCPClient>['getToolRouter']>, userId: string, server: string, toolName: string): Promise<boolean> {
    return firstLooseServer(router, userId, server) !== serverOfToolName(toolName)
        || (await mcpCallToolName(router, userId, toolName) ?? toolName) !== toolName;
}

/** 직접 부른 이름(`서버::도구`·`mcp__서버__도구`)이 여러 서버에 맞으면 그 서버들의 이름 — 아니면 null. 서버를 띄우지 않는다. */
async function ambiguousServersOf(router: ReturnType<ReturnType<typeof getUnifiedMCPClient>['getToolRouter']>, userId: string, name: string): Promise<{ ambiguous: string[] } | null> {
    const live = [...new Set((await router.ambiguousNames(name, userId)).map((n) => serverOfToolName(n) ?? n))];
    if (live.length > 1) return { ambiguous: live };
    const named = serverOfToolName(name) ?? /^mcp__(.+?)__/.exec(name)?.[1];
    const found = named ? await findStoredCallServer(router, userId, named) : null;
    return found && 'ambiguous' in found ? found : null;
}

export const mcpToolRuntime: ToolRuntime = {
    async listLLMTools(userContext?: { userId: string }): Promise<ToolDefinition[]> {
        const router = getUnifiedMCPClient().getToolRouter();
        return (userContext ? await router.getLLMTools(userContext) : await router.getLLMTools()) as unknown as ToolDefinition[];
    },

    executeTool(name: string, args: Record<string, unknown>, context: UserContext, opts?: { signal?: AbortSignal; nameResolved?: boolean; target?: ToolCallTarget; bindServer?: boolean }): Promise<MCPToolResult> {
        return getUnifiedMCPClient().executeToolWithContext(name, args, context, opts);
    },

    async listTools(userContext?: { userId: string }): Promise<ToolSummary[]> {
        const router = getUnifiedMCPClient().getToolRouter();
        const tools = userContext ? await router.getAllTools(userContext) : await router.getAllTools();
        return tools.map(t => ({
            name: t.name,
            description: t.description,
            external: t.name.includes(MCP_NAMESPACE_SEPARATOR),
        }));
    },

    /** 서버가 요청한 사용자 입력(elicitation)을 승인함으로 잇는 문맥 안에서 실행한다. */
    runWithUserInputContext<T>(ctx: ToolUserInputContext, fn: () => Promise<T>): Promise<T> {
        return runWithElicitationContext(ctx, fn);
    },

    /** `mcp_call { server, tool, args }` → `server::tool` 실제 호출로 푼다. 리소스·프롬프트 메타 도구는 이름 앞에 댄 서버만 붙인다. 그 외는 그대로. */
    normalizeToolCall(name: string, args: Record<string, unknown>): { name: string; args: Record<string, unknown> } {
        if (readsServer(name)) return { name: `${mcpCallNames(args).server}${MCP_NAMESPACE_SEPARATOR}${name}`, args };
        if (name !== MCP_CALL_TOOL_NAME) return { name, args };
        const inner = args.args && typeof args.args === 'object' ? args.args as Record<string, unknown> : {};
        return {
            name: `${String(args.server ?? '')}${MCP_NAMESPACE_SEPARATOR}${String(args.tool ?? '')}`,
            args: inner,
        };
    },

    resolveCallName(userId: string, name: string, opts?: { startServers?: boolean; signal?: AbortSignal }): Promise<string> {
        return getUnifiedMCPClient().getToolRouter().resolveExecutionName(name, userId, opts);
    },

    /**
     * 실행과 같은 순서로 이 호출이 갈 서버를 찾는다. 이름은 이미 푼 것(resolveCallName)이라 다시 풀지 않는다 — 그 사이 뜬 다른 서버의 이름으로
     * 답하면 실행할 서버와 갈린다. mcp_call 은 server 인자가 가리키는 서버 하나로만 답한다 — 그 서버에 없는 도구를 별칭으로 다른 서버에서 찾지 않는다.
     * 풀에 떠 있지 않아도 저장된 목록에 이 이름의 내 서버가 있으면 그 서버다(전역보다 먼저) — 실행이 띄우고, id 가 같을 때만 부른다.
     * 풀에도 목록에도 없는 이름이면 답하지 않는다(null) — 실행할 때 내 서버 하나로 정한다(opts.bindServer).
     * 리소스·프롬프트 메타 도구도 server 인자로 같은 규칙으로 정한다(전역 서버는 보지 않는다).
     * 지금 떠 있는 것만으로 이 서버가 정해지지 않은 답에는 mustAsk 를 단다 — 묻고 나면 그 서버로 가지만, 계속 허용으로 건너뛰지 않는다.
     * 이름이 여러 서버에 맞으면 고르지 않고 그 이름들을 답한다 — 부르는 쪽은 묻지도 실행하지도 않는다.
     */
    async resolveCallServer(userId: string, name: string, args: Record<string, unknown>): Promise<ToolCallServer | { ambiguous: string[] } | null> {
        const router = getUnifiedMCPClient().getToolRouter();
        let toolName = name;
        let mustAsk = false;
        if (readsServer(name)) {
            const { server } = mcpCallNames(args);
            const own = server ? await findOwnServer(router, userId, server) : null;
            return own && 'id' in own ? { serverId: own.id, serverName: own.name, toolName: name, mustAsk: true } : own;
        }
        if (name === MCP_CALL_TOOL_NAME) {
            const { server, tool } = mcpCallNames(args);
            const call = server && tool ? await findStoredCallServer(router, userId, server) : null;
            if (!call || 'ambiguous' in call) return call;
            toolName = `${call.displayName}${MCP_NAMESPACE_SEPARATOR}${tool}`;
            mustAsk = await readsElsewhere(router, userId, server, toolName);
        }
        const server = await router.serverOf(toolName, userId);
        const named = serverOfToolName(toolName);
        if (named && !(server && getUserMCPPool().has(userId, server.serverId))) {
            const own = await ownServersNamed(userId, named);
            if (own.length > 1) return { ambiguous: own.map(distinctName) };
            if (own.length === 1) return { serverId: own[0].id, serverName: named, toolName, mustAsk: true };
        }
        if (server) return { ...server, toolName, ...(mustAsk ? { mustAsk } : {}) };
        return name === MCP_CALL_TOOL_NAME ? null : ambiguousServersOf(router, userId, name);
    },

    getUserToolGroups(userId: string): Array<{ displayName: string; tools: string[]; shortNames: string[] }> {
        return getUnifiedMCPClient().getToolRouter().getUserPoolToolGroups(userId);
    },

    async callUserServerTool(userId: string, serverId: string, toolName: string, args: Record<string, unknown>): Promise<MCPToolResult | null> {
        const sv = getLifecycleSupervisor();
        if (!sv) return null;
        const client = await sv.spawnUserServer(userId, serverId, releaseClock.now());
        return client.callTool(toolName, args);
    },

    async onUserLogin(userId: string): Promise<void> {
        await withSupervisor('onUserLogin', sv => sv.onUserLogin(userId));
    },
    async onUserLogout(userId: string): Promise<void> {
        await withSupervisor('onUserLogout', sv => sv.onUserLogout(userId));
    },
    async onChatStart(userId: string, chatId: string, opts?: { startServers?: boolean }): Promise<void> {
        await withSupervisor('onChatStart', sv => sv.onChatStart(userId, chatId, opts));
    },
    async onChatEnd(userId: string, chatId: string): Promise<void> {
        await withSupervisor('onChatEnd', sv => sv.onChatEnd(userId, chatId));
    },
    /**
     * 에이전트 작업 실행 직전 사용자 풀 보장 — 채팅과 달리 반드시 await 한다.
     * 일회성 실행이라 도구 목록을 모으는 시점에 풀이 비어 있으면 그 실행 내내 user MCP 도구가 없다
     * (실측: mcp_list_tools 가 "설치된 서버 없음" 을 반환해 모델이 작업을 포기했다).
     */
    async ensureUserToolsForTask(userId: string, taskId: string, opts?: { startServers?: boolean }): Promise<void> {
        await withSupervisor('ensureUserToolsForTask', sv => sv.ensureUserServers(userId, `task=${taskId}`, opts));
    },
    /** 작업 종료(R6) — ensureUserToolsForTask 의 짝. 참조를 놓고 채팅·다른 작업이 없으면 per_chat 서버를 닫는다. */
    async releaseUserToolsForTask(userId: string, taskId: string): Promise<void> {
        await withSupervisor('releaseUserToolsForTask', sv => sv.onTaskEnd(userId, taskId));
    },

    /**
     * 설정이 바뀐 서버의 떠 있는 연결을 닫는다(확장 권한 철회 등) — env 변경 경로(mcp.routes)와 같은 정리.
     * 사용자 풀은 다음 ensureUserServers 가 새 설정으로 다시 띄우고, 전역 registry 는 수동 [연결] 로 돌아온다.
     * 한 서버 정리 실패는 경고만 남기고 나머지를 계속 닫는다.
     */
    async releaseServers(userId: string, serverIds: readonly string[]): Promise<number> {
        const sv = getLifecycleSupervisor();
        const registry = getUnifiedMCPClient().getServerRegistry();
        // 모두 함께 시작한다 — 해제 번호가 첫 기다림 전에 오른다. 차례로 하면 기다리는 사이 새로 시작한 연결까지 멈춘다.
        const closed = await Promise.all(serverIds.flatMap((id) => [
            sv?.killUserServer(userId, id),
            registry.getClient(id) ? registry.disconnectServer(id).then(() => true) : false,
        ].map((closing) => Promise.resolve(closing).catch((e: unknown) => { logger.warn(`releaseServers: ${id} 정리 실패`, e); return false; }))));
        return closed.filter(Boolean).length;
    },

    releaseMark: () => releaseClock.now(),

    async connectServers(userId: string, serverIds: readonly string[], since: number, changedIds: readonly string[] = []): Promise<void> {
        const sv = getLifecycleSupervisor();
        if (!sv) return;
        const marks = new Map<string, number>();
        await Promise.all(changedIds.map(async (id) => { marks.set(id, await sv.resetUserServer(userId, id, since)); }));
        // 꺼 둔 서버는 띄우지 않는다
        const own = await new McpCatalogRepository(getPool()).getOwnedServers(userId, serverIds);
        for (const { id } of own.filter((s) => s.status === 'active' && s.enabled)) {
            const key = connectingKey(userId, id);
            const attempt = Symbol(id);
            connecting.set(key, attempt);
            // 실패는 서버별 기록(mcp_server_instances)에 남고 describeServers 가 읽는다
            void sv.spawnUserServer(userId, id, marks.get(id) ?? since)
                .catch((e) => logger.warn(`connectServers: ${id} 연결 실패 — ${e instanceof Error ? e.message : String(e)}`))
                .finally(() => { if (connecting.get(key) === attempt) connecting.delete(key); });
        }
    },

    async describeServers(userId: string, serverIds: readonly string[], role = 'user'): Promise<McpServerConnection[]> {
        const repo = new McpCatalogRepository(getPool());
        const own = await repo.getOwnedServers(userId, serverIds);
        const errors = await repo.getLatestConnectErrors(userId, own.map((s) => s.id));
        const sv = getLifecycleSupervisor();
        return own.map((s): McpServerConnection => {
            const base = { id: s.id, name: s.name };
            const live = sv?.getUserClient(userId, s.id)?.getStatus();
            if (live?.status === 'connected') return { ...base, state: 'connected', toolCount: live.toolCount };
            if (connecting.has(connectingKey(userId, s.id))) return { ...base, state: 'connecting' };
            if (s.status !== 'active' || !s.enabled) return { ...base, state: 'disabled', managePath: MCP_SETTINGS_PATH };
            const failure = parseConnectError(errors.get(s.id)?.message);
            if (!failure) return { ...base, state: 'off' };
            const text = failureTextFor({ id: userId, role }, { user_id: userId, visibility: s.visibility }, failure);
            return failure.code === 'auth_required'
                ? { ...base, state: 'needs_sign_in', signInPath: `/api/mcp/servers/${encodeURIComponent(s.id)}/oauth/start` }
                : { ...base, state: 'failed', errorCode: failure.code, ...(text !== null && { error: text }) };
        });
    },

    async locateServers(userId: string, names: readonly string[]) {
        return new McpServerNameRepository(getPool()).locate(userId, names);
    },

    async disposeServers(_userId: string, serverIds: readonly string[]): Promise<void> {
        // 서버별 캐시 볼륨 — 그 서버만 쓰고, 지우지 않으면 주인 없이 남는다
        for (const id of serverIds) await removeSandboxCacheVolume(id).catch((e) => logger.warn(`disposeServers: ${id} 캐시 볼륨 정리 실패`, e));
        // 동봉 파일을 펼친 폴더 — DB 행은 서버와 함께 지워졌다
        for (const id of serverIds) await removeServerBundle(id).catch((e) => logger.warn(`disposeServers: ${id} 동봉 파일 폴더 정리 실패`, e));
    },

    bundledServerSupport() {
        const cfg = defaultSandboxConfig();
        return cfg.enabled && cfg.dockerPath ? { supported: true as const } : { supported: false as const, reason: MCP_SANDBOX_REQUIRED_MESSAGE };
    },

    /** listen 완료 후 1회 — 사용자 MCP 풀 supervisor 기동(멱등). */
    async onServerReady(): Promise<void> {
        const { startMcpLifecycleSupervisor } = await import('./runtime-boot');
        await startMcpLifecycleSupervisor();
    },

    /** 종료 신호 직후 — 이후 끊긴 서버는 크래시가 아니라 stopped, 새 연결·재연결은 걸지 않는다(shutdown-state) */
    beginShutdown(): void {
        beginMcpShutdown();
        logger.info('종료 시작 — 이후 MCP 서버 끊김은 크래시로 세지 않고 다시 띄우지 않는다');
    },

    async shutdown(): Promise<void> {
        const { stopMcpIdleSweep } = await import('./runtime-boot');
        stopMcpIdleSweep();
        try {
            await getUnifiedMCPClient().getServerRegistry().disconnectAll();
        } catch (e) { logger.warn('외부 MCP 서버 연결 해제 실패', e); }
        const sv = getLifecycleSupervisor();
        if (sv) {
            try { await sv.shutdownAll(); } catch (e) { logger.warn('사용자 MCP 풀 정리 실패', e); }
        }
    },
};
