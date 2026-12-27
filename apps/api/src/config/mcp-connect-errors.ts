/**
 * MCP 연결 실패 원인 분류표 (L2 config).
 *
 * 배경 — 원격 MCP 서버(streamable-http/sse)가 OAuth 를 요구하면 연결이 401 로 실패하는데,
 * 실패한 client 는 풀에 등록되지 않아 목록 API 가 `connectionError: null` 을 돌려주고
 * 화면에는 그냥 "연결 안 됨"으로만 보였다. 승인은 성공했는데 도구가 영원히 0개인 상태를
 * 사용자가 알아챌 방법이 없었다 (2026-08-25 라이브 확인: Linear·Asana·Slack·Figma·Atlassian).
 *
 * 여기서는 **패턴 → 코드** 대응만 둔다. 문구는 프론트 i18n(`install.connection.reason.*`)이
 * 담당한다 — 백엔드가 한국어 문장을 만들면 다국어에서 다시 갈라진다.
 *
 * @module config/mcp-connect-errors
 */
import { MCP_NPX_BROKEN_CACHE_RE } from './mcp-runner-cache';

/** 연결 실패 원인 코드 — 프론트 i18n 키와 1:1 대응한다. */
export type McpConnectErrorCode =
    | 'auth_required'
    | 'sign_in_unsupported'
    | 'redirect_uri_not_allowed'
    | 'not_found'
    | 'unreachable'
    | 'timeout'
    | 'protocol'
    | 'sandbox_required'
    | 'plugin_var_unsupported'
    | 'process_exited'
    | 'broken_runner_cache'
    | 'unknown';

/** 로그인 서버가 클라이언트 등록을 받지 않는다(SDK 문구) — 로그인을 눌러도 풀리지 않는다. 429·5xx 로 거절한 것은 잠깐의 장애다 */
const SIGN_IN_UNSUPPORTED_RE = /does not support dynamic client registration|dynamic client registration rejected \(HTTP 4(?!08|25|29)\d\d\)/i;

/**
 * 판정 규칙 — **위에서부터 먼저 맞는 것**을 채택한다(순서가 곧 우선순위).
 *
 * 원문 메시지는 SDK/fetch/Node 가 만들어 형태가 제각각이라 정규식으로 본다.
 * 401/403 을 최우선에 두는 이유: 인증 문제는 사용자가 할 수 있는 조치가 명확한데
 * "연결 실패"로 뭉뚱그리면 재시도만 반복하게 된다.
 */
export const MCP_CONNECT_ERROR_RULES: readonly { code: McpConnectErrorCode; pattern: RegExp }[] = [
    // 사용자 MCP 서버 격리 거부(mcp-runtime sandbox-docker 의 MCP_SANDBOX_REQUIRED·MCP_SANDBOX_EGRESS_REQUIRED 문구) — 관리자가 Docker·샌드박스·egress 프록시를 갖춰야 한다.
    { code: 'sandbox_required', pattern: /MCP_SANDBOX_REQUIRED|사용자 MCP 서버는 격리 없이 실행하지 않습니다|MCP_SANDBOX_EGRESS_REQUIRED|egress 프록시 없이 실행하지 않습니다/ },
    // 이 환경이 값을 줄 수 없는 플러그인 경로 변수(runtime-ports/plugin-path-vars) — 실행 전에 거절된다.
    { code: 'plugin_var_unsupported', pattern: /PLUGIN_VAR_UNSUPPORTED/ },
    // 동적 등록에서 콜백 주소(redirect_uri)만 거절된 것 — 계정·입력값 문제가 아니라
    // 상대 인증 서버가 이 서버의 콜백 주소를 허용하지 않는 것이다. 일반 등록 거절보다 먼저 본다.
    { code: 'redirect_uri_not_allowed', pattern: /dynamic client registration rejected[\s\S]{0,300}invalid_redirect_uri|invalid_redirect_uri[\s\S]{0,300}dynamic client registration/i },
    // 등록 거절 문구에도 403 이 들어 있다 — 인증보다 먼저 본다
    { code: 'sign_in_unsupported', pattern: SIGN_IN_UNSUPPORTED_RE },
    { code: 'auth_required', pattern: /\b(401|403)\b|unauthorized|forbidden|invalid_token|missing_token|access token|authorization header/i },
    { code: 'not_found', pattern: /\b404\b|not found/i },
    { code: 'timeout', pattern: /timeout|timed out|ETIMEDOUT|ESOCKETTIMEDOUT/i },
    { code: 'unreachable', pattern: /ECONNREFUSED|ENOTFOUND|EHOSTUNREACH|ENETUNREACH|ECONNRESET|fetch failed|socket hang up/i },
    { code: 'protocol', pattern: /jsonrpc|protocol|invalid.*(response|message)|unexpected token|parse/i },
];

/**
 * 서버 출력(stderr)에서만 판정하는 규칙 — 오류 문구(앞부분)가 위 규칙 어디에도 걸리지 않았을 때, 종전의 `process_exited`
 * 자리에서만 본다(출력 속 낱말이 앞부분의 원인 코드를 바꾸지 않게). 위에서부터 먼저 맞는 것.
 */
export const MCP_STDERR_ERROR_RULES: readonly { code: McpConnectErrorCode; pattern: RegExp }[] = [
    // npx 설치가 끊겨 `_npx/<해시>/` 에 package.json 이 없다 — 감독기가 그 폴더만 치우고 한 번 다시 띄운다(config/mcp-runner-cache)
    { code: 'broken_runner_cache', pattern: MCP_NPX_BROKEN_CACHE_RE },
];

/** 원문 메시지를 화면에 실어 보낼 때의 길이 상한 — 스택/HTML 본문이 통째로 새는 것을 막는다. */
export const MCP_CONNECT_ERROR_MAX_CHARS = 300;
/** 오류 문구에서 살펴보는 길이 — 상대가 준 본문은 길이 제한이 없다 */
export const MCP_CONNECT_ERROR_SCAN_CHARS = 4000;
/** 상대가 웹 페이지·XML 로 답한 본문의 시작 */
export const MCP_ERROR_MARKUP_RE = /<(?:!doctype|\?xml|html|head|body)\b[\s\S]*$/i;
export const MCP_ERROR_PAGE_TITLE_RE = /<title[^>]{0,200}>([^<]{0,200})/i;

/** 연결 중 종료한 stdio 서버의 출력에서 오류 줄을 고르는 기준 — 배너·안내문 대신 원인 줄을 남긴다. */
export const MCP_STDERR_CAUSE_RE = /error|exception|cannot|could not|no such|not found|denied|failed|missing|required/i;
/** 원인을 담지 않는 상투 문구 줄(npm 꼬리 안내) — 고르지 않는다. */
export const MCP_STDERR_NOISE_RE = /complete log of this run|not being able to find a file|log files were not written|rerun the command|^npm error (code|syscall|path|errno|enoent)?\s*(-?\d+|[A-Z]+|lstat|open|mkdir)?$/i;
/** 오류 문구에 붙이는 서버 출력 길이 상한 */
export const MCP_STDERR_SUMMARY_MAX_CHARS = 220;
