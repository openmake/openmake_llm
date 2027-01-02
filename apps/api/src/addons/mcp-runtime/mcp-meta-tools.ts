/**
 * MCP 진행적 공개(progressive disclosure) 메타 도구 — 하이브리드 정책 B.
 *
 * 자동 노출(getAllowedTools)은 cap 으로 도구 수를 제한하므로, 다(多)서버 사용자는 특정
 * 서버의 도구가 cap 밖으로 밀릴 수 있다. 이 메타 도구 2개로 LLM 이 on-demand 로 임의
 * 서버의 도구를 발견(mcp_list_tools)하고 호출(mcp_call)할 수 있게 한다 — 함수 스키마
 * 슬롯 1~2개만 쓰면서 무제한 서버 도구에 접근. MCP_PROGRESSIVE_DISCLOSURE_ENABLED 게이트.
 *
 * 의존(unified-client/user-pool)은 순환 import 회피를 위해 핸들러 내부 dynamic import.
 */
import type { MCPToolDefinition, MCPToolHandler, MCPToolResult } from '../../tool-contract/types';
import { MCP_NAMESPACE_SEPARATOR } from '../../tool-contract/types';
import { MCP_TOOL_LISTING } from '../../config/mcp-tool-listing';
import { TOOL_NAME_SUGGEST } from '../../config/tool-name-suggest';
import { ServerStillStartingError } from './pool-wait';
import { releaseClock } from './release-clock';
import type { ToolRouter } from './tool-router';
import { ambiguousServerMessage, findCallServer, noOwnServerMessage, pickServerName } from './server-name';
import { formatToolDetail, formatToolListing, missingArgsHint, type ListedTool } from './tool-listing';

export const MCP_META_TOOL_NAMES = ['mcp_list_tools', 'mcp_call'] as const;
/** resources/prompts 메타 도구(F13.2) — 상시 노출이 아니라 의도 턴(MCP_RESOURCE_INTENT_PATTERNS)에만. */
export const MCP_RESOURCE_META_TOOL_NAMES = ['mcp_list_resources', 'mcp_read_resource', 'mcp_get_prompt'] as const;

/** 서버 도구의 서버 이름(`서버::도구` 의 앞부분) — 서버 도구가 아니면 null */
export const serverOfToolName = (name: string): string | null => {
    const i = name.indexOf(MCP_NAMESPACE_SEPARATOR);
    return i > 0 ? name.slice(0, i) : null;
};

function text(t: string): MCPToolResult {
    return { content: [{ type: 'text', text: t }] };
}

/**
 * 승인을 거치지 않은 mcp_call 이 부를 안쪽 도구의 이름 — 아는 이름이면 그대로, 별칭으로 이어지면 이어진 이름, 없는 도구면 undefined.
 * 승인을 거친 호출은 쓰지 않는다: 댄 서버 안에서만 도구를 찾으므로 별칭으로 다른 서버에 이어지지 않는다(아래 mcp_call 의 find).
 */
export async function mcpCallToolName(router: Pick<ToolRouter, 'knownToolNames' | 'resolveToolName'>, userId: string, namespaced: string): Promise<string | undefined> {
    return (await router.knownToolNames(userId)).includes(namespaced) ? namespaced : router.resolveToolName(namespaced, userId);
}

/** mcp_call 의 서버·도구 이름 인자 — 문자열이 아니면 빈 글 */
export function mcpCallNames(args: Record<string, unknown>): { server: string; tool: string } {
    const read = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
    return { server: read(args.server), tool: read(args.tool) };
}

/**
 * 사용자 풀 서버의 도구 원본 이름 전체 — 실행 경로(collectUserPoolTools)와 같은 기준이라 카탈로그 tool_allowlist 로
 * 자동 노출에서 뺀 도구도 들어간다(mcp_call 로는 부를 수 있다).
 */
async function userServerToolNames(userId: string, displayName: string): Promise<string[]> {
    const { collectUserPoolTools } = await import('./user-pool-tools');
    const { getUserMCPPool } = await import('./user-pool');
    return collectUserPoolTools(getUserMCPPool(), userId)
        .filter(e => e.displayName === displayName)
        .map(e => e.originalToolName);
}

const failed = (t: string): MCPToolResult => ({ ...text(t), isError: true });

/** 서버 하나의 조회 결과 — tool 을 주면 그 도구의 전체 스키마, 아니면 상한 안에 들어가는 목록(query 로 좁힌다) */
async function toolListing(displayName: string, tools: readonly ListedTool[], args: Record<string, unknown>): Promise<MCPToolResult> {
    const read = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');
    const prefix = `${displayName}${MCP_NAMESPACE_SEPARATOR}`;
    const asked = read(args.tool);
    if (!asked) return text(formatToolListing(displayName, tools, read(args.query)));
    // 원래 이름에 `서버::` 가 든 도구가 있으면 그것이 먼저다 — mcp_call 이 부르는 도구와 같아야 한다. 없을 때만 붙여 적은 서버 이름을 뗀다.
    const named = (n: string): ListedTool | undefined => tools.find((t) => t.tool === n);
    const name = !named(asked) && asked.startsWith(prefix) ? asked.slice(prefix.length) : asked;
    const found = named(name);
    if (found) return text(formatToolDetail(displayName, found));
    const { serverToolNotFoundMessage } = await import('../../runtime-ports/tool-runtime');
    return failed(serverToolNotFoundMessage(displayName, name, tools.map((t) => t.tool), TOOL_NAME_SUGGEST.maxServerToolsListed));
}

/**
 * 필수 인자가 빠진 채 실패한 호출이면 무엇이 빠졌는지와 그 도구의 입력을 결과 끝에 붙인다 — 서버의 오류만으로는 나머지 인자를 알 수 없다.
 * 부르기 전에 막지는 않는다(스키마보다 너그럽게 받는 서버가 있다). 정책 거절(denial)과 연결 끊김·시간 초과처럼 원인이 따로 있는 실패는
 * 인자 탓이 아니므로 그대로 둔다 — 안내를 붙이면 실패 분류까지 invalid_args 로 바뀐다.
 */
async function withMissingArgs(result: MCPToolResult, called: () => Promise<ListedTool | undefined>, args: Record<string, unknown>): Promise<MCPToolResult> {
    if (result.isError !== true || result.denial) return result;
    const { classifyToolError } = await import('../../runtime-ports/tool-runtime');
    const reason = result.content.map((c) => ('text' in c && typeof c.text === 'string' ? c.text : '')).join('\n');
    if (!MCP_TOOL_LISTING.ARG_HINT_CATEGORIES.includes(classifyToolError(reason).category)) return result;
    const t = await called();
    const hint = t && missingArgsHint(t, args);
    return hint ? { ...result, content: [...result.content, { type: 'text', text: hint }] } : result;
}

const mcpListToolsTool: MCPToolDefinition = {
    tool: {
        name: 'mcp_list_tools',
        description: '설치한 MCP 서버의 도구 목록을 조회합니다. 쓰고 싶은 서버 도구가 현재 노출 목록에 없을 때, server 이름으로 그 서버의 도구(이름·인자·설명)를 받은 뒤 mcp_call 로 호출하세요. 도구가 많은 서버는 줄여서 보여 주니, 한 도구의 전체 입력 스키마는 tool 로, 필요한 도구 찾기는 query 로 조회하세요. server 를 비우면 설치된 서버 이름 목록만 반환합니다.',
        inputSchema: {
            type: 'object',
            properties: {
                server: { type: 'string', description: '조회할 MCP 서버 이름(displayName). 비우면 서버 목록 반환.' },
                tool: { type: 'string', description: '전체 입력 스키마를 볼 도구 이름 하나(선택)' },
                query: { type: 'string', description: '도구 이름·설명에서 찾을 낱말(선택)' },
            },
            required: [],
        },
    },
    handler: async (args, context): Promise<MCPToolResult> => {
        const userId = context?.userId != null ? String(context.userId) : undefined;
        if (!userId || userId === 'guest') return text('로그인 사용자만 MCP 서버 도구를 조회할 수 있습니다.');
        const { getUnifiedMCPClient } = await import('./unified-client');
        const router = getUnifiedMCPClient().getToolRouter();
        const groups = router.getUserPoolToolGroups(userId);
        // 전역 서버(관리자가 모두에게 붙인 것)도 함께 본다 — 같은 이름은 사용자가 설치한 쪽이 이긴다(실행 경로와 같은 순서).
        const globals = router.getGlobalToolGroups().filter(x => !groups.some(u => u.displayName === x.displayName));
        // "없습니다"만 반환하면 모델이 "검색/도구 불가 환경"으로 오일반화해 내장 도구까지
        // 안 쓰는 환각을 확증시킨다(2026-07-17 Discord 사례) — 내장 도구 가용을 함께 명시.
        //
        // 빈 그룹은 "미설치"와 "이번 실행에서 풀이 아직 안 채워짐"을 구분하지 못한다. 후자를
        // 미설치로 단정하자 모델이 설치돼 있는 서버를 두고 작업을 포기했다. DB 기준 설치 여부를
        // 확인해 두 경우를 다르게 안내한다. 조회 실패는 기존 문구로 폴백(graceful).
        if (groups.length === 0 && globals.length === 0) {
            let installed: string[] = [];
            try {
                const { McpCatalogRepository } = await import('./data/mcp-catalog-repository');
                const { getUnifiedDatabase } = await import('../../data/models/unified-database');
                const rows = await new McpCatalogRepository(getUnifiedDatabase().getPool()).listUserServers(userId);
                installed = rows.filter(r => r.enabled).map(r => r.name);
            } catch { /* 조회 실패 — 아래 기본 문구 */ }

            if (installed.length > 0) {
                return text(
                    `설치된 MCP 서버(${installed.join(', ')})가 이번 실행에서 아직 준비되지 않았습니다. `
                    + '미설치가 아니므로 "서버가 없다"고 단정하지 마세요. 현재 도구 목록에 해당 서버 도구가 '
                    + '보이면 그대로 호출하고, 보이지 않으면 잠시 후 다시 이 도구로 확인하거나 내장 도구로 진행하세요.',
                );
            }
            return text(
                '설치된 외부 MCP 서버가 없습니다. 단, 기본 내장 도구(현재 도구 목록의 web_search 등)는 '
                + 'MCP 설치와 무관하게 지금 바로 사용할 수 있습니다. 웹 검색이 필요하면 web_search 도구를 직접 호출하세요.',
            );
        }

        const server = typeof args.server === 'string' ? args.server.trim() : '';
        const names = [...groups, ...globals].map(x => x.displayName).join(', ');
        if (!server) return text('설치된 MCP 서버: ' + names);

        const g = findCallServer(router, userId, server);
        if (g && 'ambiguous' in g) return text(ambiguousServerMessage(server, g.ambiguous));
        if (g?.globalGroup) return toolListing(g.displayName, g.globalGroup.tools, args);
        if (!g) return text(`서버 '${server}' 를 찾을 수 없습니다. 설치된 서버: ${names}`);

        const { collectUserPoolTools } = await import('./user-pool-tools');
        const { getUserMCPPool } = await import('./user-pool');
        const detail = collectUserPoolTools(getUserMCPPool(), userId)
            .filter(e => e.displayName === g.displayName)
            .map(e => ({ tool: e.originalToolName, description: e.tool.description, inputSchema: e.tool.inputSchema }));
        return toolListing(g.displayName, detail, args);
    },
};

/**
 * 실제로 부른 도구(`서버::도구`)의 이름과 입력 스키마 — 실행 경로와 같이 사용자 풀을 먼저, 그다음 전역 서버를 본다. 모르면 undefined.
 * 별칭이나 같은 이름의 전역 서버로 이어진 호출이 있으므로 모델이 댄 서버가 아니라 부른 이름 전체로 찾는다.
 */
async function calledTool(router: ToolRouter, userId: string, target: string): Promise<ListedTool | undefined> {
    const { collectUserPoolTools } = await import('./user-pool-tools');
    const { getUserMCPPool } = await import('./user-pool');
    const own = collectUserPoolTools(getUserMCPPool(), userId).find((e) => e.tool.name === target);
    if (own) return { tool: own.originalToolName, description: own.tool.description, inputSchema: own.tool.inputSchema };
    return router.getGlobalToolGroups()
        .flatMap((g) => g.tools.map((t) => ({ name: `${g.displayName}${MCP_NAMESPACE_SEPARATOR}${t.tool}`, t })))
        .find((x) => x.name === target)?.t;
}

const mcpCallTool: MCPToolDefinition = {
    tool: {
        name: 'mcp_call',
        description: '설치한 MCP 서버의 도구를 이름으로 호출합니다. 현재 노출 목록에 없는 서버 도구를 쓸 때 사용하세요(먼저 mcp_list_tools 로 server·tool·인자 스키마 확인). server=서버 displayName, tool=도구 원본 이름, args=그 도구의 입력 객체.',
        inputSchema: {
            type: 'object',
            properties: {
                server: { type: 'string', description: 'MCP 서버 이름(displayName)' },
                tool: { type: 'string', description: '호출할 도구 이름(원본 이름)' },
                args: { type: 'object', description: '도구 입력 인자 객체' },
            },
            required: ['server', 'tool'],
        },
    },
    handler: async (args, context, opts): Promise<MCPToolResult> => {
        const userId = context?.userId != null ? String(context.userId) : undefined;
        if (!context || !userId || userId === 'guest') return text('로그인 사용자만 MCP 도구를 호출할 수 있습니다.');
        const { server, tool } = mcpCallNames(args);
        if (!server || !tool) return text('server 와 tool 이 필요합니다.');
        const toolArgs = (args.args && typeof args.args === 'object') ? args.args as Record<string, unknown> : {};

        const { getUnifiedMCPClient } = await import('./unified-client');
        const router = getUnifiedMCPClient().getToolRouter();
        // 승인 때 서버를 정했으면 그 이름만 본다. 승인을 거친 호출은 풀에 없는 내 서버까지 판정과 같은 규칙으로 찾는다 — 띄우고 확인하는 것은 실행이 맡는다(ToolRouter.execute).
        const judged = opts?.target?.toolName;
        const bind = !!opts?.bindServer && !opts.target;
        const named = (judged && serverOfToolName(judged)) || server;
        const g = opts?.target || bind
            ? await (await import('./own-server')).findStoredCallServer(router, userId, named)
            : findCallServer(router, userId, named);
        if (!g) return text(`서버 '${server}' 를 찾을 수 없습니다.`);
        if ('ambiguous' in g) return { ...text(ambiguousServerMessage(server, g.ambiguous)), isError: true };

        // 네임스페이스 이름으로 재구성 → executeTool 의 해석 경로 재사용(사용자 풀 우선, 없으면 전역).
        // 바깥 실행의 중단 신호를 그대로 넘긴다(#1474) — 이미 중단됐으면 디스패처가 외부 호출을 시작하지 않는다.
        const { globalGroup, resting } = g;
        // 승인 때 정하지 못한 호출은 내 서버로만 간다 — 그 사이 생긴 전역 서버에는 보내지 않는다(ToolRouter.execute 와 같은 규칙).
        if (bind && globalGroup?.tools.some(t => t.tool === tool)) return { ...text(noOwnServerMessage(server)), isError: true };
        const namespaced = `${g.displayName}${MCP_NAMESPACE_SEPARATOR}${tool}`;

        // 서버는 있는데 그 도구가 없으면 실행기·인자 검사 전에 그 서버의 도구 이름을 돌려준다(2026-12-19).
        // 종전에는 인자 차단이 먼저 나와 모델이 원인을 잘못 읽었고, 비슷한 이름이 없는 오답(execute_command ↔ start_process)
        // 에는 후보도 붙지 않았다. 실행 경로가 아는 이름(사용자 풀·전역)이거나 별칭으로 이어지는 이름은 없는 것으로 치지 않는다.
        // 이름을 대신 고르지 않는다(자동 치환 금지 — 목록만).
        // 보안 실행기와 안내 문구는 Base 포트(runtime-ports/tool-runtime)로 받는다(add-on → Base 내부 import 를 늘리지 않는다).
        const { executeToolSecurely, serverToolNotFoundMessage } = await import('../../runtime-ports/tool-runtime');
        // 별칭으로 이어지면 이어진 이름으로 검사·감사하고 그 이름을 부른다(직접 호출과 같다). 승인을 판정할 때 이미 정했으면 그 이름만 쓴다.
        const find = async (): Promise<string | undefined> => {
            if (judged !== undefined) return resting || (await router.knownToolNames(userId)).includes(judged) ? judged : undefined;
            // 승인을 거친 호출은 댄 서버의 도구만 본다 — 같은 이름의 전역 서버나 별칭으로 이어지는 다른 서버(내 것이든 전역이든)로 넘어가지 않는다.
            if (bind && globalGroup) return undefined;
            if (bind) return resting || (await userServerToolNames(userId, g.displayName)).includes(tool) ? namespaced : undefined;
            return mcpCallToolName(router, userId, namespaced);
        };
        const target = await find();
        if (!target) {
            const names = globalGroup
                ? globalGroup.tools.map(t => t.tool)
                : await userServerToolNames(userId, g.displayName);
            return {
                content: [{ type: 'text', text: serverToolNotFoundMessage(g.displayName, tool, names, TOOL_NAME_SUGGEST.maxServerToolsListed) }],
                isError: true,
            };
        }

        // 바깥 mcp_call 의 보안 검사는 args 객체 안을 보지 않는다 — 안쪽 도구도 Base 보안 실행기(경로 샌드박스·
        // 인자 검사·감사)를 거치고, 중첩 인자까지 검사한다(E6). 차단은 isError + security.tool_args_blocked.
        // 경로 인자를 그대로 넘길지와 부르기 직전의 서버 확인은 직접 호출과 같은 규칙이다(ToolRouter.boundCall).
        const { exec, pathArgsAsIs } = router.boundCall(target, toolArgs, context, opts);
        const result = await executeToolSecurely(exec, target, toolArgs, context, { deepArgScan: true, pathArgsAsIs });
        return withMissingArgs(result, () => calledTool(router, userId, target), toolArgs);
    },
};

/**
 * 리소스·프롬프트를 읽을 내 서버의 연결. 못 고르면 그 까닭을 적은 결과, 맞는 서버가 없으면 undefined.
 * 승인을 거친 호출은 승인 때 정한 서버(id)에만 간다 — 떠 있지 않으면 띄운다. 그때 정하지 못했으면 지금 내 서버 하나를 정한다(mcp_call 과 같은 규칙).
 */
async function resolveUserClient(userId: string, server: string, opts?: Parameters<MCPToolHandler>[2]) {
    const since = releaseClock.now(); // 갈 서버를 찾는 사이 해제하면 띄우지 않는다
    const { getUnifiedMCPClient } = await import('./unified-client');
    const { collectUserPoolTools } = await import('./user-pool-tools');
    const { getUserMCPPool } = await import('./user-pool');
    const pool = getUserMCPPool();
    const router = getUnifiedMCPClient().getToolRouter();
    if (opts?.target || opts?.bindServer) {
        const own = opts.target ? { id: opts.target.serverId } : await (await import('./own-server')).findOwnServer(router, userId, server);
        if (!own) return failed(noOwnServerMessage(server));
        if ('ambiguous' in own) return failed(ambiguousServerMessage(server, own.ambiguous));
        const connected = () => { const c = pool.get(userId, own.id); return c?.getStatus().status === 'connected' ? c : undefined; };
        if (!connected()) {
            const dead = pool.get(userId, own.id);
            if (dead) await pool.remove(userId, own.id, dead);
            const wait = await router.ensureUserPool(userId, 'tool-call', since, opts.signal);
            if (wait === 'expired' && !connected()) return failed(new ServerStillStartingError(server).message);
        }
        const client = opts.signal?.aborted ? undefined : connected();
        return client ?? failed(`서버가 연결되지 않아 도구를 실행하지 않았습니다: '${server}' — 같은 인자로 다시 호출하세요.`);
    }
    const groups = router.getUserPoolToolGroups(userId).map((x) => x.displayName);
    const clients = [...pool.forUser(userId)].map(([, client]) => client);
    const picked = pickServerName([...groups, ...clients.map((c) => c.getStatus().serverName)], server);
    if (!picked) return undefined;
    if ('ambiguous' in picked) return failed(ambiguousServerMessage(server, picked.ambiguous));
    const entry = collectUserPoolTools(pool, userId).find((e) => e.displayName === picked.name);
    return (entry && pool.get(userId, entry.serverId)) ?? clients.find((c) => c.getStatus().serverName === picked.name);
}

function requireUser(context: { userId?: unknown } | undefined): string | MCPToolResult {
    const userId = context?.userId != null ? String(context.userId) : undefined;
    if (!userId || userId === 'guest') return text('로그인 사용자만 MCP 서버 리소스·프롬프트를 조회할 수 있습니다.');
    return userId;
}

const serverProp = { server: { type: 'string', description: 'MCP 서버 이름(displayName) — mcp_list_tools 로 확인' } };

const mcpListResourcesTool: MCPToolDefinition = {
    tool: {
        name: 'mcp_list_resources',
        description: '설치한 MCP 서버가 제공하는 리소스(파일·문서·데이터 URI) 목록을 조회합니다. 서버가 resources 기능을 광고하지 않으면 오류 텍스트를 돌려줍니다. 읽기는 mcp_read_resource.',
        inputSchema: { type: 'object', properties: { ...serverProp }, required: ['server'] },
    },
    handler: async (args, context, opts): Promise<MCPToolResult> => {
        const u = requireUser(context); if (typeof u !== 'string') return u;
        const server = typeof args.server === 'string' ? args.server.trim() : '';
        const client = server ? await resolveUserClient(u, server, opts) : undefined;
        if (!client) return text(`서버 '${server}' 를 찾을 수 없습니다.`);
        if ('content' in client) return client;
        const { listResources } = await import('./external-resources');
        return listResources(client);
    },
};

const mcpReadResourceTool: MCPToolDefinition = {
    tool: {
        name: 'mcp_read_resource',
        description: 'MCP 서버 리소스를 uri 로 읽습니다(mcp_list_resources 의 uri). 텍스트는 그대로, 바이너리는 크기만 알려줍니다.',
        inputSchema: { type: 'object', properties: { ...serverProp, uri: { type: 'string', description: '리소스 URI' } }, required: ['server', 'uri'] },
    },
    handler: async (args, context, opts): Promise<MCPToolResult> => {
        const u = requireUser(context); if (typeof u !== 'string') return u;
        const server = typeof args.server === 'string' ? args.server.trim() : '';
        const uri = typeof args.uri === 'string' ? args.uri.trim() : '';
        if (!uri) return text('uri 가 필요합니다.');
        const client = server ? await resolveUserClient(u, server, opts) : undefined;
        if (!client) return text(`서버 '${server}' 를 찾을 수 없습니다.`);
        if ('content' in client) return client;
        const { readResource } = await import('./external-resources');
        return readResource(client, uri);
    },
};

const mcpGetPromptTool: MCPToolDefinition = {
    tool: {
        name: 'mcp_get_prompt',
        description: 'MCP 서버가 제공하는 프롬프트 템플릿을 가져옵니다. name 을 비우면 프롬프트 목록을 돌려주고, name 과 arguments 를 주면 렌더된 메시지를 돌려줍니다.',
        inputSchema: {
            type: 'object',
            properties: { ...serverProp, name: { type: 'string', description: '프롬프트 이름(비우면 목록)' }, arguments: { type: 'object', description: '프롬프트 인자(문자열 값)' } },
            required: ['server'],
        },
    },
    handler: async (args, context, opts): Promise<MCPToolResult> => {
        const u = requireUser(context); if (typeof u !== 'string') return u;
        const server = typeof args.server === 'string' ? args.server.trim() : '';
        const client = server ? await resolveUserClient(u, server, opts) : undefined;
        if (!client) return text(`서버 '${server}' 를 찾을 수 없습니다.`);
        if ('content' in client) return client;
        const { listPrompts, getPrompt } = await import('./external-resources');
        const name = typeof args.name === 'string' ? args.name.trim() : '';
        if (!name) return listPrompts(client);
        const raw = args.arguments && typeof args.arguments === 'object' ? args.arguments as Record<string, unknown> : {};
        const strArgs = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
        return getPrompt(client, name, strArgs);
    },
};

export const mcpMetaTools: MCPToolDefinition[] = [mcpListToolsTool, mcpCallTool, mcpListResourcesTool, mcpReadResourceTool, mcpGetPromptTool];
