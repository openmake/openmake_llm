/**
 * 도구 실행 보안 가드 — 샌드박스 경로 변환 · 위험 인자 차단 · 호출 감사 (Add-on 전환 P2, 2026-09-19).
 *
 * 종전에는 `UnifiedMCPClient.executeToolWithContext` 안의 private 메서드들이었다. MCP 런타임이
 * add-on 으로 나가면서, **거버넌스는 Base 에 남는다**는 원칙(§8 Sandbox abstraction·Audit = Base)에 따라
 * 여기로 뽑았다. 내장 전용 실행(Base 기본 런타임)과 MCP 런타임 add-on 이 **같은 이 함수**를 쓴다.
 *
 * ⚠️ 이 검증은 1차 격리 경계가 아니다 — 실제 격리는 docker OS 샌드박스와 spawn env 비밀 차단이 맡는다.
 *
 * @module tool-contract/tool-execution-guard
 */
import type { MCPToolResult, UserContext } from './types';
import type { ToolErrorCategory } from './tool-error-classifier';
import { UserSandbox } from './user-sandbox';
import { createLogger } from '../utils/logger';
import { auditSecurityEvent, securityAuditActor } from '../security/security-audit';
import { hashToolArgs } from '../utils/args-hash';
import { classifyToolRisk } from '../config/tool-policy';
import { TOOL_ARG_SCAN_LIMITS } from '../config/runtime-limits';
import { TOOL_ARG_BLOCK_GUIDANCE, blockedArgHead, blockedPathHead } from '../prompts/tool-arg-block-notices';

const logger = createLogger('ToolExecutionGuard');

/**
 * 막는 글자·낱말 목록 — 규칙의 패턴과 모델 안내가 이 목록 하나에서 나온다(따로 놀지 않게, 2026-12-19).
 * ⚠️ 목록을 바꾸면 규칙이 바뀐다. 셸 글자 규칙은 그대로 둔다(2026-12-19 사용자 결정 — 문구만 바꿨다).
 */
const SHELL_CONTROL_CHARS: readonly string[] = [';', '&', '|', '`', '$', '(', ')', '{', '}'];
const SQL_BLOCKED_KEYWORDS: readonly string[] = ['DROP', 'ALTER', 'TRUNCATE', 'EXEC', 'EXECUTE', 'GRANT', 'REVOKE'];
const BLOCKED_URL_SCHEMES: readonly string[] = ['file', 'data', 'javascript', 'vbscript'];
/** 비밀 정보 파일 패턴이 막는 것 중 안내에 적는 예 — 시험이 예마다 실제로 막히는지 본다(안내가 지어내지 않게) */
const SENSITIVE_PATH_EXAMPLES: readonly string[] = [
    '.env', '.ssh', 'id_rsa', 'id_ed25519', '.aws/credentials', '/etc/shadow', '/etc/passwd', '/etc/sudoers', '.pem', '.p12', 'private_key',
];

/** 문자 클래스 안에서 뜻이 바뀌는 글자(\ ] ^ -)만 escape 한다 */
const charClass = (chars: readonly string[]): string => `[${chars.map((c) => (/[\\\]^-]/.test(c) ? `\\${c}` : c)).join('')}]`;

/** 위험 인자 규칙 — 키 이름 패턴 · 값 패턴 · 안내에 적는 목록 · 모델 안내 */
export interface DangerousArgRule {
    readonly label: string;
    readonly keyRe: RegExp;
    readonly patterns: readonly RegExp[];
    /** 안내에 적는 막는 글자·낱말·예(패턴과 같은 목록) */
    readonly listed: readonly string[];
    /** 막을 때 머리 다음 줄에 붙이는 안내(prompts/tool-arg-block-notices) */
    readonly guidance: string;
}

/**
 * 도구 인자 위험 패턴 룰 (best-effort defense-in-depth).
 *
 * 값 본문 전수 스캔은 정상 인자(검색어·코드 본문 등) 오탐이 커 의도적으로 하지 않고,
 * "위험 의미가 분명한 key 이름"에만 좁은 패턴을 적용한다.
 *
 * 개선(2026-06-22): key 를 snake_case 경계(_ 또는 양끝) 매칭으로 넓히고, path/file key 에
 *   민감파일 접근 패턴을 추가했다. (주의: 'query' 의 SQL DDL 패턴은 웹검색 등에서 오탐 가능 —
 *   기존 동작 보존 차원 유지.)
 * 안내(2026-12-19): 패턴은 위 목록에서 만들고(종전 정규식과 같은 글 — 시험이 고정), 같은 목록으로 안내를 만든다.
 */
const SENSITIVE_FILE_RE = /(\.env\b|\.ssh\b|id_rsa|id_ed25519|\.aws\/credentials|\/etc\/(shadow|passwd|sudoers)|\.pem\b|\.p12\b|private[_-]?key)/i;
export const DANGEROUS_ARG_RULES: ReadonlyArray<DangerousArgRule> = [
    {
        label: 'SQL', keyRe: /(?:^|_)(sql|query)(?:_|$)/i,
        patterns: [new RegExp(`\\b(${SQL_BLOCKED_KEYWORDS.join('|')})\\b`, 'i')],
        listed: SQL_BLOCKED_KEYWORDS, guidance: TOOL_ARG_BLOCK_GUIDANCE.sql(SQL_BLOCKED_KEYWORDS),
    },
    {
        label: 'shell', keyRe: /(?:^|_)(command|cmd)(?:_|$)/i,
        patterns: [new RegExp(charClass(SHELL_CONTROL_CHARS))],
        listed: SHELL_CONTROL_CHARS, guidance: TOOL_ARG_BLOCK_GUIDANCE.shell(SHELL_CONTROL_CHARS),
    },
    {
        label: 'URL scheme', keyRe: /(?:^|_)(url|href|uri|link|endpoint)(?:_|$)/i,
        patterns: [new RegExp(`^(${BLOCKED_URL_SCHEMES.join('|')}):`, 'i')],
        listed: BLOCKED_URL_SCHEMES, guidance: TOOL_ARG_BLOCK_GUIDANCE.urlScheme(BLOCKED_URL_SCHEMES),
    },
    {
        label: 'sensitive-path', keyRe: /(?:^|_)(path|file|filepath|filename|dir|directory|source|dest|destination)(?:_|$)/i,
        patterns: [SENSITIVE_FILE_RE],
        listed: SENSITIVE_PATH_EXAMPLES, guidance: TOOL_ARG_BLOCK_GUIDANCE.sensitivePath(SENSITIVE_PATH_EXAMPLES),
    },
];

/** 차단 사유(규칙 이름)별 모델 안내 — 규칙 표 + 중첩 깊이 상한 + 작업 폴더 밖 경로 */
const BLOCK_GUIDANCE: Readonly<Record<string, string>> = {
    ...Object.fromEntries(DANGEROUS_ARG_RULES.map((r) => [r.label, r.guidance])),
    depth: TOOL_ARG_BLOCK_GUIDANCE.depth(TOOL_ARG_SCAN_LIMITS.MAX_DEPTH),
    'sandbox-path': TOOL_ARG_BLOCK_GUIDANCE.sandboxPath(),
};

/**
 * 단일 인자(key, string value)가 위험 패턴에 걸리는지 검사 (순수, 테스트 가능).
 * @returns 위반 라벨 또는 null. key 는 호출자가 소문자화하지 않아도 됨(내부 처리).
 */
export function detectDangerousArg(key: string, value: string): string | null {
    const k = key.toLowerCase();
    for (const rule of DANGEROUS_ARG_RULES) {
        if (!rule.keyRe.test(k)) continue;
        for (const p of rule.patterns) {
            if (p.test(value)) return rule.label;
        }
    }
    return null;
}

/**
 * 중첩 인자(객체·배열)의 문자열 값마다 detectDangerousArg 를 적용한다 (순수, 테스트 가능).
 * 룰 선택은 가장 가까운 속성 이름 기준(배열 원소는 부모 속성 이름). 깊이 TOOL_ARG_SCAN_LIMITS.MAX_DEPTH
 * 를 넘는 객체·배열은 검사하지 못하므로 위반('depth')으로 막는다(fail-closed). 이미 본 객체는 다시 보지 않는다(순환 참조 안전).
 * @param path 반환 key 앞에 붙일 경로(기본 '')
 * @returns 첫 위반의 점·대괄호 경로(key)와 라벨, 없으면 null
 */
export function detectDangerousArgsDeep(args: unknown, path = ''): { key: string; violation: string } | null {
    const seen = new WeakSet<object>();
    const walk = (value: unknown, at: string, ruleKey: string, depth: number): { key: string; violation: string } | null => {
        if (typeof value === 'string') {
            const violation = ruleKey ? detectDangerousArg(ruleKey, value) : null;
            return violation ? { key: at, violation } : null;
        }
        if (!value || typeof value !== 'object' || seen.has(value)) return null;
        if (depth >= TOOL_ARG_SCAN_LIMITS.MAX_DEPTH) return { key: at, violation: 'depth' };
        seen.add(value);
        if (Array.isArray(value)) {
            for (let i = 0; i < value.length; i++) {
                const hit = walk(value[i], `${at}[${i}]`, ruleKey, depth + 1);
                if (hit) return hit;
            }
            return null;
        }
        for (const [k, v] of Object.entries(value)) {
            const hit = walk(v, at ? `${at}.${k}` : k, k, depth + 1);
            if (hit) return hit;
        }
        return null;
    };
    return walk(args, path, '', 0);
}

/** 차단된 인자 — 감사(S10)에 키 이름·사유만 넘기려고 메시지와 별도로 싣는다(값은 싣지 않는다). */
class BlockedArgError extends Error {
    constructor(message: string, readonly key: string, readonly reason: string) { super(message); }
    /** 모델에게 돌려줄 글 — 머리(종전 문구, 로그·감사와 같은 글) 다음 줄에 사유별 안내. 값은 없다. */
    get resultText(): string {
        const guidance = BLOCK_GUIDANCE[this.reason];
        return guidance ? `${this.message}\n${guidance}` : this.message;
    }
}

/**
 * 차단 응답 — BlockedArgError 면 안내를 붙이고 정책 거절 표지(args — 도구 카드의 "거절됨")를 싣는다.
 * 그 밖의 검증 실패(규칙이 아니라 검사 자체가 깨짐)는 메시지 그대로, 표지 없이(종전대로 실패).
 */
function blockedResult(error: unknown, message: string): MCPToolResult {
    if (error instanceof BlockedArgError) {
        return { content: [{ type: 'text', text: error.resultText }], isError: true, denial: { kind: 'args' } };
    }
    return { content: [{ type: 'text', text: message }], isError: true };
}

/** 경로로 다루는 인자 이름 */
const PATH_ARG_KEYS: readonly string[] = ['path', 'file', 'directory', 'dir', 'cwd', 'workdir'];

/** 경로 인자를 사용자 샌드박스 안의 실제 경로로 바꾼다. 밖을 가리키면 throw. */
function applySandboxPaths(args: Record<string, unknown>, userId: string | number): Record<string, unknown> {
    const result = { ...args };
    for (const key of PATH_ARG_KEYS) {
        if (typeof result[key] === 'string') {
            const safePath = UserSandbox.resolvePath(userId, result[key] as string);
            if (safePath) {
                result[key] = safePath;
            } else {
                delete result[key];
                throw new BlockedArgError(blockedPathHead(key), key, 'sandbox-path');
            }
        }
    }
    return result;
}

/** 실행자에게 함께 넘기는 것 — 경로 인자를 바꾸지 않고 넘겼다는 표시. 실행자는 부르기 직전에 갈 곳을 다시 확인한다. */
export interface SecureExecOptions {
    pathArgsAsIs?: boolean;
}

/** 경로 인자를 그대로 넘길 호출인가 — 경로 인자가 있을 때만 묻고, 답이 없거나 확인에 실패하면 false(바꾼다). */
async function keepsPathArgs(args: Record<string, unknown>, ask: (() => Promise<boolean>) | undefined): Promise<boolean> {
    if (!ask || !PATH_ARG_KEYS.some((key) => typeof args[key] === 'string')) return false;
    try {
        return (await ask()) === true;
    } catch (e) {
        logger.warn(`도구가 도는 곳 확인 실패 — 경로 인자를 사용자 폴더 기준으로 바꾼다: ${e instanceof Error ? e.message : String(e)}`);
        return false;
    }
}

/** 경로로 다룰 인자(문자열)를 뺀 나머지 — 도는 곳에 따라 값이 바뀌지 않는 인자들 */
function withoutPathArgs(args: Record<string, unknown>): Record<string, unknown> {
    return Object.fromEntries(Object.entries(args).filter(([key, value]) => typeof value !== 'string' || !PATH_ARG_KEYS.includes(key)));
}

/** 위험 인자가 있으면 throw — 최상위 문자열, deep 이면 중첩 값까지 */
function assertSafeArgs(args: Record<string, unknown>, toolName: string, deep?: boolean): void {
    for (const [key, value] of Object.entries(args)) {
        if (typeof value !== 'string') continue;
        const violation = detectDangerousArg(key, value);
        if (violation) {
            throw new BlockedArgError(blockedArgHead(key, toolName, violation), key, violation);
        }
    }
    const nested = deep ? detectDangerousArgsDeep(args) : null;
    if (nested) {
        throw new BlockedArgError(blockedArgHead(nested.key, toolName, nested.violation), nested.key, nested.violation);
    }
}

/** 인자 차단 감사(S10, fire-and-forget) — 값은 넣지 않는다(키 이름·사유·인자 해시만). */
function auditBlockedArgs(toolName: string, args: Record<string, unknown>, context: UserContext, error: unknown): void {
    if (!(error instanceof BlockedArgError)) return;
    // 순환 참조·BigInt 인자는 해시가 동기 throw — 차단 응답(isError)이 reject 로 바뀌지 않게 막는다.
    let argsHash: string;
    try { argsHash = hashToolArgs(args); } catch { argsHash = 'unhashable'; }
    void auditSecurityEvent({
        action: 'security.tool_args_blocked',
        userId: context.userId,
        resourceType: toolName.includes('::') ? 'mcp_external_tool' : 'mcp_builtin_tool',
        resourceId: toolName,
        details: { reason: error.reason, key: error.key, argsHash, role: context.role },
    }).catch(() => undefined);
}

/** 인자 때문에 실행하지 않는 호출의 마무리 — 로그·감사를 남기고 차단 응답을 만든다. */
function rejectArgs(toolName: string, args: Record<string, unknown>, context: UserContext, error: unknown, fallback: string): MCPToolResult {
    const message = error instanceof Error ? error.message : fallback;
    logger.warn(`⚠️ 도구 인자 차단: ${toolName} (user: ${context.userId}) - ${message}`);
    auditBlockedArgs(toolName, args, context, error);
    return blockedResult(error, message);
}

/** 도구 호출 감사 영속화 (fire-and-forget·비차단). 공개 운영 포렌식용. */
/**
 * PURE: 도구 호출 감사의 판정 근거(하네스 P2 감사 무결성) — 인자 해시(값은 넣지 않는다)·위험 등급(config/tool-policy)·
 * 문맥이 실어 온 승인 정책·작업 id. 해시·등급 계산이 실패해도 감사 자체는 남긴다.
 */
export function toolCallPolicyBasis(toolName: string, args: Record<string, unknown>, context: UserContext): Record<string, unknown> {
    let argsHash: string;
    try { argsHash = hashToolArgs(args); } catch { argsHash = 'unhashable'; }
    let riskClass: string | undefined;
    try { riskClass = classifyToolRisk(toolName, args); } catch { riskClass = undefined; }
    return {
        argsHash,
        ...(riskClass ? { riskClass } : {}),
        ...(context.approvalPolicy ? { approvalPolicy: context.approvalPolicy } : {}),
        ...(context.approvalBasis ? { approvalBasis: context.approvalBasis } : {}),
        ...(context.auditTaskId ? { taskId: context.auditTaskId } : {}),
        ...(context.egressInternalOnly ? { egressInternalOnly: true } : {}),
    };
}

async function auditToolCall(
    toolName: string, context: UserContext, result: MCPToolResult, durationMs: number,
    classification: { errorCategory?: ToolErrorCategory; retryable?: boolean } = {},
    basis: Record<string, unknown> = {},
): Promise<void> {
    try {
        const { getAuditService } = await import('../services/AuditService');
        const isExternal = toolName.includes('::');
        // audit_logs.user_id 는 users FK — 게스트('guest')·빈값은 user_id 없이 넣고 details.actorId 는 'anonymous'(#1476, FK 위반 방지).
        const actor = securityAuditActor(context.userId);
        await getAuditService().logAudit({
            action: 'mcp_tool_call',
            userId: actor.userId,
            resourceType: isExternal ? 'mcp_external_tool' : 'mcp_builtin_tool',
            resourceId: toolName,
            details: {
                isError: result?.isError === true,
                durationMs,
                server: isExternal ? toolName.split('::')[0] : 'builtin',
                role: context.role,
                actorId: actor.actorId,
                // 실패 분류 — 도구별 실패 원인 집계(도구 헬스)의 소스. 성공 호출엔 없다.
                ...(classification.errorCategory ? { errorCategory: classification.errorCategory } : {}),
                ...(classification.retryable !== undefined ? { retryable: classification.retryable } : {}),
                ...basis,
            },
        });
    } catch (e) { logger.debug(`audit 기록 실패(무시): ${e instanceof Error ? e.message : String(e)}`); }
}

/**
 * 사용자 문맥이 있는 도구 실행 — 경로 샌드박스 → 인자 검증 → 실행 → 감사.
 *
 * @param exec 실제 실행자(Base 내장 디스패처 또는 MCP 런타임의 ToolRouter)
 *             세 인자만 받거나, 경로 인자를 그대로 넘긴 호출이면 네 번째로 SecureExecOptions 를 받는다.
 * @param options.pathArgsAsIs 이 호출이 사용자 폴더를 보지 않는 곳(컨테이너 안·다른 장비)에서 도는지 답한다 — 참이면 경로 인자를
 *                             바꾸지 않는다. 주지 않으면 늘 바꾼다. 나머지 인자 검사는 어느 쪽이든 같다.
 * @param options.deepArgScan 중첩 인자까지 위험 패턴 검사(detectDangerousArgsDeep) — mcp_call 처럼 args 객체를 통째로 넘기는 경로용
 */
export async function executeToolSecurely(
    exec: (name: string, args: Record<string, unknown>, context: UserContext, execOptions?: SecureExecOptions) => Promise<MCPToolResult>,
    toolName: string,
    args: Record<string, unknown>,
    context: UserContext,
    options: { deepArgScan?: boolean; pathArgsAsIs?: () => Promise<boolean> } = {},
): Promise<MCPToolResult> {
    // 경로가 아닌 인자부터 검사한다(SQL·명령어 등) — 결과가 도는 곳과 무관하므로, 막힐 호출이면 갈 서버를 묻지(띄우지) 않고 끝낸다.
    try {
        assertSafeArgs(withoutPathArgs(args), toolName, options.deepArgScan);
    } catch (error) {
        return rejectArgs(toolName, args, context, error, '도구 인자 검증 실패');
    }

    const asIs = await keepsPathArgs(args, options.pathArgsAsIs);
    // 파일 경로 인자가 있으면 샌드박스 경로로 변환한 뒤, 실제로 넘길 값으로 전체를 검사한다
    let sandboxedArgs: Record<string, unknown>;
    try {
        sandboxedArgs = asIs ? { ...args } : applySandboxPaths(args, context.userId);
        assertSafeArgs(sandboxedArgs, toolName, options.deepArgScan);
    } catch (error) {
        return rejectArgs(toolName, args, context, error, '샌드박스 경로 검증 실패');
    }

    logger.info(`🔧 도구 실행: ${toolName} (user: ${context.userId})`);
    // 판정 근거는 실행 전 인자로 — 도구가 args 객체를 고쳐도 감사는 받은 인자 기준이다.
    const basis = toolCallPolicyBasis(toolName, sandboxedArgs, context);
    const startedAt = Date.now();
    const result = asIs
        ? await exec(toolName, sandboxedArgs, context, { pathArgsAsIs: true })
        : await exec(toolName, sandboxedArgs, context);
    // 실패 분류(디스패처가 실어 보낸 내부 전용 필드)를 감사에 넘기고 응답에서는 지운다.
    // ⚠️ 감사는 fire-and-forget 이라 result 를 나중에 읽는다 — 제거 전에 값을 꺼내 인자로 전달할 것.
    const errorCategory = result?.errorCategory;
    const retryable = result?.retryable;
    if (result) {
        delete result.errorCategory;
        delete result.retryable;
    }
    void auditToolCall(toolName, context, result, Date.now() - startedAt, { errorCategory, retryable }, basis);
    return result;
}
