/**
 * MCP 연결 실패 — 메시지 → 원인 코드 분류와, 밖으로 내보낼 오류.
 *
 * 규칙표는 `config/mcp-connect-errors.ts`(L2).
 *
 * @module mcp/connect-error
 */
import type { McpConnectFailureDetails } from '@openmake/shared-types';
import {
    MCP_CONNECT_ERROR_RULES,
    MCP_CONNECT_ERROR_MAX_CHARS,
    MCP_CONNECT_ERROR_SCAN_CHARS,
    MCP_ERROR_MARKUP_RE,
    MCP_ERROR_PAGE_TITLE_RE,
    MCP_STDERR_CAUSE_RE,
    MCP_STDERR_NOISE_RE,
    MCP_STDERR_SUMMARY_MAX_CHARS,
    MCP_STDERR_ERROR_RULES,
    type McpConnectErrorCode,
} from '../../config/mcp-connect-errors';
import { MCP_NPX_BROKEN_CACHE_RE, MCP_NPX_CACHE_ENTRY_RE } from '../../config/mcp-runner-cache';
import { UPSTREAM_FAILED_STATUS } from '../../config/constants';
import { AppError } from '../../utils/error-handler';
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

export interface ClassifiedConnectError {
    /** 원인 코드 — 프론트 i18n 키로 쓰인다 */
    code: McpConnectErrorCode;
    /** 원문 메시지(상한 적용) — 코드만으로 부족한 진단을 위해 함께 남긴다 */
    message: string;
}

/** 로그인이 필요한데 상대가 아무 글도 주지 않았을 때 우리가 적는 글 */
const AUTH_REQUIRED_TEXT = 'OAuth 로그인이 필요합니다';

/** 화면이 제 언어의 글에 끼울 값 — 우리가 적은 한국어 글은 상대의 글이 아니라 싣지 않는다 */
const failureDetails = ({ code, message }: ClassifiedConnectError): McpConnectFailureDetails =>
    ({ connectCode: code, ...(message && message !== AUTH_REQUIRED_TEXT ? { detail: message } : {}) });

/** 서버에 연결하지 못했다 — 상대가 준 상태 코드(401 등)와 본문은 우리 응답이 되지 않는다 */
class McpConnectError extends AppError {
    constructor(readonly failure: ClassifiedConnectError, readonly cause: unknown) {
        super(`MCP 서버에 연결하지 못했습니다 — ${failure.message}`, UPSTREAM_FAILED_STATUS, true, 'MCP_CONNECT_FAILED', failureDetails(failure));
        this.name = 'McpConnectError';
    }
}

/** SDK 의 HTTP 오류가 든 상태 코드 — 문구에는 없을 때가 많다 */
function httpStatusOf(error: unknown): number | null {
    const e = error as { status?: unknown; data?: { status?: unknown } } | null | undefined;
    const status = e?.status ?? e?.data?.status;
    return typeof status === 'number' ? status : null;
}

/** 오류 문구 — 상대가 준 웹 페이지는 제목만 남기고, 문구에 없는 상태 코드는 앞에 적는다 */
function errorText(error: unknown): string {
    const raw = (error instanceof Error ? error.message : String(error ?? '')).slice(0, MCP_CONNECT_ERROR_SCAN_CHARS);
    const text = raw.replace(MCP_ERROR_MARKUP_RE, (page) => (MCP_ERROR_PAGE_TITLE_RE.exec(page)?.[1] ?? '').replace(/\s+/g, ' ').trim()).trim();
    const status = httpStatusOf(error);
    return status === null || text.includes(String(status)) ? text : `HTTP ${status}: ${text}`;
}

/**
 * 연결 실패 원인을 분류한다. `remote: false` 는 이 서버가 띄운 프로세스(stdio) — 인증 실패가 로그인으로 풀리지 않는다.
 *
 * 어떤 규칙에도 걸리지 않으면 `unknown` — **원문은 그대로 남긴다**. 분류 실패를
 * 빈 값으로 만들면 "원인 없음"과 구분되지 않아, 지금 고치려는 조용한 실패가 그대로 재현된다.
 */
export function classifyConnectError(error: unknown, { remote = true }: { remote?: boolean } = {}): ClassifiedConnectError {
    if (error instanceof McpConnectError) return error.failure;
    const raw = errorText(error);
    // SDK 의 UnauthorizedError 는 메시지가 빈 문자열일 수 있다(authProvider 가 REDIRECT 를 돌려준 경우)
    // — 패턴표로는 못 잡으므로 이름으로 먼저 본다.
    if (remote && error instanceof Error && error.name === 'UnauthorizedError') {
        return { code: 'auth_required', message: (raw || AUTH_REQUIRED_TEXT).slice(0, MCP_CONNECT_ERROR_MAX_CHARS) };
    }
    const message = raw.slice(0, MCP_CONNECT_ERROR_MAX_CHARS);
    const mark = raw.indexOf(STDERR_MARK);
    const own = mark >= 0 ? raw.slice(0, mark) : raw;
    const rule = MCP_CONNECT_ERROR_RULES.find((r) => (remote || r.code !== 'auth_required') && r.pattern.test(own));
    if (rule) return { code: rule.code, message };
    if (mark < 0) return { code: 'unknown', message };
    // 오류 문구로 가를 수 없는 종료 — 서버 출력에서만 알 수 있는 원인(깨진 실행기 캐시 등)을 본다
    const stderr = raw.slice(mark + STDERR_MARK.length);
    return { code: MCP_STDERR_ERROR_RULES.find((r) => r.pattern.test(stderr))?.code ?? 'process_exited', message };
}

/**
 * 도구 호출이 로그인에서 막힌 오류면 그 사유, 아니면 null. 도구 오류 문구 속의 401·403 은 도구가 부른 남의 서비스
 * 이야기일 수 있어, 문구가 아니라 SDK 의 인증 절차가 낸 오류만 센다.
 */
function signInFailureCode(error: unknown): McpConnectErrorCode | null {
    if (error instanceof Error && error.name === 'UnauthorizedError') return 'auth_required';
    const { code } = classifyConnectError(error);
    return code === 'redirect_uri_not_allowed' ? code : null;
}

/** 로그인에서 막힌 마지막 도구 호출 — 목록은 공개하고 호출에만 로그인을 요구하는 서버는 연결 상태로 알 수 없다. */
export class SignInBlock {
    private blocked: { tool: string; code: McpConnectErrorCode } | null = null;

    clear(): void {
        this.blocked = null;
    }

    /** 막혔던 도구가 됐으면 지운다. 로그인이 필요 없는 다른 도구의 성공은 풀렸다는 뜻이 아니다. */
    succeeded(tool: string): void {
        if (this.blocked?.tool === tool) this.blocked = null;
    }

    failed(tool: string, error: unknown): void {
        const code = signInFailureCode(error);
        if (code) this.blocked = { tool, code };
    }

    status(): { signInCode?: McpConnectErrorCode } {
        return this.blocked ? { signInCode: this.blocked.code } : {};
    }
}

/**
 * 깨진 npx 캐시(`broken_runner_cache`)로 판정되는 연결 실패에서 — 출력에 적힌 npm 캐시 폴더와 지울 폴더 이름
 * (`_npx/` 바로 아래 16진 해시 한 단계). 아니면 null. 길이 상한(분류 결과의 message)을 적용하기 전 원문의 서버 출력
 * 부분에서만 뽑고, 폴더 이름은 16진 한 단계인지 다시 본다(경로 탈출 금지).
 */
export function brokenNpxCache(error: unknown): { cacheDir: string; entry: string } | null {
    if (classifyConnectError(error, { remote: false }).code !== 'broken_runner_cache') return null;
    const raw = errorText(error);
    const m = MCP_NPX_BROKEN_CACHE_RE.exec(raw.slice(raw.indexOf(STDERR_MARK) + STDERR_MARK.length));
    return m && MCP_NPX_CACHE_ENTRY_RE.test(m[2]) ? { cacheDir: m[1], entry: m[2] } : null;
}

/** 연결 시도가 던진 것 → 밖으로 내보낼 오류. 우리가 거절한 것(권한·정책)은 그대로 둔다 */
export function connectFailure(error: unknown, options?: { remote?: boolean }): AppError {
    return error instanceof AppError ? error : new McpConnectError(classifyConnectError(error, options), error);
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
