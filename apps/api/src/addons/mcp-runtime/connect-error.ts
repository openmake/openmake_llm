/**
 * MCP 연결 실패 메시지 → 원인 코드 분류 (순수 함수).
 *
 * 규칙표는 `config/mcp-connect-errors.ts`(L2). 여기는 판정만 한다.
 *
 * @module mcp/connect-error
 */
import {
    MCP_CONNECT_ERROR_RULES,
    MCP_CONNECT_ERROR_MAX_CHARS,
    MCP_STDERR_CAUSE_RE,
    MCP_STDERR_NOISE_RE,
    MCP_STDERR_SUMMARY_MAX_CHARS,
    type McpConnectErrorCode,
} from '../../config/mcp-connect-errors';
import { redactSecrets } from '../../utils/redact';

/** 오류 문구와 서버 출력(stderr) 요약의 경계 — 분류는 앞부분만 본다(출력 속 '403' 등이 원인 코드를 바꾸지 않게). */
const STDERR_MARK = ' — stderr: ';
/** 이보다 짧은 env 값은 가리지 않는다 — 'true'·'1' 까지 지우면 문구가 망가진다 */
const ENV_MASK_MIN_CHARS = 6;

/** 서버 출력 끝부분에서 원인 줄만 추린다. 자격증명과 이 서버의 env 값은 가린다. */
function summarizeStderr(tail: string, env: Record<string, string> = {}): string {
     
    let text = tail.replace(/\x1b\[[0-9;]*[A-Za-z]/g, '');
    // 긴 값부터 — 짧은 값이 긴 값의 일부면 먼저 가려져 나머지 조각이 남는다
    const secrets = Object.values(env).filter((v) => v && v.length >= ENV_MASK_MIN_CHARS).sort((a, b) => b.length - a.length);
    for (const v of secrets) text = text.split(v).join('***');
    const lines = redactSecrets(text).split(/\r?\n/).map((l) => l.trim()).filter((l) => l && !MCP_STDERR_NOISE_RE.test(l));
    const causes = lines.filter((l) => MCP_STDERR_CAUSE_RE.test(l));
    const picked = causes.length > 0 ? causes.join(' | ').slice(0, MCP_STDERR_SUMMARY_MAX_CHARS) : lines.join(' | ').slice(-MCP_STDERR_SUMMARY_MAX_CHARS);
    return picked.trim();
}

/** 연결 실패 오류에 서버 출력 요약을 붙인다 — 출력이 없으면(원격 서버 등) 원래 오류 그대로. */
export function withStderrCause(error: unknown, tail: string, env?: Record<string, string>): unknown {
    const summary = summarizeStderr(tail, env);
    if (!summary) return error;
    const base = error instanceof Error ? error.message : String(error ?? '');
    return Object.assign(new Error(`${base}${STDERR_MARK}${summary}`, { cause: error }), { code: (error as { code?: unknown } | null)?.code });
}

interface ClassifiedConnectError {
    /** 원인 코드 — 프론트 i18n 키로 쓰인다 */
    code: McpConnectErrorCode;
    /** 원문 메시지(상한 적용) — 코드만으로 부족한 진단을 위해 함께 남긴다 */
    message: string;
}

/**
 * 연결 실패 원인을 분류한다.
 *
 * 어떤 규칙에도 걸리지 않으면 `unknown` — **원문은 그대로 남긴다**. 분류 실패를
 * 빈 값으로 만들면 "원인 없음"과 구분되지 않아, 지금 고치려는 조용한 실패가 그대로 재현된다.
 */
export function classifyConnectError(error: unknown): ClassifiedConnectError {
    const raw = error instanceof Error ? error.message : String(error ?? '');
    // SDK 의 UnauthorizedError 는 메시지가 빈 문자열일 수 있다(authProvider 가 REDIRECT 를 돌려준 경우)
    // — 패턴표로는 못 잡으므로 이름으로 먼저 본다.
    if (error instanceof Error && error.name === 'UnauthorizedError') {
        return { code: 'auth_required', message: (raw.trim() || 'OAuth 로그인이 필요합니다').slice(0, MCP_CONNECT_ERROR_MAX_CHARS) };
    }
    const message = raw.trim().slice(0, MCP_CONNECT_ERROR_MAX_CHARS);
    const mark = raw.indexOf(STDERR_MARK);
    const own = mark >= 0 ? raw.slice(0, mark) : raw;
    const rule = MCP_CONNECT_ERROR_RULES.find((r) => r.pattern.test(own));
    return { code: rule?.code ?? (mark >= 0 ? 'process_exited' : 'unknown'), message };
}

/**
 * 영속 저장용 직렬화 — `mcp_server_instances.last_error` 한 컬럼에 코드와 원문을 함께 담는다.
 * 전용 컬럼을 추가하면 마이그레이션이 필요한데, 이 값은 진단용이라 컬럼을 늘릴 이유가 없다.
 */
export function serializeConnectError(e: ClassifiedConnectError): string {
    return `[${e.code}] ${e.message}`;
}

/** 위 직렬화의 역변환 — 접두 코드가 없으면 `unknown` 으로 본다(구 데이터 호환). */
export function parseConnectError(stored: string | null | undefined): ClassifiedConnectError | null {
    if (!stored) return null;
    const m = /^\[([a-z_]+)\]\s?([\s\S]*)$/.exec(stored);
    if (!m) return { code: 'unknown', message: stored.slice(0, MCP_CONNECT_ERROR_MAX_CHARS) };
    return { code: m[1] as McpConnectErrorCode, message: m[2] };
}
