/**
 * 도구 호출 하나의 정본 — 모델이 부른 별칭(`mcp__<서버>__<도구>` 등)을 실제로 실행될 이름(`<서버>::<도구>`)으로 바꾸고, 그 호출이 갈 서버를 정한다.
 *
 * 한 호출에서 이름은 한 번만 푼다. 도구 루프는 모델 응답을 받은 직후 canonicalizeToolNames 를 거치고, 그 뒤의 승인 판정·기록·인자 검사·
 * 감사·실행은 모두 바뀐 이름을 쓴다. 승인을 판정하는 자리는 묻기 직전에 callServerOf 로 서버를 정하고, 그 값을 실행까지 넘긴다
 * (ToolRuntime.executeTool 의 opts.target). 그때 맞는 서버가 없던 외부 호출은 실행할 때 내 서버 하나를 정해 거기에만 보낸다(opts.bindServer).
 *
 * @module tool-contract/canonical-tool-name
 */
import { MCP_EXTERNAL_TOOL_LIMITS } from '../config/timeouts';
import type { ToolCallServer, ToolRuntime } from '../runtime-ports/tool-runtime';
import { MCP_NAMESPACE_SEPARATOR, type UserContext } from './types';
import { createLogger } from '../utils/logger';

const logger = createLogger('CanonicalToolName');

/** 승인 기록의 대상 서버 — 묻기 전에 서버를 정하지 못했으면 serverId 는 null 이고 호출이 댄 이름만 남는다. */
export interface ApprovalServer { serverId: string | null; serverName: string }

/**
 * 호출들의 이름을 제자리에서 정본으로 바꾼다. 풀 것이 없는 이름(내장 도구·이미 정본·모르는 이름)은 그대로다.
 * 해석에 실패해도 원래 이름으로 진행한다 — 별칭 꼴은 승인 판정이 외부 도구로 본다(config/tool-policy isThirdPartyTool).
 * signal 이 끊기면 서버를 더 기다리지 않고 지금 아는 이름으로 푼다.
 * 내부 전용 문맥이면 이름을 풀려고 쉬던 서버를 띄우지 않는다(외부 도구를 어차피 실행하지 않는다).
 */
export async function canonicalizeToolNames(
    runtime: Pick<ToolRuntime, 'resolveCallName'>, context: Pick<UserContext, 'userId' | 'egressInternalOnly'>, calls: ReadonlyArray<{ name: string }>, signal?: AbortSignal,
): Promise<void> {
    if (!runtime.resolveCallName || calls.length === 0) return;
    // 이름마다 따로 기다리면 부른 수만큼 길어진다 — 한 응답의 이름들은 도구 실행 시간 제한 하나를 함께 쓴다
    const limit = AbortSignal.timeout(MCP_EXTERNAL_TOOL_LIMITS.EXECUTION_TIMEOUT_MS);
    const until = signal ? AbortSignal.any([signal, limit]) : limit;
    for (const call of calls) {
        try {
            call.name = await runtime.resolveCallName(String(context.userId), call.name, { startServers: context.egressInternalOnly !== true, signal: until });
        } catch (e) {
            logger.warn(`도구 이름 정본화 실패 — 원래 이름으로 판정한다 [${call.name}]: ${e instanceof Error ? e.message : String(e)}`);
        }
    }
}

/**
 * 서버를 고를 수 없어 묻지도 실행하지도 않는 호출 — "맞는 서버가 없음"(null)과 다르고, 사용자의 거절이 아니라 오류로 답한다.
 * server_unread: 서버를 정하는 데 필요한 것을 읽지 못했다. server_ambiguous: 이름이 여러 서버에 맞는다(text 는 그 서버들의 정확한 이름).
 */
export interface ServerRefusal { reason: 'server_unread' | 'server_ambiguous'; text?: string }

export const isServerRefusal = (server: ToolCallServer | ServerRefusal | null): server is ServerRefusal => server !== null && 'reason' in server;

/** 이 호출(이름은 이미 정본)이 갈 외부 서버 — 외부 서버 호출이 아니거나 이름에 맞는 서버가 없으면 null, 고를 수 없으면 ServerRefusal. */
export async function callServerOf(
    runtime: Pick<ToolRuntime, 'resolveCallServer'>, userId: string, toolName: string, args: Record<string, unknown>,
): Promise<ToolCallServer | ServerRefusal | null> {
    try {
        const server = (await runtime.resolveCallServer?.(userId, toolName, args)) ?? null;
        return server && 'ambiguous' in server ? { reason: 'server_ambiguous', text: server.ambiguous.join(', ') } : server;
    } catch (e) {
        logger.warn(`도구 호출의 서버를 읽지 못해 실행하지 않는다: ${toolName} (${e instanceof Error ? e.message : String(e)})`);
        return { reason: 'server_unread' };
    }
}

/** 호출이 댄 서버 이름 — 진행적 공개 호출의 서버 인자, 또는 도구 이름의 앞부분. 외부 서버 호출이 아니면 null. */
function namedServerOf(runtime: Partial<Pick<ToolRuntime, 'normalizeToolCall'>>, toolName: string, args: Record<string, unknown>): string | null {
    const name = runtime.normalizeToolCall?.(toolName, args).name ?? toolName;
    const at = name.indexOf(MCP_NAMESPACE_SEPARATOR);
    const server = at >= 0 ? name.slice(0, at) : /^mcp__(.+?)__/.exec(name)?.[1];
    return server?.trim() || null;
}

/** 승인 기록에 남길 대상 서버 — 정한 서버가 있으면 그 id·이름, 없으면 호출이 댄 이름만(serverId 는 null). 외부 서버 호출이 아니면 null. */
export function approvalServerOf(
    runtime: Partial<Pick<ToolRuntime, 'normalizeToolCall'>>, toolName: string, args: Record<string, unknown>, server: ToolCallServer | null,
): ApprovalServer | null {
    if (server) return { serverId: server.serverId, serverName: server.serverName };
    const serverName = namedServerOf(runtime, toolName, args);
    return serverName ? { serverId: null, serverName } : null;
}

/** 승인을 거친 호출이 갈 곳 — 판정할 때 정한 서버, 또는 "실행할 때 서버 하나를 정해 거기에만 보낸다"는 표식. */
export type ApprovedDestination = ToolCallServer | { bindServer: true };

/** 승인을 거친 호출이 실행에 넘길 값 — 외부 서버 호출이 아니면 null. */
export function approvedDestinationOf(
    runtime: Partial<Pick<ToolRuntime, 'normalizeToolCall'>>, toolName: string, args: Record<string, unknown>, server: ToolCallServer | null,
): ApprovedDestination | null {
    return server ?? (namedServerOf(runtime, toolName, args) ? { bindServer: true } : null);
}

/** 도구 루프가 실행에 넘기는 선택 값 — 이름은 이미 풀었고, 승인을 거친 외부 호출은 한 서버로만 간다. */
export function resolvedCallOptions(signal?: AbortSignal, to?: ApprovedDestination | null): NonNullable<Parameters<ToolRuntime['executeTool']>[3]> {
    return {
        nameResolved: true,
        ...(signal ? { signal } : {}),
        ...(!to ? {} : 'bindServer' in to ? { bindServer: true } : { target: { serverId: to.serverId, toolName: to.toolName } }),
    };
}
