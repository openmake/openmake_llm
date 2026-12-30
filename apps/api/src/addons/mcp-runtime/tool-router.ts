/**
 * ============================================================
 * ToolRouter - 통합 도구 레지스트리 및 라우터
 * ============================================================
 *
 * 내장 도구(builtInTools)와 외부 MCP 서버 도구를 하나의 인터페이스로 통합합니다.
 * 도구 이름의 네임스페이스(::)를 기반으로 내장/외부 도구를 자동 라우팅합니다.
 *
 * @module mcp/tool-router
 * @description
 * - 내장 도구와 외부 MCP 서버 도구의 통합 검색/실행
 * - '::' 네임스페이스 기반 외부 도구 라우팅 (예: "postgres::query")
 * - 외부 서버 도구의 동적 등록/해제
 *
 * @example
 * ```typescript
 * const router = new ToolRouter();
 * // 내장 도구 실행
 * const result = await router.executeTool('web_search', { query: 'hello' });
 * // 외부 도구 실행 (네임스페이스 기반 라우팅)
 * const extResult = await router.executeTool('postgres::query', { sql: 'SELECT 1' });
 * ```
 *
 * 라우팅 알고리즘:
 * 1. 도구 이름에 '::' 포함 여부 확인
 * 2. '::' 포함 → externalTools 맵에서 검색 → ExternalMCPClient로 원본 이름 호출
 * 3. '::' 미포함 → builtInTools 배열에서 검색 → 직접 handler 호출
 * 4. 양쪽 모두 미발견 → 에러 반환
 */

import type { MCPTool, MCPToolResult, ExternalToolEntry, UserContext } from '../../tool-contract/types';
import { dispatchTool, refusedBeforeCall, type ExternalToolDispatch, type ToolCallOptions } from '../../tool-contract/tool-dispatch';
import { looksLikeToolAlias, resolveToolNameAlias, type AliasServerMeta } from './tool-name-alias';
import { runWithToolMediaSink } from '../../utils/tool-media-sink';
import { chatMediaSinkFor } from './chat-media-sink';
import { MCP_NAMESPACE_SEPARATOR } from '../../tool-contract/types';
import type { MCPToolDefinition } from '../../tool-contract/types';
import { getBuiltInTools } from '../../tools/builtin-tools';
import { createLogger } from '../../utils/logger';
import { MCP_EXTERNAL_TOOL_LIMITS } from '../../config/timeouts';
import { inputAwareTimer } from './elicitation-bridge';
import { isConnectionDeathError } from '../../tool-contract/tool-error-classifier';
import { isToolCircuitOpen } from '../../tool-contract/tool-health';
import type { UserMCPPool } from './user-pool';
import type { ExternalMCPClient } from './external-client';
import { collectUserPoolTools } from './user-pool-tools';
import { serverOfToolName } from './mcp-meta-tools';
import { parallelBatch } from '../../workflow/graph-engine';
import { MCP_TOOL_REFRESH_CONCURRENCY } from '../../config/runtime-limits';

const logger = createLogger('ToolRouter');

/** 도구 결과의 텍스트 본문 — 오류 분류용 */
function resultText(result: MCPToolResult): string {
    return (result.content ?? []).map((c) => ('text' in c && typeof c.text === 'string' ? c.text : '')).join('\n');
}

/**
 * 외부 호출 마감(#1472) — 상위 중단과 마감을 한 신호로 묶어 하위 호출에 넘긴다. 마감이 나면 타임아웃으로 끝내면서
 * 하위 호출도 끊고(관찰자만 끝나고 부작용이 계속 도는 일이 없게), 성공·실패·중단 어느 경로든 타이머를 치운다.
 * arm 은 마감 타이머를 건다 — 전역 경로는 단순 setTimeout, 사용자 풀은 입력 대기 중 재무장(inputAwareTimer).
 */
async function callWithDeadline<T>(
    name: string,
    outer: AbortSignal | undefined,
    arm: (onTimeout: () => void) => { cancel(): void },
    call: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
    // 준비 대기(풀 보장·재기동) 동안 호출자가 끊었으면 부르지 않는다 — 디스패처가 호출자 신호로 aborted 로 분류한다.
    if (outer?.aborted) throw new Error(`외부 도구 호출이 중단되었습니다: ${name}`);
    const deadline = new AbortController();
    const signal = outer ? AbortSignal.any([outer, deadline.signal]) : deadline.signal;
    let timer: { cancel(): void } | undefined;
    const expired = new Promise<never>((_, reject) => {
        timer = arm(() => {
            const err = new Error(`외부 도구 타임아웃: ${name} (${MCP_EXTERNAL_TOOL_LIMITS.EXECUTION_TIMEOUT_MS}ms 초과)`);
            reject(err); // 먼저 — 하위 호출이 끊기며 내는 "aborted" 거부가 타임아웃 분류를 가리지 않게
            deadline.abort(err);
        });
    });
    try {
        return await Promise.race([call(signal), expired]);
    } finally {
        timer?.cancel();
    }
}

const plainTimer = (onTimeout: () => void): { cancel(): void } => {
    const t = setTimeout(onTimeout, MCP_EXTERNAL_TOOL_LIMITS.EXECUTION_TIMEOUT_MS);
    return { cancel: () => clearTimeout(t) };
};

/**
 * 외부 도구 실행기 함수 타입
 *
 * ExternalMCPClient.callTool을 래핑한 함수입니다.
 * ToolRouter가 외부 서버에 도구 실행을 위임할 때 사용합니다.
 *
 * @param name - 원본 도구 이름 (네임스페이스 제외)
 * @param args - 도구 실행 인자
 * @returns 도구 실행 결과
 */
type ExternalToolExecutor = (name: string, args: Record<string, unknown>, opts?: { signal?: AbortSignal }) => Promise<MCPToolResult>;

/**
 * 부르기 직전의 확인 — 승인·경로 인자를 판정한 서버(opts.target)로만 보내고, 경로 인자를 그대로 둔 호출은 사용자 폴더를 보지 않는
 * 곳에서 도는 서버로만 보낸다. 판정한 뒤 갈 곳이 바뀌었으면 부르지 않는다.
 */
function assertDestination(name: string, opts: ToolCallOptions | undefined, serverId: string, outsideHost: (() => boolean) | undefined): void {
    const moved = opts?.target !== undefined && opts.target.serverId !== serverId;
    if (moved || (opts?.pathArgsAsIs && outsideHost?.() !== true)) {
        throw new Error(`서버 연결이 바뀌어 도구를 실행하지 않았습니다: ${name} — 같은 인자로 다시 호출하세요.`);
    }
}

/**
 * LLM Function Calling 도구 형식 (OpenAI 호환)
 *
 * vLLM/LiteLLM 의 chat.completions.create({ tools }) 가 요구하는 형식입니다.
 * MCPTool 을 이 형식으로 변환하여 LLM 에 전달합니다.
 *
 * @interface LLMTool
 */
interface LLMTool {
    /** 도구 타입 (항상 'function') */
    type: 'function';
    /** 도구 함수 정의 */
    function: {
        /** 도구 이름 */
        name: string;
        /** 도구 설명 */
        description: string;
        /** 입력 파라미터 스키마 */
        parameters: {
            /** 스키마 타입 */
            type: string;
            /** 파라미터 속성 정의 */
            properties: Record<string, unknown>;
            /** 필수 파라미터 목록 */
            required?: string[];
        };
    };
}

/**
 * 불확실한 별칭 해석이 보장 뒤에도 그대로일 때, 같은 별칭의 풀 보장을 다시 하지 않는 간격.
 * 삭제된 서버처럼 영영 불확실한 경우 호출마다 연결을 기다리지 않게 한다.
 */
const ALIAS_UNCERTAIN_ENSURE_COOLDOWN_MS = 30_000;

/**
 * 통합 도구 레지스트리 및 라우터
 *
 * 내장 도구와 외부 MCP 서버 도구를 하나의 인터페이스로 통합합니다.
 * UnifiedMCPClient에서 인스턴스를 생성하여 사용합니다.
 *
 * @class ToolRouter
 */
export class ToolRouter implements ExternalToolDispatch {
    /** 외부 도구 레지스트리: namespacedName("서버명::도구명") → ExternalToolEntry */
    private externalTools: Map<string, ExternalToolEntry> = new Map();

    /** 외부 도구 실행기: serverId → ExternalToolExecutor 함수 */
    private externalExecutors: Map<string, ExternalToolExecutor> = new Map();

    /** 전역 서버가 지금 컨테이너 안이나 다른 장비에서 도는지 답하는 함수: serverId → 확인. 없으면 이 장비에서 도는 것으로 본다. */
    private externalOutsideHost: Map<string, () => boolean> = new Map();

    /**
     * 불확실한 별칭 해석 뒤에도 결과가 그대로였던 시각(사용자+별칭 단위).
     * 삭제된 서버처럼 계속 불확실한 경우 호출마다 풀 보장을 반복하지 않기 위한 기록이다.
     */
    private aliasUncertainAt: Map<string, number> = new Map();

    /** Phase 7: 사용자 풀 (lifecycle-supervisor 가 채운 ExternalMCPClient 인스턴스) */
    private readonly userPool?: UserMCPPool;

    /**
     * @param deps - optional 의존성. userPool 없으면 기존 (builtin + global external) 동작과 동일.
     */
    constructor(deps?: { userPool?: UserMCPPool }) {
        this.userPool = deps?.userPool;
    }

    /**
     * 모든 도구(내장+외부) MCPTool 목록 반환
     *
     * 내장 도구는 원본 이름, 외부 도구는 네임스페이스 적용된 이름을 사용합니다.
     * userContext 가 주어지고 userPool 이 주입돼 있으면, 해당 사용자의 풀 도구도
     * displayName::tool 네임스페이스로 함께 수집합니다 (제한 없이 전체 노출).
     *
     * @param userContext - optional. 있으면 userPool 도구도 포함.
     * @returns 전체 도구 목록 (MCPTool 배열)
     */
    async getAllTools(userContext?: { userId: string }): Promise<MCPTool[]> {
        const tools: MCPTool[] = [];

        // 내장 도구
        for (const def of getBuiltInTools()) {
            tools.push(def.tool);
        }

        // 외부 도구 (네임스페이스 적용된 이름 사용)
        for (const entry of this.externalTools.values()) {
            tools.push({
                ...entry.tool,
                name: entry.namespacedName,
            });
        }

        // Phase 7: 사용자 풀 도구 — userContext + userPool 둘 다 있을 때만
        if (userContext && this.userPool) {
            await this.refreshStaleUserTools(userContext.userId);
            const userEntries = collectUserPoolTools(this.userPool, userContext.userId);
            for (const entry of userEntries) tools.push(entry.tool);
        }

        // 서킷 차단 도구는 노출하지 않는다. 이 함수가 채팅·에이전트 작업·딥리서치의
        // 공통 소스이므로 필터가 여기 한 곳이면 전 경로에 적용된다(게이트 OFF 면 no-op).
        const open = tools.filter((t) => isToolCircuitOpen(t.name));
        if (open.length > 0) {
            logger.info(`[circuit] 노출 제외 ${open.length}개: ${open.map((t) => t.name).join(', ')}`);
            const blocked = new Set(open.map((t) => t.name));
            return tools.filter((t) => !blocked.has(t.name));
        }

        return tools;
    }

    /**
     * 사용자 풀 서버의 stale 도구 목록 재조회(F13.12) — listChanged 를 광고하지 않는 서버의 안전망.
     * 동시성 4, 실패는 warn(노출 자체를 막지 않는다).
     */
    private async refreshStaleUserTools(userId: string): Promise<void> {
        if (!this.userPool) return;
        const clients = [...this.userPool.forUser(userId)].map(([, c]) => c);
        if (clients.length === 0) return;
        await parallelBatch(clients, async (c: ExternalMCPClient) => c.refreshToolsIfStale(), { concurrency: MCP_TOOL_REFRESH_CONCURRENCY })
            .catch((e: unknown) => logger.warn(`stale 도구 재조회 실패 (무시): ${e instanceof Error ? e.message : e}`));
    }

    /**
     * 전역(visibility=global) 외부 서버를 서버별로 묶는다 — 도구는 원본 이름·설명·입력 스키마.
     * mcp_list_tools·mcp_call 이 사용자 풀과 함께 본다(사용자 풀만 보면 전역 서버를 "없다"고 답한다).
     */
    getGlobalToolGroups(): Array<{ displayName: string; tools: Array<{ tool: string; description: string; inputSchema: MCPTool['inputSchema'] }> }> {
        const byServer = new Map<string, ReturnType<ToolRouter['getGlobalToolGroups']>[number]>();
        for (const e of this.externalTools.values()) {
            const g = byServer.get(e.serverId) ?? { displayName: e.serverName, tools: [] };
            g.tools.push({ tool: e.originalName, description: e.tool.description, inputSchema: e.tool.inputSchema });
            byServer.set(e.serverId, g);
        }
        return [...byServer.values()];
    }

    /**
     * 사용자 풀(설치한 user MCP 서버) 도구의 네임스페이스 적용 이름 집합.
     * 채팅에서 "설치=기본 ON" 자동 노출 판별에 사용 (global 외부 도구는 제외).
     */
    /**
     * 사용자 풀 도구를 서버별로 그룹화 — displayName + 네임스페이스 도구이름 배열 + 도구
     * short name 배열. 채팅 자동 노출 선정(round-robin breadth + 의도 인식 depth)에 사용.
     * displayName/shortNames 는 사용자 메시지가 특정 서버를 언급했는지 매칭하는 데 쓴다.
     */
    getUserPoolToolGroups(userId: string): Array<{ displayName: string; tools: string[]; shortNames: string[] }> {
        if (!this.userPool) return [];
        // 카탈로그 tool_allowlist 는 **채팅 자동 노출 그룹에만** 적용 — 화이트리스트 밖 도구를
        // 여기서 제외해도 collectUserPoolTools 기반 실행 경로(REST 직접 실행·picker 명시
        // 활성화)는 전체 도구를 유지한다. 정렬은 allowlist 순서(첫 도구가 round-robin 대표).
        // 서버별로 모은 뒤 필터링 — allowlist 가 라이브 도구 이름과 하나도 매칭되지 않으면
        // (도구 rename·allowlist 오타) 서버가 그룹에서 통째로 소멸해 mcp_list_tools/mcp_call
        // 메타도구 해석까지 깨지므로, 그 경우 전체 노출로 폴백하고 경고를 남긴다.
        interface Grp { displayName: string; tools: string[]; shortNames: string[]; allowlist?: string[] }
        const byServer = new Map<string, Grp>();
        for (const e of collectUserPoolTools(this.userPool, userId)) {
            const g = byServer.get(e.serverId) ?? { displayName: e.displayName, tools: [], shortNames: [], allowlist: e.toolAllowlist };
            g.tools.push(e.tool.name);
            g.shortNames.push(e.originalToolName);
            byServer.set(e.serverId, g);
        }
        return [...byServer.values()].map(g => {
            const allow = g.allowlist;
            if (!allow?.length) return { displayName: g.displayName, tools: g.tools, shortNames: g.shortNames };
            const idx = g.shortNames
                .map((n, i) => ({ o: allow.indexOf(n), i }))
                .filter(x => x.o !== -1)
                .sort((a, b) => a.o - b.o || a.i - b.i)
                .map(x => x.i);
            if (idx.length === 0) {
                logger.warn(`tool_allowlist 0매칭 — 전체 노출 폴백: server=${g.displayName} allowlist=[${allow.join(',')}]`);
                return { displayName: g.displayName, tools: g.tools, shortNames: g.shortNames };
            }
            return {
                displayName: g.displayName,
                tools: idx.map(i => g.tools[i]),
                shortNames: idx.map(i => g.shortNames[i]),
            };
        });
    }

    /**
     * 오류 경로 전용 — 지금 이 사용자에게 실제로 열려 있는 도구 이름을 모은다.
     * 이름 교정 후보 계산에만 쓰이며, 사용자 풀 조회가 실패해도 내장·전역만으로 진행한다.
     */
    private async knownToolNamesFor(userId?: string): Promise<string[]> {
        return (await this.aliasContextFor(userId)).names;
    }

    /**
     * 별칭 해석 맥락 — 이 사용자가 지금 쓸 수 있는 도구 이름과, 그 서버들의 원래 선언(serverKey·extensionName).
     * 선언은 저장된 이름이 매니페스트 키와 다를 때(예: -original 접미) 자기 서버를 찾는 데 쓴다.
     */
    private async aliasContextFor(userId?: string): Promise<{ names: string[]; servers: AliasServerMeta[] }> {
        const names: string[] = getBuiltInTools().map((d: MCPToolDefinition) => d.tool.name);
        const servers = new Map<string, AliasServerMeta>();
        for (const [key, entry] of this.externalTools) {
            names.push(key);
            if (!servers.has(entry.serverName)) {
                servers.set(entry.serverName, {
                    name: entry.serverName, serverKey: entry.aliasServerKey, extensionName: entry.aliasExtensionName,
                });
            }
        }
        if (userId) {
            try {
                const { getUserMCPPool } = await import('./user-pool');
                for (const e of collectUserPoolTools(getUserMCPPool(), userId)) {
                    names.push(e.tool.name);
                    if (!servers.has(e.displayName)) {
                        servers.set(e.displayName, {
                            name: e.displayName, serverKey: e.aliasServerKey, extensionName: e.aliasExtensionName,
                        });
                    }
                }
            } catch {
                /* 사용자 풀을 못 읽어도 후보 없이 종전 메시지로 진행 (fail-open) */
            }
        }
        return { names, servers: [...servers.values()] };
    }

    /** 사용자 MCP 풀 보장 — supervisor 가 없으면(부팅 전·테스트) no-op, 실패는 도구 실패로 이어지게 삼킨다 */
    private async ensureUserPool(userId: string, reason: string): Promise<void> {
        const { getLifecycleSupervisor } = await import('./lifecycle-supervisor');
        try {
            await getLifecycleSupervisor()?.ensureUserServers(userId, reason);
        } catch (e) {
            logger.warn(`사용자 MCP 풀 보장 실패 u=${userId} (${reason}): ${e instanceof Error ? e.message : String(e)}`);
        }
    }

    /**
     * 도구 실행 — 거버넌스(서킷·역할 게이트·훅·오류 분류)와 내장 도구 실행은 Base 의
     * `tool-contract/tool-dispatch` 가 맡고, 이 클래스는 외부 MCP 서버 라우팅만 책임진다.
     *
     * ⚙️ UserContext 전달 (2026-02-07): 내장 도구 handler 에 context 를 넘겨 사용자 정보를 참조하게 한다.
     */
    async executeTool(name: string, args: Record<string, unknown>, context?: UserContext, opts?: ToolCallOptions): Promise<MCPToolResult> {
        return runWithToolMediaSink(chatMediaSinkFor(context), () =>
            dispatchTool(name, args, context, { builtInTools: getBuiltInTools, external: this }, opts));
    }

    /** 오타 교정 제안용 — Base 디스패처가 not-found 메시지를 만들 때 부른다. */
    async knownToolNames(userId?: string): Promise<string[]> {
        return this.knownToolNamesFor(userId);
    }

    /**
     * 별칭 해석 — 외부 스킬 표기(`mcp__<키>__<도구>`·`<키>::<도구>`)를 이 사용자의 실제 이름(`<확장>-<키>::<도구>`)으로.
     * 규칙은 `tool-name-alias.ts`. 아는 이름·별칭 형태가 아닌 이름은 바로 돌려보낸다(매 호출 빠른 경로).
     * `mcp__` 표기에 후보가 없으면 사용자 풀을 한 번 보장하고 다시 본다(재시작 직후 풀이 비어 있는 경우).
     * `::` 표기는 실제 이름일 수 있어 보장하지 않는다 — 끊긴 서버 복구는 `execute` 가 맡는다(중복 기동 방지).
     * @param opts.startServers false 면 보장하지 않고 지금 떠 있는 서버로만 푼다
     */
    async resolveToolName(name: string, userId?: string, opts?: { startServers?: boolean }): Promise<string | undefined> {
        if (!looksLikeToolAlias(name, MCP_NAMESPACE_SEPARATOR) || this.externalTools.has(name)) return undefined;
        const resolve = async () => {
            const ctx = await this.aliasContextFor(userId);
            return resolveToolNameAlias(name, ctx.names, MCP_NAMESPACE_SEPARATOR, ctx.servers);
        };
        let r = await resolve();
        if (userId && opts?.startServers !== false && !name.includes(MCP_NAMESPACE_SEPARATOR)) {
            const recordKey = `${userId}\u0000${name}`;
            // 지난 기록은 지운다 — 기록이 계속 쌓이지 않게
            const now = Date.now();
            for (const [key, at] of this.aliasUncertainAt) {
                if (now - at >= ALIAS_UNCERTAIN_ENSURE_COOLDOWN_MS) this.aliasUncertainAt.delete(key);
            }
            // 후보가 없으면 항상 보장한다. 선언과 맞는 확실한 결과가 아닐 때(uncertain)도
            // 아직 연결 중인 서버가 결과를 바꿀 수 있어 보장하고 다시 해석하되,
            // 보장 뒤에도 계속 불확실했던 별칭은 간격 안에서는 다시 보장하지 않는다.
            const noCandidate = !r.resolved && !r.ambiguous;
            if (noCandidate || (r.uncertain && !this.aliasUncertainAt.has(recordKey))) {
                await this.ensureUserPool(userId, 'tool-alias');
                r = await resolve();
                // 기록은 보장이 끝난 뒤, 결과가 여전히 불확실할 때만 남긴다
                if (r.uncertain) this.aliasUncertainAt.set(recordKey, Date.now());
                else this.aliasUncertainAt.delete(recordKey);
            } else if (r.resolved && !r.uncertain) {
                this.aliasUncertainAt.delete(recordKey);
            }
        }
        if (r.resolved) logger.info(`도구 이름 별칭 해석: ${name} → ${r.resolved}${userId ? ` (u=${userId})` : ''}`);
        else if (r.ambiguous) logger.warn(`도구 이름 별칭 모호 — 해석하지 않음: ${name} → [${r.ambiguous.join(', ')}]`);
        return r.resolved;
    }

    /**
     * 보안 실행기에 넘길 이름 — 내장 도구는 그대로, 별칭(`mcp__<키>__<도구>`·플러그인 꼴)은 이 사용자의 실제 `서버::도구` 로.
     * 디스패처(`resolveAlias`)와 같은 해석(`resolveToolName`)이라, 인자 깊이 검사·감사가 실제로 실행될 이름을 본다(2026-12-19).
     * 해석할 것이 없거나 실패하면 원래 이름(fail-open — 디스패처가 종전대로 not-found 를 낸다).
     */
    async resolveExecutionName(name: string, userId?: string, opts?: { startServers?: boolean }): Promise<string> {
        if (getBuiltInTools().some((d: MCPToolDefinition) => d.tool.name === name)) return name;
        try {
            return (await this.resolveToolName(name, userId, opts)) ?? name;
        } catch (e) {
            logger.warn(`도구 이름 별칭 해석 실패 — 원래 이름으로 진행 [${name}]: ${e instanceof Error ? e.message : String(e)}`);
            return name;
        }
    }

    /**
     * 이 호출이 부를 이름 — 위와 같은 해석이되, 이름을 풀기 전에도 거절이 정해진 호출(내부 전용 문맥)이면 이름을 풀려고
     * 쉬던 서버를 띄우지 않는다. 거절과 그 글은 디스패처가 맡는다.
     */
    nameForCall(name: string, args: Record<string, unknown>, context: UserContext): Promise<string> {
        return this.resolveExecutionName(name, context.userId != null ? String(context.userId) : undefined, { startServers: !refusedBeforeCall(name, args, context) });
    }

    /**
     * 이 이름(`서버::도구`, 별칭은 푼 뒤)의 호출이 갈 서버 — 아래 `execute` 와 같은 순서(사용자 풀 → 전역)로 찾는다.
     * 내 서버에 없는 도구 이름이면 이름 앞부분의 내 서버로 본다(실행기는 없는 도구라고만 답한다).
     * `execute` 가 어디로 갈지 하나로 정해지지 않으면 undefined 다: 내 서버가 끊겨 있는데 같은 이름의 전역 도구가 있거나(전역으로 넘어간다),
     * 전역에 없는 도구라 꺼져 있던 내 서버를 되살려 찾는 경우.
     */
    async serverOf(name: string, userId?: string): Promise<{ serverId: string; serverName: string } | undefined> {
        const { getUserMCPPool } = await import('./user-pool');
        const pool = getUserMCPPool();
        const own = userId ? collectUserPoolTools(pool, userId) : [];
        const mine = own.find((e) => e.tool.name === name);
        const shared = this.externalTools.get(name);
        if (mine) {
            if (shared && pool.get(userId!, mine.serverId)?.getStatus().status !== 'connected') return undefined;
            return { serverId: mine.serverId, serverName: mine.displayName };
        }
        if (shared) return { serverId: shared.serverId, serverName: shared.serverName };
        const server = serverOfToolName(name);
        const mineByName = own.find((e) => e.displayName === server);
        return mineByName ? { serverId: mineByName.serverId, serverName: mineByName.displayName } : undefined;
    }

    /**
     * 이 이름의 호출이 갈 사용자 서버 — 없으면 undefined(전역으로 넘어간다).
     * 끊긴 사용자 서버 복구 — stdio 자식은 유휴 종료(open-design MCP 30분) 등으로 조용히 죽는다.
     * 끊긴 client 는 빼고, 풀에 없는데 전역 도구도 아니면 풀을 보장한 뒤 다시 찾는다(2026-09-15).
     */
    private async userTarget(name: string, userId: string) {
        const { getUserMCPPool } = await import('./user-pool');
        const pool = getUserMCPPool();
        // 네임스페이스 이름은 `displayName::tool` 인데 풀은 serverId(mcp_*) 로 키된다.
        // split[0](displayName) 직접 조회는 항상 실패하므로(서버명 충돌 시 suffix 도
        // 붙음), collectUserPoolTools 로 전체 네임스페이스 이름을 매칭해 entry 의
        // 실제 serverId + originalToolName 으로 호출한다.
        const find = () => {
            const entry = collectUserPoolTools(pool, userId).find(e => e.tool.name === name);
            const client = entry ? pool.get(userId, entry.serverId) : undefined;
            return entry && client ? { entry, client } : undefined;
        };
        let target = find();
        if (target && target.client.getStatus().status !== 'connected') {
            await pool.remove(userId, target.entry.serverId);
            target = undefined;
        }
        if (!target && !this.externalTools.has(name)) {
            await this.ensureUserPool(userId, 'tool-call');
            target = find();
        }
        return { pool, find, target };
    }

    /**
     * 이 이름(이미 푼 것)의 호출이 갈 서버와, 그 서버가 컨테이너 안이나 다른 장비에서 도는지 — 경로 인자를 그대로 넘길지 정한다(tool-execution-guard).
     * 아래 `execute` 와 같은 순서로 찾고, 실제로 연결된 서버가 답한다. 내장 도구·모르는 이름은 undefined.
     * 디스패처가 어차피 거절할 호출이면 쉬던 서버를 띄우지 않고 undefined 로 끝낸다(refusedBeforeCall).
     */
    async destinationOf(name: string, args: Record<string, unknown>, context?: UserContext, signal?: AbortSignal): Promise<{ serverId: string; outsideHost: () => boolean } | undefined> {
        if (signal?.aborted || !name.includes(MCP_NAMESPACE_SEPARATOR) || refusedBeforeCall(name, args, context)) return undefined;
        const target = context?.userId ? (await this.userTarget(name, String(context.userId))).target : undefined;
        if (target) return { serverId: target.entry.serverId, outsideHost: () => target.client.runsOutsideHost?.() ?? false };
        const shared = this.externalTools.get(name);
        return shared && { serverId: shared.serverId, outsideHost: () => this.externalOutsideHost.get(shared.serverId)?.() ?? false };
    }

    /**
     * 이미 푼 이름의 호출 하나를 보안 실행기에 물리는 배선 — 직접 호출과 mcp_call 이 함께 쓴다. 이름을 다시 풀지 않고, 경로 인자를
     * 어느 서버 기준으로 볼지 정했으면 그 서버로만 간다(앞에서 승인을 판정한 서버가 있으면 그것이 먼저다).
     */
    boundCall(name: string, args: Record<string, unknown>, context: UserContext, callOpts?: ToolCallOptions) {
        const opts: ToolCallOptions = { ...callOpts, nameResolved: true };
        return {
            exec: (n: string, a: Record<string, unknown>, ctx: UserContext, execOpts?: ToolCallOptions): Promise<MCPToolResult> =>
                this.executeTool(n, a, ctx, { ...opts, ...execOpts }),
            pathArgsAsIs: async (): Promise<boolean> => {
                const dest = await this.destinationOf(name, args, context, opts.signal);
                if (!dest) return false;
                opts.target ??= { serverId: dest.serverId, toolName: name };
                return dest.outsideHost();
            },
        };
    }

    /**
     * 외부(`::`) 도구 실행 — 사용자 풀 우선, 없으면 전역 externalTools.
     * 이름을 모르면 `undefined` 를 돌려 not-found 처리를 Base 디스패처에 맡기고,
     * 실행 실패는 throw 해서 같은 곳에서 분류·기록되게 한다.
     */
    async execute(name: string, args: Record<string, unknown>, context?: UserContext, opts?: ToolCallOptions): Promise<MCPToolResult | undefined> {
        // 1a. 사용자별 풀 우선 검색 (Phase 7 LifecycleSupervisor 가 채운 인스턴스)
        //     context.userId 가 있으면 user_private/user_shared 서버는 사용자 풀에서만 접근.
        if (context?.userId) {
            const userId = String(context.userId);
            const { pool, find: findTarget, target } = await this.userTarget(name, userId);
            // 서버가 사용자 입력을 기다리는 동안(elicitation, F13.10)은 마감을 다시 건다
            const callTarget = (t: NonNullable<typeof target>) => callWithDeadline(name, opts?.signal,
                (onTimeout) => inputAwareTimer(MCP_EXTERNAL_TOOL_LIMITS.EXECUTION_TIMEOUT_MS, () => t.client.isAwaitingInput?.() ?? false, onTimeout),
                (signal) => {
                    assertDestination(name, opts, t.entry.serverId, () => t.client.runsOutsideHost?.() ?? false);
                    return t.client.callTool(t.entry.originalToolName, args, { signal });
                });
            if (target) {
                try {
                    let result = await callTarget(target);
                    // 종료 감지보다 호출이 먼저 닿은 경우 — 빼고 새로 띄워 같은 서버로 1회만 재시도한다. 중단된 요청은 재시도하지 않는다.
                    if (result?.isError && !opts?.signal?.aborted && isConnectionDeathError(resultText(result))) {
                        logger.warn(`사용자 MCP 연결 끊김 — 재기동 후 재시도: ${name}`);
                        await pool.remove(userId, target.entry.serverId);
                        await this.ensureUserPool(userId, 'tool-retry');
                        const retry = findTarget();
                        if (retry?.entry.serverId === target.entry.serverId) result = await callTarget(retry);
                    }
                    return result;
                } catch (e) {
                    const msg = e instanceof Error ? e.message : String(e);
                    throw new Error(`사용자 풀 도구 실행 실패 (${name}): ${msg}`);
                }
            }
        }

        // 1b. 전역 externalTools (visibility=global) fallback
        const externalEntry = this.externalTools.get(name);
        if (!externalEntry) return undefined; // not-found 메시지는 Base 디스패처가 만든다(이름 제안 포함)

        const executor = this.externalExecutors.get(externalEntry.serverId);
        if (!executor) {
            throw new Error(`서버 "${externalEntry.serverName}"의 실행기를 찾을 수 없습니다.`);
        }

        // 외부 도구 실행 (타임아웃 — 출력 크기 제한은 Base 디스패처가 적용)
        return callWithDeadline(name, opts?.signal, plainTimer, (signal) => {
            assertDestination(name, opts, externalEntry.serverId, this.externalOutsideHost.get(externalEntry.serverId));
            return executor(externalEntry.originalName, args, { signal });
        });
    }

    /**
     * LLM Function Calling 도구 형식으로 변환 (OpenAI 호환)
     *
     * MCPTool 형식을 vLLM/LiteLLM chat.completions.create({ tools }) 가 요구하는
     * 형식으로 변환합니다. 모든 도구를 제한 없이 노출합니다.
     *
     * @param userContext - optional. 있으면 userPool 도구도 포함.
     * @returns OpenAI 호환 tools 배열
     */
    async getLLMTools(userContext?: { userId: string }): Promise<LLMTool[]> {
        const tools = await this.getAllTools(userContext);
        return tools.map(tool => ({
            type: 'function' as const,
            function: {
                name: tool.name,
                description: tool.description,
                parameters: {
                    type: tool.inputSchema.type,
                    properties: tool.inputSchema.properties,
                    required: tool.inputSchema.required,
                },
            },
        }));
    }

    /**
     * 외부 서버의 도구 일괄 등록
     *
     * 기존에 동일 serverId로 등록된 도구가 있으면 먼저 해제한 후,
     * 새로운 도구를 네임스페이스("서버명::도구명") 형식으로 등록합니다.
     *
     * @param serverId - 서버 고유 ID
     * @param serverName - 서버 이름 (네임스페이스 접두사로 사용)
     * @param tools - 등록할 도구 목록
     * @param executor - 도구 실행기 함수 (ExternalMCPClient.callTool 래퍼)
     * @param outsideHost - 이 서버가 지금 컨테이너 안이나 다른 장비에서 도는지 답하는 함수. 주지 않으면 이 장비에서 도는 것으로 본다
     */
    registerExternalTools(
        serverId: string,
        serverName: string,
        tools: MCPTool[],
        executor: ExternalToolExecutor,
        alias?: { serverKey?: string; extensionName?: string },
        outsideHost?: () => boolean,
    ): void {
        // 기존 도구 먼저 해제
        this.unregisterExternalTools(serverId);

        // 실행기 등록
        this.externalExecutors.set(serverId, executor);
        if (outsideHost) this.externalOutsideHost.set(serverId, outsideHost);

        // 도구 등록 (네임스페이스 적용)
        for (const tool of tools) {
            const namespacedName = `${serverName}${MCP_NAMESPACE_SEPARATOR}${tool.name}`;
            const entry: ExternalToolEntry = {
                serverId,
                serverName,
                originalName: tool.name,
                namespacedName,
                tool,
                aliasServerKey: alias?.serverKey,
                aliasExtensionName: alias?.extensionName,
            };
            this.externalTools.set(namespacedName, entry);
        }

        logger.info(`Registered ${tools.length} tools from "${serverName}" (serverId: ${serverId})`);
    }

    /**
     * 외부 서버의 도구 일괄 해제
     *
     * 해당 serverId에 속한 모든 도구를 externalTools 맵에서 제거하고,
     * 실행기도 externalExecutors 맵에서 삭제합니다.
     *
     * @param serverId - 해제할 서버 ID
     */
    unregisterExternalTools(serverId: string): void {
        const keysToRemove: string[] = [];
        for (const [key, entry] of this.externalTools) {
            if (entry.serverId === serverId) {
                keysToRemove.push(key);
            }
        }

        for (const key of keysToRemove) {
            this.externalTools.delete(key);
        }

        this.externalExecutors.delete(serverId);
        this.externalOutsideHost.delete(serverId);

        if (keysToRemove.length > 0) {
            logger.info(`Unregistered ${keysToRemove.length} tools for serverId: ${serverId}`);
        }
    }
}
