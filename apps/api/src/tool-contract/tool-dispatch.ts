/**
 * 도구 실행 chokepoint — 내장 도구 실행과 **모든 도구에 공통인 거버넌스** (Add-on 전환 P2, 2026-09-19).
 *
 * 종전에는 MCP 런타임의 `ToolRouter.executeTool` 한 메서드 안에 내장/외부 두 갈래와 거버넌스가 함께 있었다.
 * MCP 런타임이 add-on 으로 나가면서, **Base 에 남아야 하는 것**(관측 span · 서킷 · 역할 게이트 · 정책 훅 ·
 * required 인자 검증 · 오류 분류/교정 힌트 · 출력 상한)을 여기로 뽑고, 외부 MCP 서버로의 라우팅만
 * add-on 이 `ExternalToolDispatch` 로 꽂는다. 내장 도구의 동작은 이동 전과 동일하다.
 *
 * ⚠️ 새 도구 실행 경로를 만들 때 이 함수를 우회하지 말 것 — 서킷·역할 게이트·훅·감사 분류가 전부 여기 있다
 * (노출 필터는 실행 게이트가 아니다, 2026-09-02 보안 리뷰).
 *
 * @module tool-contract/tool-dispatch
 */
import type { MCPToolResult, MCPToolDefinition, ToolCallTarget, ToolPolicyDenial, UserContext } from './types';
import { MCP_NAMESPACE_SEPARATOR } from './types';
import { isToolRestrictedForRole } from './tool-role-gate';
import { ABORTED_CLASSIFICATION, classifyToolError, formatToolError } from './tool-error-classifier';
import { withToolNameSuggestions } from './tool-name-suggest';
import { getToolCircuitRetryAfterMs, isToolCircuitOpen, recordToolResult } from './tool-health';
import { copyToolPolicyDenial } from './tool-denial';
import { runPreHooks, runPostHooks, type ToolHookContext } from './tool-hooks';
import './default-hooks';
import { withSpan } from '../observability/otel';
import { createLogger } from '../utils/logger';
import { MCP_EXTERNAL_TOOL_LIMITS } from '../config/timeouts';
import { allowedWhenInternalOnly } from '../config/egress-policy';
import { getEgressToolBlockedMessage } from '../prompts/egress-notices';
import { circuitOpenNotice, hookDeniedNotice, roleDeniedNotice } from '../prompts/tool-denial-notices';

const logger = createLogger('ToolDispatch');

/** 도구 호출 하나에 딸린 선택 값 — 디스패처가 실행자까지 그대로 넘긴다 */
export interface ToolCallOptions {
    /** 호출자의 중단 신호 */
    signal?: AbortSignal;
    /** 경로 인자를 바꾸지 않은 호출(tool-execution-guard) — 위임자는 사용자 폴더를 보지 않는 곳에서 도는 서버로만 보낸다. */
    pathArgsAsIs?: boolean;
    /** 이름을 이미 풀어 보았다(풀 것이 없었어도) — 디스패처가 다시 풀지 않는다. 검사·감사한 이름이 곧 실행할 이름이다. */
    nameResolved?: boolean;
    /** 승인 판정·경로 인자 확인이 본 대상 — 위임자는 실제로 부를 서버가 이 서버일 때만 부른다. */
    target?: ToolCallTarget;
    /** 승인을 거쳤지만 그때 서버를 정하지 못한 호출 — 위임자가 부를 때 서버 하나를 정하고 거기에만 보낸다. target 이 있으면 쓰지 않는다. */
    bindServer?: boolean;
}

/**
 * 외부(`::` 네임스페이스) 도구 실행 위임 — MCP 런타임 add-on 이 구현한다.
 * 등록이 없으면 `::` 이름은 "도구를 찾을 수 없습니다" 로 떨어진다(= MCP add-on 이 꺼진 배포).
 */
export interface ExternalToolDispatch {
    /**
     * 외부 도구를 실행한다. 이름을 모르면 `undefined` 를 돌려 not-found 처리를 Base 에 맡긴다.
     * (2026-10-22 R4) 중단 신호를 외부 MCP 호출까지 전달 — opts 를 받지 않는 구현체도 그대로 맞는다.
     */
    execute(name: string, args: Record<string, unknown>, context?: UserContext, opts?: ToolCallOptions): Promise<MCPToolResult | undefined>;
    /** 오타 교정 제안용 — 이 사용자가 쓸 수 있는 외부 도구 이름 */
    knownToolNames(userId?: string): Promise<string[]>;
    /**
     * 선택 — 별칭 이름(외부 표기)을 이 사용자의 실제 도구 이름으로 해석한다. 해석할 것이 없으면 `undefined`.
     * 디스패처는 거버넌스(반출·서킷·역할 게이트·훅)보다 **먼저** 불러, 모든 검사가 해석된 이름으로 돈다.
     * 실패는 원래 이름으로 진행한다(fail-open — 종전 not-found 경로).
     */
    resolveToolName?(name: string, userId?: string, opts?: { signal?: AbortSignal }): Promise<string | undefined>;
}

export interface DispatchDeps {
    /** 내장 도구 목록 — 호출 시점에 읽는다(add-on 기여가 부팅 시점이라 스냅샷 불가) */
    builtInTools: () => MCPToolDefinition[];
    /** 외부 도구 위임자 — MCP 런타임이 등록됐을 때만 */
    external?: ExternalToolDispatch;
}

/** 외부 도구 출력 크기 제한(MAX_OUTPUT_SIZE, 1MB) — 대용량 결과가 통째로 컨텍스트에 주입되는 것을 막는다. */
export function capToolOutput(result: MCPToolResult): MCPToolResult {
    if (result?.content) {
        for (const item of result.content) {
            if ('text' in item && typeof item.text === 'string' && item.text.length > MCP_EXTERNAL_TOOL_LIMITS.MAX_OUTPUT_SIZE) {
                item.text = item.text.substring(0, MCP_EXTERNAL_TOOL_LIMITS.MAX_OUTPUT_SIZE) + '\n... (출력이 1MB를 초과하여 잘렸습니다)';
            }
        }
    }
    return result;
}

/** 내장 도구 이름이 아니면 외부 위임자에게 별칭 해석을 묻는다. 해석기가 없거나 실패하면 원래 이름. */
async function resolveAlias(name: string, context: UserContext | undefined, deps: DispatchDeps, signal?: AbortSignal): Promise<string> {
    const resolver = deps.external?.resolveToolName;
    if (!resolver || deps.builtInTools().some(d => d.tool.name === name)) return name;
    try {
        return (await resolver.call(deps.external, name, context?.userId != null ? String(context.userId) : undefined, { signal })) ?? name;
    } catch (e) {
        logger.warn(`도구 이름 별칭 해석 실패 — 원래 이름으로 진행 [${name}]: ${e instanceof Error ? e.message : String(e)}`);
        return name;
    }
}

/**
 * 디스패처가 실행 전에 거절할 호출인가 — 서버를 띄우는 준비를 하기 전에 미리 묻는다. 반출·서킷·역할만 보고 상태를 바꾸지 않는다
 * (서킷은 남은 차단 시간만 읽는다). 정책 훅은 부수 효과가 있을 수 있어 여기서 돌리지 않는다. 거절 자체와 그 글은 dispatchTool 이 맡는다.
 */
export function refusedBeforeCall(name: string, args: Record<string, unknown>, context: UserContext | undefined): boolean {
    return (context?.egressInternalOnly === true && !allowedWhenInternalOnly(name, args))
        || getToolCircuitRetryAfterMs(name) !== undefined
        || (context !== undefined && isToolRestrictedForRole(name, context.role));
}

/**
 * 도구 실행 — 내장이면 직접 handler, `::` 이름이면 등록된 외부 위임자.
 *
 * 모든 에러 반환은 fail() 을 통과해 category/retryable span 속성과 교정 힌트를 얻는다.
 * 성공/실패 모두 finalize() 로 정규화한다(외부/내장 도구가 isError 를 반환하는 경우 포함).
 */
export async function dispatchTool(
    nameIn: string,
    argsIn: Record<string, unknown>,
    context: UserContext | undefined,
    deps: DispatchDeps,
    /** 중단 신호 — 외부 도구와 내장 도구 핸들러에 전달한다(다른 도구를 부르는 내장 도구가 이어 넘긴다, #1474). */
    opts?: ToolCallOptions,
): Promise<MCPToolResult> {
    // 별칭 해석은 모든 검사보다 먼저 — 반출·서킷·역할 게이트·훅·감사가 실제로 실행될 이름을 본다.
    const name = opts?.nameResolved ? nameIn : await resolveAlias(nameIn, context, deps, opts?.signal);
    // pre 훅이 인자를 치환할 수 있어 let — 아래 모든 호출 경로가 이 args 를 쓴다.
    let args = argsIn;
    const isExternal = name.includes(MCP_NAMESPACE_SEPARATOR);
    return withSpan('mcp.tool-router', `tool.execute:${name}`, async (span) => {
        const startedAt = Date.now();
        span.setAttribute('tool.name', name);
        span.setAttribute('tool.external', isExternal);

        const ok = (result: MCPToolResult): MCPToolResult => {
            span.setAttribute('tool.duration_ms', Date.now() - startedAt);
            span.setAttribute('tool.success', true);
            recordToolResult(name, true);
            return result;
        };
        /** `record:false` 는 서킷 자신이 낸 거절 — 세면 차단이 스스로를 연장한다. */
        /** `aborted`: 호출자가 끊었다(#1472) — 서킷에는 실패도 성공도 아니다(기록하지 않는다). */
        /**
         * `denial`: 정책이 막았거나 서킷이 잠시 막아 실행하지 않았다 — 결과에 싣는다(도구 카드의 거절·일시 차단 표시). 글·분류·서킷 기록은 바꾸지 않는다.
         * 옮길 때는 종류와 서킷의 남은 차단 시간(retryAfterMs)만 — copyToolPolicyDenial 한 규칙(메타 도구가 이어 싣는 안쪽 표지도 이 길이다).
         */
        const fail = (rawMessage: string, opts: { record?: boolean; aborted?: boolean; denial?: ToolPolicyDenial } = {}): MCPToolResult => {
            const c = opts.aborted ? ABORTED_CLASSIFICATION : classifyToolError(rawMessage);
            if (opts.record !== false && !opts.aborted) recordToolResult(name, false, c.category);
            span.setAttribute('tool.duration_ms', Date.now() - startedAt);
            span.setAttribute('tool.success', false);
            span.setAttribute('tool.error_category', c.category);
            span.setAttribute('tool.error_retryable', c.retryable);
            logger.warn(`Tool error [${name}] category=${c.category} retryable=${c.retryable}: ${rawMessage}`);
            // 분류를 결과에 실어 감사 계층(tool-execution-guard)이 영속하게 한다.
            // 소비자에게 새 필드가 새지 않도록 그 계층이 기록 직후 제거한다.
            return {
                content: [{ type: 'text', text: formatToolError(rawMessage, c) }],
                isError: true,
                errorCategory: c.category,
                retryable: c.retryable,
                ...(opts.denial ? { denial: copyToolPolicyDenial(opts.denial) } : {}),
            };
        };
        // 호출자 중단 판정(#1472) — 결과 문구가 아니라 호출자 신호로. 대기(훅·실제 호출)가 끝날 때마다 다시 본다 —
        // 중단 뒤 끝난 호출은 성공·실패 어느 쪽으로도 세지 않는다.
        const aborted = (): boolean => opts?.signal?.aborted === true;
        const abortedMessage = `도구 호출이 중단되었습니다: ${name}`;
        const hookCtx: ToolHookContext = {
            name, external: isExternal, startedAt,
            userId: context?.userId != null ? String(context.userId) : undefined, role: context?.role,
        };
        // 도구가 isError 결과를 반환하면 분류·교정해 정규화, 정상이면 그대로 통과.
        // post 훅(F13.5)은 정규화 전에 돈다 — 훅이 결과를 바꾸면 그 결과가 분류된다.
        // 정책 거절 표지(denial)는 내장 도구 결과에서만 이어 싣는다 — SSRF 가드를 쓰는 웹 도구, 안쪽 실행을 Base 보안 실행기·
        // 디스패처로 다시 거치는 메타 도구(안쪽 거절)가 싣는다. 외부 MCP 서버 결과의 것은 받지 않는다(서버가 거절을 자칭할 수 없다).
        const finalize = async (raw: MCPToolResult, from: 'builtin' | 'external'): Promise<MCPToolResult> => {
            const result = await runPostHooks(raw, hookCtx);
            if (aborted()) return fail(abortedMessage, { aborted: true }); // post 훅 대기 중 중단 — 성공·실패 분류 전에
            if (result?.isError) {
                const text = (result.content ?? [])
                    .map((c) => ('text' in c && typeof c.text === 'string' ? c.text : ''))
                    .filter(Boolean)
                    .join('\n') || '도구 실행 오류';
                const failed = fail(text, from === 'builtin' && result.denial ? { denial: result.denial } : {});
                // 실패를 정규화해도 사용자에게 보일 답변(이어서 할 일)은 그대로 간다
                return result.answer ? { ...failed, answer: result.answer } : failed;
            }
            return ok(result);
        };

        // 이미 중단된 요청은 어떤 실행도 시작하지 않는다 — 서킷 반개방 전이·훅·실제 호출 모두 앞에서 끊는다.
        if (aborted()) return fail(abortedMessage, { aborted: true });

        // 아래 실행 전 거절 넷은 모두 record:false(도구 잘못이 아니라 서킷에 세지 않는다). 분류는 문구 속 표지로 정해진다
        // (prompts/tool-denial-notices): 반출 관문·역할 게이트·정책 훅 = permission(정책 거절), 서킷 차단 = provider(일시 장애).
        // 넷 모두 결과에 표지(denial)도 싣는다 — 도구 카드가 실패와 가른다. 서킷 차단(circuit)은 정책이 아니라 공급자 상태라
        // 카드가 "거절됨"이 아니라 "일시 차단"으로 보인다(분류 provider·재시도 가능, 모델에게 가는 글은 종전 그대로).

        // 반출 관문(config/egress-policy) — 내부 전용 문맥이면 자료를 밖으로 보내는 도구는 실행하지 않는다.
        // 노출 목록에서 이미 빠지지만, 모델이 이름을 지어 부를 수 있으므로 실행 지점에서 한 번 더 막는다.
        if (context?.egressInternalOnly === true && !allowedWhenInternalOnly(name, args)) {
            return fail(getEgressToolBlockedMessage(name), { record: false, denial: { kind: 'egress' } });
        }

        // 서킷 차단 도구는 실행하지 않고 즉시 거절한다. 노출에서 빠져도 모델이 이름을
        // 기억해 호출할 수 있으므로 2차 방어가 필요하다(그리고 죽은 서버를 두드리지 않는다).
        // 표지에는 막힌 순간 기준 남은 차단 시간도 싣는다(화면의 "약 N분 뒤 다시") — 모르면(OPEN 이 아니면) 싣지 않는다. 글은 그대로다.
        if (isToolCircuitOpen(name)) {
            const retryAfterMs = getToolCircuitRetryAfterMs(name);
            return fail(circuitOpenNotice(name), {
                record: false,
                denial: { kind: 'circuit', ...(retryAfterMs !== undefined ? { retryAfterMs } : {}) },
            });
        }

        // 역할 게이트 2차 방어 — 노출 필터(filterRestrictedTools)에서 빠진 고위험 서버 도구를
        // 프롬프트 인젝션·REST 직접 호출로 지목해도 실행하지 않는다(B7-01). context 없는
        // 호출은 서버 내부 신뢰 경계라 종전대로 통과.
        if (context && isToolRestrictedForRole(name, context.role)) {
            return fail(roleDeniedNotice(name, context.role), { record: false, denial: { kind: 'role' } });
        }

        // pre 훅(F13.5) — 서킷·역할 게이트 뒤, 실제 호출 앞. deny 는 서킷 집계에 넣지 않는다(도구 잘못이 아니다).
        // 거절 종류는 일반 값(hook) 하나 — 어느 훅(add-on 이 등록한 정책 훅 포함)이 막았는지는 싣지 않는다.
        const pre = await runPreHooks(args, hookCtx);
        if (pre.deny) return fail(hookDeniedNotice(name, pre.deny), { record: false, denial: { kind: 'hook' } });
        if (aborted()) return fail(abortedMessage, { aborted: true }); // pre 훅 대기 중 중단 — 실제 호출 전에
        args = pre.args;

        const suggest = async (message: string): Promise<string> =>
            withToolNameSuggestions(message, name, [
                ...deps.builtInTools().map(d => d.tool.name),
                ...(deps.external ? await deps.external.knownToolNames(context?.userId != null ? String(context.userId) : undefined) : []),
            ]);

        // 1. 외부 도구 (:: 네임스페이스) — MCP 런타임 add-on 이 등록됐을 때만
        if (isExternal) {
            if (!deps.external) {
                return fail(await suggest(`외부 도구를 실행할 런타임이 없습니다: ${name}`));
            }
            try {
                const result = await deps.external.execute(name, args, context, opts);
                if (result === undefined) return fail(await suggest(`외부 도구를 찾을 수 없습니다: ${name}`));
                if (aborted()) return fail(abortedMessage, { aborted: true });
                return finalize(capToolOutput(result), 'external');
            } catch (error) {
                return fail(error instanceof Error ? error.message : '외부 도구 실행 실패', { aborted: aborted() });
            }
        }

        // 2. 내장 도구
        const builtIn = deps.builtInTools().find((def: MCPToolDefinition) => def.tool.name === name);
        if (builtIn) {
            // 실행 시점 required 인자 검증 — 지금까지 inputSchema.required 는 LLM 노출용으로만
            // 쓰여, 모델이 인자 JSON 을 누락/절단해 보내면 핸들러 깊숙이 undefined 가 흘러들어
            // 런타임 에러로 터졌다 (2026-07-17 web_search query 누락 → performWebSearch
            // toLowerCase TypeError). 단일 chokepoint 에서 차단하고, 모델이 다음 턴에 자가
            // 교정할 수 있는 invalid_args 에러로 반환한다. (외부 MCP 도구는 각 서버가 자체 검증)
            const missing = (builtIn.tool.inputSchema.required ?? [])
                .filter((key) => args[key] === undefined || args[key] === null);
            if (missing.length > 0) {
                return fail(`필수 인자 누락 (${name}): ${missing.join(', ')} — 누락된 인자를 모두 포함해 도구를 다시 호출하세요.`);
            }
            try {
                return finalize(await builtIn.handler(args, context, opts), 'builtin');
            } catch (error) {
                const message = error instanceof Error ? error.message : String(error);
                return fail(`도구 실행 오류 (${name}): ${message}`);
            }
        }

        return fail(await suggest(`도구를 찾을 수 없습니다: ${name}`));
    });
}
