/**
 * Tool Runtime 포트 — Base 가 아는 도구 실행 계약 (Add-on 전환 P2, 2026-09-19).
 *
 * Base 는 **내장 도구만** 실행할 수 있다(기본 구현). 외부 MCP 서버 연결·수명주기·샌드박스·사용자 풀은
 * `addons/mcp-runtime/` 이 가지고 있고, 부팅 때 `registerToolRuntime()` 으로 이 포트를 대체한다.
 *
 * 등록이 없으면(= MCP add-on 이 꺼진 배포) 내장 도구만 노출·실행되고, `::` 네임스페이스 도구는
 * "실행할 런타임이 없습니다" 로 떨어진다. 채팅·에이전트 작업·아티팩트 경로는 그대로 돈다.
 *
 * ⚠️ 거버넌스(서킷·역할 게이트·훅·오류 분류·경로 샌드박스·인자 검증·감사)는 어느 쪽이든 Base 를 통과한다
 * (`tool-contract/tool-dispatch` + `tool-contract/tool-execution-guard`). add-on 은 외부 라우팅만 더한다.
 *
 * @module runtime-ports/tool-runtime
 */
import type {
    TOOL_USER_INPUT_APPROVAL_NAME as CONTRACT_TOOL_USER_INPUT_APPROVAL_NAME, ToolSummary, ToolUserInputContext,
} from '@openmake/plugin-contracts';
import type { MCPToolResult, ToolCallTarget, UserContext } from '../tool-contract/types';
import type { ToolDefinition } from '../llm/types';
import { dispatchTool } from '../tool-contract/tool-dispatch';
import { executeToolSecurely } from '../tool-contract/tool-execution-guard';
import { getBuiltInTools } from '../tools/builtin-tools';
import { createLogger } from '../utils/logger';

const logger = createLogger('ToolRuntimePort');

/**
 * 승인함에 올라가는 "도구가 사용자에게 묻는 질문" 의 도구 이름 — `config/tool-policy` 등급표·
 * `HITL_ALWAYS_WAIT_TOOLS` 와 짝이다. 이름은 MCP elicitation 시절 그대로 유지한다(DB 저장값 호환).
 * 값은 Base 가 들고 타입은 계약(`@openmake/plugin-contracts`)에 고정한다(API 는 계약 패키지를 런타임에 require 하지 않는다).
 */
export const TOOL_USER_INPUT_APPROVAL_NAME: typeof CONTRACT_TOOL_USER_INPUT_APPROVAL_NAME = 'mcp_elicit';

/**
 * 사용자 질문 결과·문맥(승인 레지스트리 배선은 호출부 turn-executor 가 묶는다)·도구 목록 요약(소켓 API, `::` 는 외부 도구) —
 * 정의는 계약 패키지(3차 C2), 여기서는 재수출만 한다.
 */
export type { ToolSummary, ToolUserInputContext, ToolUserInputResult } from '@openmake/plugin-contracts';

/** 보안 실행기(경로 샌드박스·인자 검사·감사, Base 거버넌스) — add-on 의 메타 도구(mcp_call)가 안쪽 도구 실행에 이 포트로 쓴다. */
export { executeToolSecurely } from '../tool-contract/tool-execution-guard';

/**
 * 서버에 없는 도구를 불렀을 때의 결과 문구(그 서버의 도구 이름 목록) — 서버·도구를 인자로 지목하는 메타 도구(mcp_call)가
 * 직접 호출의 not-found(Base tool-name-suggest)와 같은 문구 자리를 쓰도록 이 포트로 받는다.
 */
export { serverToolNotFoundMessage } from '../prompts/tool-name-notices';

/** 실패 문구의 분류 — 메타 도구(mcp_call)가 인자 탓일 수 있는 실패에만 인자 안내를 붙이도록 이 포트로 받는다. */
export { classifyToolError } from '../tool-contract/tool-error-classifier';

/** 이름으로 본 MCP 서버의 처지 — on 이 사용자에게 켜져 있음, off 있지만 꺼져 있거나 승인 전, elsewhere 다른 사용자에게만 있음, unknown 아무에게도 없음 */
export type McpServerNameState = 'on' | 'off' | 'elsewhere' | 'unknown';

/** 사용자 MCP 서버의 연결 상태 — 설치 결과 화면이 본다 */
export interface McpServerConnection {
    id: string;
    name: string;
    /** off 는 지금 쉬는 것(쓸 때 붙는다), disabled 는 꺼 둔 것(켜야 붙는다) */
    state: 'connected' | 'connecting' | 'failed' | 'needs_sign_in' | 'off' | 'disabled';
    toolCount?: number;
    /** failed — 사유 코드(화면 문구의 열쇠)와 남은 원문 */
    errorCode?: string;
    error?: string;
    /** needs_sign_in — 여기에 POST 하면 로그인 주소를 돌려준다 */
    signInPath?: string;
    /** disabled — 켤 수 있는 화면 */
    managePath?: string;
}

/** 도구 호출이 갈 외부 서버 — 이름은 바뀔 수 있어 같은 서버인지는 serverId 로 본다 */
export interface ToolCallServer extends ToolCallTarget {
    /** 화면에 보일 이름 */
    serverName: string;
    /** 서버는 알지만 이 호출은 매번 묻는다 — "이 대화에서 계속 허용"으로 건너뛰지 않는다(지금 떠 있지 않은 서버 등, runtime.resolveCallServer) */
    mustAsk?: true;
}

export interface ToolRuntime {
    /** LLM function-calling 형식의 도구 목록. userContext 가 있으면 그 사용자의 외부 도구도 포함된다. */
    listLLMTools(userContext?: { userId: string }): Promise<ToolDefinition[]>;
    /**
     * 사용자 문맥이 있는 도구 실행 — 경로 샌드박스·인자 검증·감사를 통과한다.
     * (2026-10-22 R4) 중단 신호를 외부 MCP 호출까지 전달 — 내장 도구는 opts 를 쓰지 않는다.
     * nameResolved: 이름을 이미 풀어 승인까지 판정한 호출(resolveCallName 을 거친 도구 루프) — 다시 풀지 않고 그 이름만 부른다.
     * target: 승인을 판정할 때 resolveCallServer 가 답한 대상 — 실제로 부를 서버가 다르면 부르지 않고 오류로 끝낸다. 메타 도구의 안쪽 이름도 이것을 쓴다.
     * bindServer: 승인을 거쳤지만 resolveCallServer 가 대상을 정하지 못한 외부 호출 — 부를 때 그 이름의 내 서버 하나를 정하고 거기에만 보낸다(없으면 전역으로 넘어가지 않고 오류로 끝낸다).
     */
    executeTool(name: string, args: Record<string, unknown>, context: UserContext, opts?: { signal?: AbortSignal; nameResolved?: boolean; target?: ToolCallTarget; bindServer?: boolean }): Promise<MCPToolResult>;

    // 세션 수명주기 — 외부 MCP 서버 풀을 띄우고 내리는 신호. 내장 전용 런타임에서는 no-op.
    onUserLogin(userId: string): Promise<void>;
    onUserLogout(userId: string): Promise<void>;
    /** startServers 가 false 면 장부만 적고 서버를 띄우지 않는다(내부 전용 여부가 정해지기 전) */
    onChatStart(userId: string, chatId: string, opts?: { startServers?: boolean }): Promise<void>;
    onChatEnd(userId: string, chatId: string): Promise<void>;
    /**
     * 에이전트 작업 실행 직전 사용자 도구 보장 — 채팅과 달리 **반드시 await** 해야 한다.
     * 일회성 실행이라 도구 목록을 모으는 시점에 풀이 비어 있으면 그 실행 내내 사용자 MCP 도구가 없다.
     */
    ensureUserToolsForTask(userId: string, taskId: string, opts?: { startServers?: boolean }): Promise<void>;
    /** 에이전트 작업 종료(R6) — 그 작업의 사용자 도구 참조를 놓는다. 채팅·다른 작업이 없으면 per_chat 서버를 닫는다. */
    releaseUserToolsForTask(userId: string, taskId: string): Promise<void>;
    /**
     * 설정이 바뀐 서버(확장 권한 철회·재승인 등)의 떠 있는 연결을 닫는다 — 다음 사용 때 DB 의 새 설정
     * (sandbox_network·enabled)으로 다시 뜬다. 꺼진(enabled=false) 서버는 다시 뜨지 않는다.
     * 사용자 풀과 전역 registry 를 모두 본다. 반환 = 실제로 떠 있어서 닫은 서버 수. 내장 전용 런타임은 0.
     */
    releaseServers(userId: string, serverIds: readonly string[]): Promise<number>;
    /** 지금의 해제 번호 — 요청이 첫 조회 전에 잡아 `connectServers` 에 넘긴다. 그 뒤에 해제한 서버는 띄우지 않는다 */
    releaseMark?(): number;
    /**
     * 사용자 서버를 띄우기 시작한다 — 기다리지 않고, 결과는 `describeServers` 로 본다. 외부 런타임이 없으면 아무 일도 없다.
     * `changedIds` 는 설정이 바뀐 서버다: 옛 연결을 먼저 닫고, `serverIds` 에도 있으면 새 설정으로 띄운다.
     */
    connectServers?(userId: string, serverIds: readonly string[], since: number, changedIds?: readonly string[]): Promise<void>;
    /** 사용자 서버의 지금 연결 상태(소유한 것만) */
    describeServers?(userId: string, serverIds: readonly string[], role?: string): Promise<McpServerConnection[]>;
    /** 설정에 이름으로 적힌 서버들의 처지 — 떠 있는지는 보지 않는다. 외부 런타임이 없으면 이 함수도 없다 */
    locateServers?(userId: string, names: readonly string[]): Promise<Record<string, McpServerNameState>>;
    /** 회수한 서버만 쓰던 샌드박스 자원을 치운다. 연결은 부르는 쪽이 `releaseServers` 로 먼저 닫는다. 실패해도 던지지 않는다 */
    disposeServers?(userId: string, serverIds: readonly string[]): Promise<void>;
    /**
     * 플러그인 폴더의 동봉 파일로 실행하는 서버를 띄울 수 있는가 — 격리(샌드박스) 없이 저장소 코드를 실행하지 않는다.
     * 설치 계획이 묻는다. 없으면(외부 런타임 없음) 띄울 수 없는 것으로 본다.
     */
    bundledServerSupport?(): { supported: true } | { supported: false; reason: string };
    /**
     * 특정 사용자 MCP 서버의 도구를 이름 그대로 호출 — **자기 서버를 소유한 통합 add-on** 이 쓴다
     * (네임스페이스 라우팅을 거치지 않는다). 외부 런타임이 없으면 `null` 을 돌려 호출부가 503 을 낸다.
     */
    callUserServerTool(userId: string, serverId: string, toolName: string, args: Record<string, unknown>): Promise<MCPToolResult | null>;
    /**
     * 모델이 부른 도구 호출을 실제 실행 대상으로 정규화한다 — 메타 도구(`mcp_call` 처럼 다른 도구를 감싸는 형태)를
     * 푸는 자리. 런타임이 없거나 감쌀 것이 없으면 입력 그대로 돌려준다(순수 함수).
     */
    normalizeToolCall(name: string, args: Record<string, unknown>): { name: string; args: Record<string, unknown> };
    /**
     * 모델이 부른 이름이 실제로 실행될 이름 — 별칭이면 이 사용자의 도구 이름으로 풀고, 풀 것이 없으면 입력 그대로다. 승인 판정·기록이
     * 실행과 같은 이름을 보게 도구 루프가 판정 전에 부른다(tool-contract/canonical-tool-name). 선택 — 별칭이 없는 런타임에는 없다.
     * startServers 가 false 면 쉬던 서버를 띄우지 않고 지금 아는 이름으로만 푼다. signal 이 끊기면 서버를 더 기다리지 않는다.
     */
    resolveCallName?(userId: string, name: string, opts?: { startServers?: boolean; signal?: AbortSignal }): Promise<string>;
    /**
     * 이 호출이 실제로 갈 외부 서버 — 실행 경로와 같은 순서(메타 도구의 서버 인자·사용자 서버 우선)로 찾는다. 승인을 판정하는 자리가 쓰고
     * (채팅 승인의 "이 대화에서 이 서버 계속 허용" 은 이 서버로 묶인다), 답을 executeTool 의 target 으로 넘긴다. 외부 서버 호출이 아니거나
     * 이름에 맞는 서버가 없으면 null(호출부는 묻는다). 이름이 여러 서버에 맞으면 ambiguous 에 그 이름들을 담고, 저장된 목록을 읽지 못하면 던진다
     * (둘 다 호출부는 묻지도 실행하지도 않는다). name 은 resolveCallName 이 답한 이름이다 — 여기서 다시 풀지 않고, 서버를 띄우지도 않는다. 선택 — 외부 서버가 없는 런타임에는 없다.
     */
    resolveCallServer?(userId: string, name: string, args: Record<string, unknown>): Promise<ToolCallServer | { ambiguous: string[] } | null>;
    /**
     * 사용자 외부 도구의 서버별 묶음 — "설치=기본 ON" 자동 노출(cap·breadth slot)의 입력.
     * 내장 전용 런타임에는 외부 서버가 없으므로 빈 배열.
     */
    getUserToolGroups(userId: string): Array<{ displayName: string; tools: string[]; shortNames: string[] }>;
    /** 이름·설명만 필요한 목록(소켓 agents API) */
    listTools(userContext?: { userId: string }): Promise<ToolSummary[]>;
    /**
     * 도구가 실행 중 사용자에게 물을 수 있는 문맥 안에서 fn 을 돌린다(MCP elicitation).
     * 내장 전용 런타임은 묻는 도구가 없으므로 fn 을 그대로 돌린다.
     */
    runWithUserInputContext<T>(ctx: ToolUserInputContext, fn: () => Promise<T>): Promise<T>;
    /**
     * HTTP listen 이 끝난 뒤 1회 — 외부 프로세스 감독(사용자 MCP 풀 수명주기)을 시작한다.
     * listen 전에는 포트 점유 없이 죽을 수 있어 감독을 걸지 않는다(cli cluster·직접 실행 공통).
     */
    onServerReady(): Promise<void>;
    /**
     * 프로세스가 종료 절차에 들어갔다 — 종료 신호를 받은 직후, 정리 단계보다 먼저 한 번 부른다(표시만, 기다리지 않는다).
     * 종료 신호는 런타임이 띄운 자식 프로세스에도 함께 갈 수 있어(프로세스 관리자의 트리 종료) 정리 단계보다 먼저 끊긴다 —
     * 그 뒤의 끊김은 장애가 아니라 종료의 일부로 다루고, 새로 띄우거나 다시 잇지 않는다. 선택 — 없으면 shutdown() 만 부른다.
     */
    beginShutdown?(): void;
    /** graceful shutdown — 외부 프로세스·연결 정리 */
    shutdown(): Promise<void>;
}

function toLLMTool(name: string, description: string, parameters: unknown): ToolDefinition {
    return { type: 'function', function: { name, description, parameters } } as ToolDefinition;
}

/** 내장 도구만 아는 기본 런타임 — MCP add-on 이 없을 때의 Base 동작. */
const BUILTIN_ONLY_RUNTIME: ToolRuntime = {
    async listLLMTools(): Promise<ToolDefinition[]> {
        return getBuiltInTools().map(def => toLLMTool(def.tool.name, def.tool.description, def.tool.inputSchema));
    },
    async executeTool(name, args, context, opts) {
        return executeToolSecurely(
            (toolName, sandboxedArgs, ctx) => dispatchTool(toolName, sandboxedArgs, ctx, { builtInTools: getBuiltInTools }, opts),
            name, args, context,
        );
    },
    async listTools(): Promise<ToolSummary[]> {
        return getBuiltInTools().map(def => ({ name: def.tool.name, description: def.tool.description, external: false }));
    },
    async callUserServerTool(): Promise<MCPToolResult | null> { return null; },
    normalizeToolCall(name, args) { return { name, args }; },
    getUserToolGroups() { return []; },
    async runWithUserInputContext<T>(_ctx: ToolUserInputContext, fn: () => Promise<T>): Promise<T> { return fn(); },
    async onUserLogin() { /* no-op */ },
    async onUserLogout() { /* no-op */ },
    async onChatStart() { /* no-op */ },
    async onChatEnd() { /* no-op */ },
    async ensureUserToolsForTask() { /* no-op */ },
    async releaseUserToolsForTask() { /* no-op */ },
    async releaseServers() { return 0; },
    async onServerReady() { /* no-op */ },
    async shutdown() { /* no-op */ },
};

let runtime: ToolRuntime | null = null;

export function registerToolRuntime(impl: ToolRuntime): void {
    if (runtime) logger.debug('Tool Runtime 재등록 — 이전 구현을 교체한다');
    runtime = impl;
}

/** 테스트 정리용 — 등록을 지워 내장 전용 런타임으로 되돌린다. */
export function resetToolRuntime(): void {
    runtime = null;
}

/** 외부 MCP 런타임이 붙었는지. 라우트·관리 화면이 "MCP 기능 없음" 을 알릴 때만 쓴다. */
export function isExternalToolRuntimeRegistered(): boolean {
    return runtime !== null;
}

export function getToolRuntime(): ToolRuntime {
    return runtime ?? BUILTIN_ONLY_RUNTIME;
}
