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
import type { MCPToolDefinition, MCPToolResult } from '../../tool-contract/types';
import { MCP_NAMESPACE_SEPARATOR } from '../../tool-contract/types';
import { TOOL_NAME_SUGGEST } from '../../config/tool-name-suggest';
import type { ToolRouter } from './tool-router';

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

/** mcp- / mcp_ prefix 무시 + 소문자 정규화 (displayName 매칭). */
function norm(s: string): string {
    return s.toLowerCase().replace(/^mcp[-_]/, '');
}

/** 모델이 적은 서버 이름과 displayName 이 같은 서버를 가리키는가. */
export function sameServer(displayName: string, server: string): boolean {
    return norm(displayName) === norm(server) || displayName.toLowerCase() === server.toLowerCase();
}

/**
 * mcp_call 의 `server`·`tool` 인자가 가리키는 서버와 실행할 이름(`서버::도구`) — 사용자가 설치한 서버가 먼저, 없으면 전역 서버.
 * 승인 판정(runtime.resolveCallServer)과 실행(아래 mcp_call)이 같은 규칙을 쓴다. 서버를 못 찾으면 null.
 */
export function mcpCallTarget(router: Pick<ToolRouter, 'getUserPoolToolGroups' | 'getGlobalToolGroups'>, userId: string, server: string, tool: string) {
    const userGroup = router.getUserPoolToolGroups(userId).find(x => sameServer(x.displayName, server));
    const globalGroup = userGroup ? undefined : router.getGlobalToolGroups().find(x => sameServer(x.displayName, server));
    const g = userGroup ?? globalGroup;
    return g ? { displayName: g.displayName, globalGroup, namespaced: `${g.displayName}${MCP_NAMESPACE_SEPARATOR}${tool}` } : null;
}

/**
 * 승인을 거치지 않은 mcp_call 이 부를 안쪽 도구의 이름 — 아는 이름이면 그대로, 별칭으로 이어지면 이어진 이름, 없는 도구면 undefined.
 * 승인을 거친 호출은 쓰지 않는다: 댄 서버 안에서만 도구를 찾으므로 별칭으로 다른 서버에 이어지지 않는다(아래 mcp_call 의 find).
 */
async function mcpCallToolName(router: Pick<ToolRouter, 'knownToolNames' | 'resolveToolName'>, userId: string, namespaced: string): Promise<string | undefined> {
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

function toolListing(displayName: string, detail: unknown): MCPToolResult {
    return text(
        `'${displayName}' 서버 도구 — mcp_call 로 호출 시 server="${displayName}", tool=아래 이름, args=그 도구 입력:\n` +
        JSON.stringify(detail, null, 2),
    );
}

const mcpListToolsTool: MCPToolDefinition = {
    tool: {
        name: 'mcp_list_tools',
        description: '설치한 MCP 서버의 도구 목록을 조회합니다. 쓰고 싶은 서버 도구가 현재 노출 목록에 없을 때, server 이름으로 그 서버의 전체 도구(이름·설명·입력 스키마)를 받은 뒤 mcp_call 로 호출하세요. server 를 비우면 설치된 서버 이름 목록만 반환합니다.',
        inputSchema: {
            type: 'object',
            properties: {
                server: { type: 'string', description: '조회할 MCP 서버 이름(displayName). 비우면 서버 목록 반환.' },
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
        const globals = router.getGlobalToolGroups().filter(x => !groups.some(u => sameServer(u.displayName, x.displayName)));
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

        const g = groups.find(x => sameServer(x.displayName, server));
        const global = g ? undefined : globals.find(x => sameServer(x.displayName, server));
        if (global) return toolListing(global.displayName, global.tools);
        if (!g) return text(`서버 '${server}' 를 찾을 수 없습니다. 설치된 서버: ${names}`);

        const { collectUserPoolTools } = await import('./user-pool-tools');
        const { getUserMCPPool } = await import('./user-pool');
        const detail = collectUserPoolTools(getUserMCPPool(), userId)
            .filter(e => e.displayName === g.displayName)
            .map(e => ({ tool: e.originalToolName, description: e.tool.description, inputSchema: e.tool.inputSchema }));
        return toolListing(g.displayName, detail);
    },
};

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
        const known = mcpCallTarget(router, userId, server, tool);
        // 승인 때 서버를 정하지 못한 호출 — 풀에 없는 내 서버도 같은 이름의 전역 서버보다 먼저다. 띄우고 확인하는 것은 실행이 맡는다(ToolRouter.execute).
        const bind = !!opts?.bindServer && !opts.target;
        const resting = bind && (!known || known.globalGroup)
            ? (await (await import('./own-server')).ownServersNamed(userId, (n) => sameServer(n, server)))[0] : undefined;
        const g = resting ? { displayName: resting.name, globalGroup: undefined, namespaced: `${resting.name}${MCP_NAMESPACE_SEPARATOR}${tool}` } : known;
        if (!g) return text(`서버 '${server}' 를 찾을 수 없습니다.`);

        // 네임스페이스 이름으로 재구성 → executeTool 의 해석 경로 재사용(사용자 풀 우선, 없으면 전역).
        // 바깥 실행의 중단 신호를 그대로 넘긴다(#1474) — 이미 중단됐으면 디스패처가 외부 호출을 시작하지 않는다.
        const { namespaced, globalGroup } = g;

        // 서버는 있는데 그 도구가 없으면 실행기·인자 검사 전에 그 서버의 도구 이름을 돌려준다(2026-12-19).
        // 종전에는 인자 차단이 먼저 나와 모델이 원인을 잘못 읽었고, 비슷한 이름이 없는 오답(execute_command ↔ start_process)
        // 에는 후보도 붙지 않았다. 실행 경로가 아는 이름(사용자 풀·전역)이거나 별칭으로 이어지는 이름은 없는 것으로 치지 않는다.
        // 이름을 대신 고르지 않는다(자동 치환 금지 — 목록만).
        // 보안 실행기와 안내 문구는 Base 포트(runtime-ports/tool-runtime)로 받는다(add-on → Base 내부 import 를 늘리지 않는다).
        const { executeToolSecurely, serverToolNotFoundMessage } = await import('../../runtime-ports/tool-runtime');
        // 별칭으로 이어지면 이어진 이름으로 검사·감사하고 그 이름을 부른다(직접 호출과 같다). 승인을 판정할 때 이미 정했으면 그 이름만 쓴다.
        const judged = opts?.target?.toolName;
        const find = async (): Promise<string | undefined> => {
            if (judged !== undefined) return (await router.knownToolNames(userId)).includes(judged) ? judged : undefined;
            // 승인을 거친 호출은 댄 서버의 도구만 본다 — 같은 이름의 전역 서버나 별칭으로 이어지는 다른 서버(내 것이든 전역이든)로 넘어가지 않는다.
            if (bind && globalGroup) return globalGroup.tools.some(t => t.tool === tool) ? namespaced : undefined;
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
        return executeToolSecurely(exec, target, toolArgs, context, { deepArgScan: true, pathArgsAsIs });
    },
};

/** displayName → 사용자 풀 클라이언트. 도구가 0개인 서버는 그룹에 없으므로 서버 이름으로도 찾는다. */
async function resolveUserClient(userId: string, server: string) {
    const { getUnifiedMCPClient } = await import('./unified-client');
    const { collectUserPoolTools } = await import('./user-pool-tools');
    const { getUserMCPPool } = await import('./user-pool');
    const pool = getUserMCPPool();
    const match = (n: string) => norm(n) === norm(server) || n.toLowerCase() === server.toLowerCase();
    const g = getUnifiedMCPClient().getToolRouter().getUserPoolToolGroups(userId).find((x) => match(x.displayName));
    if (g) {
        const entry = collectUserPoolTools(pool, userId).find((e) => e.displayName === g.displayName);
        const client = entry ? pool.get(userId, entry.serverId) : undefined;
        if (client) return client;
    }
    for (const [, client] of pool.forUser(userId)) if (match(client.getStatus().serverName)) return client;
    return undefined;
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
    handler: async (args, context): Promise<MCPToolResult> => {
        const u = requireUser(context); if (typeof u !== 'string') return u;
        const server = typeof args.server === 'string' ? args.server.trim() : '';
        const client = server ? await resolveUserClient(u, server) : undefined;
        if (!client) return text(`서버 '${server}' 를 찾을 수 없습니다.`);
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
    handler: async (args, context): Promise<MCPToolResult> => {
        const u = requireUser(context); if (typeof u !== 'string') return u;
        const server = typeof args.server === 'string' ? args.server.trim() : '';
        const uri = typeof args.uri === 'string' ? args.uri.trim() : '';
        if (!uri) return text('uri 가 필요합니다.');
        const client = server ? await resolveUserClient(u, server) : undefined;
        if (!client) return text(`서버 '${server}' 를 찾을 수 없습니다.`);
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
    handler: async (args, context): Promise<MCPToolResult> => {
        const u = requireUser(context); if (typeof u !== 'string') return u;
        const server = typeof args.server === 'string' ? args.server.trim() : '';
        const client = server ? await resolveUserClient(u, server) : undefined;
        if (!client) return text(`서버 '${server}' 를 찾을 수 없습니다.`);
        const { listPrompts, getPrompt } = await import('./external-resources');
        const name = typeof args.name === 'string' ? args.name.trim() : '';
        if (!name) return listPrompts(client);
        const raw = args.arguments && typeof args.arguments === 'object' ? args.arguments as Record<string, unknown> : {};
        const strArgs = Object.fromEntries(Object.entries(raw).map(([k, v]) => [k, typeof v === 'string' ? v : JSON.stringify(v)]));
        return getPrompt(client, name, strArgs);
    },
};

export const mcpMetaTools: MCPToolDefinition[] = [mcpListToolsTool, mcpCallTool, mcpListResourcesTool, mcpReadResourceTool, mcpGetPromptTool];
