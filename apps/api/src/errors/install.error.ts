/**
 * InstallError — 설치(주소 해석·계획·적용)의 거절. HTTP 상태는 코드로 정해진다.
 *
 * 원본 조회 계층(agents/git-ingest)은 `CODE: 메시지` 문자열 오류를 던진다 — `toInstallError` 가 이 형식을 읽어 코드·문구로 나눈다.
 * @module errors/install.error
 */
import { UPSTREAM_FAILED_STATUS } from '../config/constants';
import { SSRF_BLOCKED_PREFIX } from '../config/security';
import { AppError } from '../utils/error-handler';

/** 코드별 HTTP 상태 — 표에 없으면 400(요청을 고치면 되는 거절) */
const INSTALL_ERROR_STATUS: Readonly<Record<string, number>> = {
    LOCAL_SOURCE_ADMIN_ONLY: 403,
    EXTENSION_INGEST_DISABLED: 403,
    TEMPLATE_NOT_ALLOWED: 403,
    TEMPLATE_NOT_FOUND: 404,
    REPO_NOT_FOUND: 404,
    OCI_NOT_FOUND: 404,
    INTERNAL_BUNDLE_NOT_FOUND: 404,
    PATH_NOT_FOUND: 404,
    GIT_REF_NOT_FOUND: 404,
    PACKAGE_NOT_FOUND: 404,
    REGISTRY_SERVER_NOT_FOUND: 404,
    INSTALL_PLAN_NOT_FOUND: 404,
    EXTENSION_NOT_FOUND: 404,
    CATALOG_SOURCE_NOT_FOUND: 404,
    INSTALL_PLAN_APPLIED: 409,
    INSTALL_PLAN_STALE: 409,
    EXTENSION_LIMIT_EXCEEDED: 409,
    SKILL_VERSION_EXISTS: 409,
    INSTALL_PLAN_EXPIRED: 410,
    INSTALL_PLAN_TOO_LARGE: 413,
    SKILL_FILE_TOO_LARGE: 413,
    REQUIRED_INPUT_MISSING: 422,
    GITHUB_RATE_LIMITED: 429,
    UPSTREAM_FETCH_FAIL: UPSTREAM_FAILED_STATUS,
    ARCHIVE_FETCH_FAIL: UPSTREAM_FAILED_STATUS,
    OCI_FETCH_FAIL: UPSTREAM_FAILED_STATUS,
    PACKAGE_LOOKUP_FAILED: UPSTREAM_FAILED_STATUS,
    REGISTRY_UNAVAILABLE: UPSTREAM_FAILED_STATUS,
    REMOTE_UNREACHABLE: UPSTREAM_FAILED_STATUS,
    COMPONENT_STORE_UNAVAILABLE: 503,
};

export class InstallError extends AppError {
    constructor(readonly installCode: string, message: string) {
        super(message, INSTALL_ERROR_STATUS[installCode] ?? 400, true, installCode);
        this.name = 'InstallError';
    }
}

export interface MissingInput { componentId: string; key: string }

/** 필수 입력이 비었다 — 어느 칸인지 함께 알린다 */
export class InstallInputMissingError extends InstallError {
    constructor(readonly missing: readonly MissingInput[]) {
        super('REQUIRED_INPUT_MISSING', `필수 입력이 비어 있습니다: ${missing.map((m) => m.key).join(', ')}`);
        this.name = 'InstallInputMissingError';
    }
}

const CODED_MESSAGE_RE = /^([A-Z][A-Z0-9_]{2,})(?::\s*([\s\S]*))?$/;

/** 원본 조회 계층의 `CODE: 메시지` 오류를 InstallError 로. 이미 상태가 있는 오류(AppError)와 형식이 다른 오류는 그대로 둔다 */
export function toInstallError(e: unknown): unknown {
    if (e instanceof AppError || !(e instanceof Error)) return e;
    const m = CODED_MESSAGE_RE.exec(e.message);
    return m ? new InstallError(m[1], m[2]?.trim() || m[1]) : e;
}

/**
 * 원본을 받다 난 오류 — 코드가 없는 것(연결 실패·시간 초과·내부 주소 차단)에 코드를 붙인다. 이미 코드가 있으면 그대로 둔다.
 */
export function sourceReadError(e: unknown, url: string): unknown {
    const message = (e as { message?: unknown } | null | undefined)?.message;
    if (e instanceof AppError || typeof message !== 'string' || CODED_MESSAGE_RE.test(message)) return e;
    if (message.startsWith(SSRF_BLOCKED_PREFIX)) return new InstallError('SOURCE_BLOCKED', '내부·사설 주소는 설치 원본으로 쓸 수 없습니다');
    // 주소의 `?…` 에는 접근 값이 있을 수 있다
    return new InstallError('UPSTREAM_FETCH_FAIL', `원본을 읽지 못했습니다(${message}): ${url.split('?')[0]}`);
}
