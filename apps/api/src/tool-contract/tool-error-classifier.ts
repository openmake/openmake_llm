/**
 * ============================================================
 * Tool Error Classifier — 도구 실행 에러 분류 + 교정 힌트
 * ============================================================
 *
 * Harness Engineering 원칙 적용:
 * - Cursor harness 블로그: tool 에러를 invalid args / unexpected environment /
 *   provider error 로 분류하면 모델 실수와 인프라 장애를 구분해 같은 모델에서도
 *   에러를 10배 줄일 수 있다.
 * - Ryan Lopopolo (OpenAI, "Harness Engineering"): 에러 메시지는 모델·사람이
 *   다음에 무엇을 해야 할지 알 수 있는 actionable remediation 을 담아야 한다.
 *
 * 이 모듈은 ToolRouter 가 반환하는 raw 에러 메시지를 카테고리로 분류하고,
 * 모델에게 줄 한국어 교정 가이드(hint)와 재시도 가능 여부를 산출합니다.
 * 부수효과 없는 순수 함수로 — 어디서든 재사용 가능합니다.
 *
 * @module mcp/tool-error-classifier
 */
import { TOOL_ARG_BLOCK_HEADS } from '../prompts/tool-arg-block-notices';
import { TOOL_CIRCUIT_OPEN_MARK, TOOL_POLICY_DENIAL_MARKS } from '../prompts/tool-denial-notices';
import { unknownOutcomeCategory } from '../prompts/tool-outcome-notices';
import { TOOL_ERROR_CLASSIFY_LIMITS } from '../config/runtime-limits';
import { SSRF_BLOCKED_PREFIX } from '../config/security';

/** 도구 실행 에러 카테고리 */
export type ToolErrorCategory =
    | 'timeout' // 제한 시간 초과 (일시적)
    | 'not_found' // 도구/리소스 미존재 (영구)
    | 'permission' // 접근 권한 없음 (영구)
    | 'invalid_args' // 입력 인자 스키마 불일치 (모델 실수, 영구)
    | 'rate_limit' // 요청 한도 초과 (일시적)
    | 'provider' // 외부 서비스/네트워크 장애 (일시적)
    | 'output_truncated' // 출력 과대로 잘림 (영구)
    | 'aborted' // 호출자(사용자·상위 작업)가 중단 — 도구 장애가 아니다. 메시지가 아니라 중단 신호로만 정한다
    | 'execution'; // 그 외 일반 실행 오류

/** 에러 분류 결과 */
interface ToolErrorClassification {
    /** 분류된 카테고리 */
    category: ToolErrorCategory;
    /** 일시적 장애로 재시도 시 해소될 수 있는가 (모델/상위 계층 판단 보조) */
    retryable: boolean;
    /** 모델에게 줄 다음 행동 교정 가이드 (actionable remediation) */
    hint: string;
}

/** 글 판정 — 정규식(RegExp)이거나 같은 꼴의 선형 판정 함수 */
export interface TextMatcher {
    test(text: string): boolean;
}

/**
 * 카테고리별 매칭 규칙 (순서 = 우선순위, 위에서부터 먼저 매칭).
 * No-Hardcoding: 키워드/정규식을 인라인하지 않고 이 명명 테이블에 외부화.
 */
export interface CategoryRule {
    readonly category: ToolErrorCategory;
    readonly pattern: TextMatcher;
    /** 이 규칙을 대기 전에 글에서 가리는 것 — 낱말이 든 인자·도구 이름 토큰(아래 identifierFragmentMask) */
    readonly mask?: (text: string) => string;
    readonly retryable: boolean;
    readonly hint: string;
}

const ASCII = { UNDERSCORE: 0x5f, HYPHEN: 0x2d } as const;
const isUpper = (c: number): boolean => c >= 0x41 && c <= 0x5a;
const isLower = (c: number): boolean => c >= 0x61 && c <= 0x7a;
const isDigit = (c: number): boolean => c >= 0x30 && c <= 0x39;
const isAlnum = (c: number): boolean => isUpper(c) || isLower(c) || isDigit(c);
const isJoiner = (c: number): boolean => c === ASCII.UNDERSCORE || c === ASCII.HYPHEN;
const isTokenChar = (c: number): boolean => isAlnum(c) || isJoiner(c);
/** 낱말 바로 뒤에 오면 오류 클래스 이름이다(`TimeoutError`·`UnauthorizedException`) — 고정 길이 앞부분에만 댄다 */
const ERROR_CLASS_SUFFIX = /^(?:Error|Exception)(?![A-Za-z0-9_])/;
const ERROR_CLASS_SUFFIX_SPAN = 'Exception'.length + 1;
/** 가린 토큰 자리에 넣는 글자 — 낱말 글자(\w)라 주변의 \b 경계가 원래 글과 같고, 어떤 규칙의 낱말도 만들지 않는다 */
const FRAGMENT_MARK = '_';

/**
 * 낱말이 식별자에 붙은 토큰을 가리는 함수 — 인자 이름·도구 이름·플래그이지 오류 문장이 아니다(2026-12-19).
 * 운영 v1.191.2: zod 인자 오류의 path `timeout_ms` 가 timeout 으로 읽혀 "재시도 가능" 이 붙었고 서킷이 셌다.
 *
 * 식별자로 보는 것: ① 낱말 앞이나 뒤가 `_`·`-`(snake·kebab·플래그 — `timeout_ms`·`set_timeout`·`--timeout`)
 * ② 소문자로 시작한 영숫자 낱말 안에 대문자로 붙음(lowerCamel — `requestTimeout`·`isForbidden`)
 * ③ 낱말로 시작해 바로 뒤에 대문자·숫자가 붙음(`timeoutMs`) — 단 `…Error`·`…Exception` 은 오류 클래스라 남긴다.
 * 그러면 낱말이 든 토큰(영숫자·`_`·`-` 이 이어진 것) 전체를 가린다 — `timeout_ms 초과` 의 `_ms` 가 남아 다른 낱말이 되지 않게.
 * 남기는 것: 낱말 그대로(`Request timeout`·`403 Forbidden`), 오류 클래스(`TimeoutError`·`ReadTimeout`·`UnauthorizedError`).
 *
 * ⚠️ 선형으로 돈다 — 낱말 자리는 고정 낱말 검색으로 찾고, 토큰 경계는 앞에서부터 한 번만 훑는다. 첫 구현의
 * `[\w-]*(…)[\w-]*` 는 긴 토큰 하나에서 시작 위치마다 끝까지 훑어 제곱으로 느렸다
 * (`a-` 20만 자 32초 — 이벤트 루프를 멈춘다, 검토 결함 2026-12-19).
 * @param words 소문자 낱말(영문자만)
 */
export function identifierFragmentMask(words: readonly string[]): (text: string) => string {
    const find = new RegExp(words.join('|'), 'gi');
    const capitalized = new Set(words.map((w) => w[0].toUpperCase() + w.slice(1)));
    const plain = new Set([...words, ...capitalized]);
    return (text: string): string => {
        const parts: string[] = [];
        let last = 0; // 가린 토큰의 끝 — 그 안의 낱말은 다시 보지 않는다
        let scanned = 0; // 토큰 시작을 찾느라 훑은 곳(한 글자는 한 번만 훑는다)
        let tokenStart = 0; // 낱말이 든 토큰(영숫자·`_`·`-`)의 시작
        let wordStart = 0; // 낱말이 든 영숫자 낱말의 시작(camel 판정)
        for (const m of text.matchAll(find)) {
            const start = m.index ?? 0;
            if (start < last) continue;
            const end = start + m[0].length;
            for (let i = scanned; i < start; i++) {
                const c = text.charCodeAt(i);
                if (!isTokenChar(c)) tokenStart = i + 1;
                if (!isAlnum(c)) wordStart = i + 1;
            }
            scanned = end;
            const before = text.charCodeAt(start - 1);
            const after = text.charCodeAt(end);
            const joined = isJoiner(before) || isJoiner(after);
            const camelInside = capitalized.has(m[0]) && isAlnum(before) && isLower(text.charCodeAt(wordStart));
            const camelTail = plain.has(m[0]) && !isAlnum(before) && (isUpper(after) || isDigit(after))
                && !ERROR_CLASS_SUFFIX.test(text.slice(end, end + ERROR_CLASS_SUFFIX_SPAN));
            if (joined || camelInside || camelTail) {
                let tokenEnd = end;
                while (tokenEnd < text.length && isTokenChar(text.charCodeAt(tokenEnd))) tokenEnd++;
                parts.push(text.slice(last, tokenStart), FRAGMENT_MARK);
                last = tokenEnd;
                scanned = tokenEnd;
                tokenStart = tokenEnd;
                wordStart = tokenEnd;
            }
        }
        if (last === 0) return text;
        parts.push(text.slice(last));
        return parts.join('');
    };
}

/**
 * 분류가 보는 글 조각 — 길면 앞 HEAD_CHARS 와 뒤 TAIL_CHARS 두 조각만(config TOOL_ERROR_CLASSIFY_LIMITS).
 * 도구 오류 글은 길 수 있고(큰 출력·base64) 분류는 이벤트 루프에서 돈다. 분류 신호는 거의 앞머리(서버가 붙인 오류 문장)에 있고
 * 끝에 붙는 경우(마지막 줄의 시간 초과 등)를 위해 뒤도 본다. 두 조각은 따로 대어 잘린 자리를 넘는 일치가 생기지 않게 하고,
 * 잘린 자리에 걸친 토큰(영숫자·`_`·`-`)은 버린다 — `14031` 이 잘려 `\b403\b` 처럼 읽히거나 `--timeout` 이 `timeout` 이 되지 않게.
 */
function classificationPieces(text: string): string[] {
    const { HEAD_CHARS, TAIL_CHARS } = TOOL_ERROR_CLASSIFY_LIMITS;
    if (text.length <= HEAD_CHARS + TAIL_CHARS) return [text];
    let headEnd = HEAD_CHARS;
    while (headEnd > 0 && isTokenChar(text.charCodeAt(headEnd)) && isTokenChar(text.charCodeAt(headEnd - 1))) headEnd--;
    let tailStart = text.length - TAIL_CHARS;
    while (tailStart < text.length && isTokenChar(text.charCodeAt(tailStart - 1)) && isTokenChar(text.charCodeAt(tailStart))) tailStart++;
    return [text.slice(0, headEnd), text.slice(tailStart)];
}

/** 정규식 `.` 이 넘지 않는 줄바꿈 글자 */
const LINE_BREAK = /[\n\r\u2028\u2029]/g;

/**
 * `/${first}.*${second}/` 와 같은 판정(first 뒤 같은 줄에 second)을 선형으로 — 정규식은 한 줄에 first 가 많으면
 * 시작 위치마다 줄 끝까지 훑고 되돌아와 제곱으로 느리다. first·second 에는 줄바꿈이 없어야 한다.
 */
function laterOnSameLine(first: string, second: string): TextMatcher {
    return {
        test(text: string): boolean {
            let nextSecond = -1; // 지금 위치 뒤의 가장 가까운 second(다시 찾지 않게 기억)
            let from = 0;
            for (;;) {
                const at = text.indexOf(first, from);
                if (at < 0) return false;
                const after = at + first.length;
                if (nextSecond < after) nextSecond = text.indexOf(second, after);
                if (nextSecond < 0) return false;
                LINE_BREAK.lastIndex = after;
                const lineEnd = LINE_BREAK.exec(text)?.index ?? text.length;
                if (nextSecond + second.length <= lineEnd) return true;
                from = lineEnd + 1;
            }
        },
    };
}

/** 판정 여럿 중 하나라도 맞으면 맞음 */
function anyOf(...matchers: readonly TextMatcher[]): TextMatcher {
    return { test: (text: string): boolean => matchers.some((m) => m.test(text)) };
}

/** 고정 글(표지) 중 하나가 들어 있으면 맞음 — 정규식이 아니라 부분 문자열 검색이라 선형이고 `(` 같은 글자도 그대로 본다 */
function containsAny(marks: readonly string[]): TextMatcher {
    return { test: (text: string): boolean => marks.some((m) => text.includes(m)) };
}

/** 권한·정책 거절 안내 — 일시 장애가 아니고, 도구 자체가 아니라 그 호출(인자·리소스)이 거절됐을 수 있다 */
const PERMISSION_HINT = '권한 또는 보안 정책으로 거절된 호출입니다(일시 장애가 아니라서 같은 호출을 반복해도 결과가 같습니다). '
    + '허용되는 인자·리소스로 바꾸거나 다른 접근 방식을 시도하세요.';
const INVALID_ARGS_HINT = '입력 인자가 도구 스키마와 맞지 않습니다. 필수 필드와 형식을 점검하여 인자를 수정한 뒤 다시 호출하세요.';
const PROVIDER_HINT = '외부 서비스/제공자 측 일시 장애로 보입니다. 잠시 후 재시도하거나 대체 도구를 사용하세요.';
/** OAuth 동적 등록에서 콜백 주소만 거절된 것 — 인자·계정 문제가 아니다 */
const REDIRECT_URI_NOT_ALLOWED: TextMatcher = {
    test: (text: string): boolean => {
        const lower = text.toLowerCase();
        return lower.includes('dynamic client registration') && lower.includes('invalid_redirect_uri');
    },
};
const REDIRECT_URI_HINT = '상대 인증 서버가 이 서버의 콜백 주소를 허용하지 않습니다. '
    + '상대 운영자의 허용이나 사전 등록된 client_id가 필요합니다. 인자를 바꿔 다시 호출해도 결과가 같습니다.';

/**
 * 구조가 분명한 인자 검증 실패 — 낱말 규칙(권한·시간 초과 …)보다 먼저 본다. 검증 글에는 인자 이름이 그대로 실려
 * (`"path": ["timeout_ms"]`) 낱말 규칙에 걸리기 쉽다. 실제로 오는 꼴:
 *  - MCP SDK 1.x 서버 입력 검증: `MCP error -32602: Input validation error: Invalid arguments for tool <도구>: [zod issues]`
 *  - zod 메시지를 그대로 싣는 서버(desktop-commander 등): `[ { "code": "invalid_type", … } ]` — zod v3·v4 issue code
 *  - JSON-RPC -32602 일반 문구 `Invalid params`, pydantic(FastMCP) `1 validation error for …` / `Field required [type=missing`
 *  - 디스패처의 내장 도구 필수 인자 검증 `필수 인자 누락 (…)`
 */
const ARG_VALIDATION_FAILURE = new RegExp([
    'input validation error',
    'invalid arguments for tool',
    '\\binvalid_arguments\\b',
    '\\binvalid params\\b',
    '"code"\\s*:\\s*"(?:invalid_[a-z_]+|unrecognized_keys|too_small|too_big|not_multiple_of|not_finite)"',
    '\\b\\d+ validation errors? for ',
    'field required \\[type=missing',
    '필수 인자 누락',
].join('|'), 'i');

/**
 * 실행 전 정책 거절 표지 — 정책이 그 호출을 거절했다(도구 오류도, 인자 형식 오류도 아니다). 문구를 만드는 곳의 상수를 그대로 읽는다:
 * 보안 실행기의 인자 차단 머리(prompts/tool-arg-block-notices), 디스패처의 역할 게이트·정책 훅·반출 관문(prompts/tool-denial-notices),
 * SSRF 가드의 차단 머리(config/security — 도구가 `스크래핑 실패: SSRF blocked: …` 처럼 감싸도 본다).
 * 머리에 도구 이름이 실려(`browser_network_requests`) 낱말 규칙보다 먼저 본다.
 */
const POLICY_DENIAL = containsAny([
    ...Object.values(TOOL_ARG_BLOCK_HEADS), ...Object.values(TOOL_POLICY_DENIAL_MARKS), SSRF_BLOCKED_PREFIX,
]);
/** 서킷 차단 표지(prompts/tool-denial-notices) — 반복 실패로 잠시 막은 것이라 정책 거절이 아니고 일시 장애다 */
const CIRCUIT_OPEN = containsAny([TOOL_CIRCUIT_OPEN_MARK]);

const UNKNOWN_OUTCOME_HINT = '이미 실행됐을 수 있습니다. 같은 호출을 바로 반복하지 말고 대상의 현재 상태부터 확인하세요.';

/** 규칙 표 — 시험이 규칙마다 긴 글(20만 자) 처리 시간을 잰다(되추적 정규식이 섞이지 않게) */
export const CATEGORY_RULES: readonly CategoryRule[] = [
    {
        category: 'invalid_args',
        pattern: ARG_VALIDATION_FAILURE,
        retryable: false,
        hint: INVALID_ARGS_HINT,
    },
    {
        category: 'permission',
        pattern: POLICY_DENIAL,
        retryable: false,
        hint: PERMISSION_HINT,
    },
    {
        category: 'provider',
        pattern: CIRCUIT_OPEN,
        retryable: true,
        hint: PROVIDER_HINT,
    },
    {
        // invalid·400 이 들어 있어 invalid_args 로 읽히기 쉽다 — 콜백 주소 거절은 인자 문제가 아니다
        category: 'permission',
        pattern: REDIRECT_URI_NOT_ALLOWED,
        retryable: false,
        hint: REDIRECT_URI_HINT,
    },
    {
        category: 'permission',
        pattern: /권한\s*없음|🔒|접근 권한이 없는|permission denied|forbidden|unauthorized|\b401\b|\b403\b/i,
        mask: identifierFragmentMask(['forbidden', 'unauthorized']),
        retryable: false,
        hint: PERMISSION_HINT,
    },
    {
        category: 'rate_limit',
        pattern: /rate limit|too many requests|\b429\b|요청 한도|quota exceeded/i,
        retryable: true,
        hint: '요청 한도에 도달했습니다. 잠시 후 재시도하거나 호출 빈도를 줄이세요.',
    },
    {
        category: 'timeout',
        pattern: /타임아웃|timed?\s*out|timeout|ETIMEDOUT|ms\s*초과|deadline exceeded/i,
        mask: identifierFragmentMask(['timeout']),
        retryable: true,
        hint: '도구가 제한 시간 내 응답하지 않았습니다. 범위를 더 좁혀 재시도하거나 대체 도구를 사용하세요.',
    },
    {
        category: 'not_found',
        pattern: /찾을 수 없습니다|not found|ENOENT|no such|존재하지 않|\b404\b/i,
        retryable: false,
        hint: '대상 도구 또는 리소스가 존재하지 않습니다. 이름·경로를 확인하거나 사용 가능한 도구 목록을 다시 확인하세요.',
    },
    {
        category: 'output_truncated',
        // 종전 /출력이 .*잘렸|초과하여 잘렸|truncated|출력 크기/i 와 같은 판정 — `출력이 .*잘렸` 은 한 줄에 `출력이 ` 가 많으면
        // 제곱으로 되추적해(20만 자 약 6초) 같은 줄 판정 함수로 바꿨다(2026-12-19 검토 결함)
        pattern: anyOf(laterOnSameLine('출력이 ', '잘렸'), /초과하여 잘렸|truncated|출력 크기/i),
        retryable: false,
        hint: '출력이 너무 커서 잘렸습니다. 더 구체적인 질의로 범위를 좁혀 다시 호출하세요.',
    },
    {
        category: 'invalid_args',
        pattern: /invalid|유효하지 않|필수|required|missing (?:param|argument|field|required)|스키마|schema|\b400\b|bad request|필요합니다/i,
        retryable: false,
        hint: INVALID_ARGS_HINT,
    },
    {
        category: 'provider',
        pattern: /\b5\d\d\b|upstream|bad gateway|service unavailable|ECONNREFUSED|ECONNRESET|socket hang up|fetch failed|ENOTFOUND|EAI_AGAIN|EHOSTUNREACH|ENETUNREACH|network|연결|connect/i,
        retryable: true,
        hint: PROVIDER_HINT,
    },
];

/** 매칭 실패 시 기본 분류 */
const DEFAULT_CLASSIFICATION: ToolErrorClassification = {
    category: 'execution',
    retryable: false,
    hint: '도구 실행 중 오류가 발생했습니다. 인자를 점검하거나 다른 접근 방식을 시도하세요.',
};

/**
 * 호출자 중단 분류(#1472) — 메시지 패턴이 아니라 호출자의 AbortSignal 상태로 정한다(tool-dispatch).
 * 도구가 "aborted" 를 말해도 신호가 살아 있으면 도구 쪽 실패이므로 CATEGORY_RULES 에 넣지 않는다.
 */
export const ABORTED_CLASSIFICATION: ToolErrorClassification = {
    category: 'aborted',
    retryable: false,
    hint: '요청이 중단되어 도구 호출을 시작하지 않았거나 중간에 멈췄습니다. 같은 호출을 다시 시도하지 마세요.',
};

/**
 * 도구 실패 시 환각(추측·날조) 방지 지시.
 *
 * 근거: 검색/조회 도구가 모두 실패하면 모델이 parametric 지식으로 폴백하며
 *   확인되지 않은 사실을 지어내는 회귀가 라이브 적대적 테스트에서 재현됨
 *   (예: 존재하지 않는 인물/CVE 를 도구 실패 후 상세히 날조). 기존 hint 들은
 *   remediation(재시도·대체도구)만 안내할 뿐 "지어내지 말라"는 지시가 없어
 *   대체 도구까지 실패하면 방어선이 사라졌다. 모든 도구 오류 결과에 이 지시를
 *   덧붙여, 도구로 확인 못 한 정보는 날조 대신 "확인 불가"를 명시하게 한다.
 */
const ANTI_FABRICATION_GUIDANCE =
    '⚠️ 이 정보를 도구로 확인하지 못했다면 사실을 추측하거나 지어내지 마세요. ' +
    '확인할 수 없다는 점을 사용자에게 명확히 알리고, 정확한 답을 위해 필요한 정보를 요청하세요.';

/** 원문 뒤에 붙는 모델용 안내의 시작 */
const GUIDANCE_HEAD = '\n[오류 유형: ';

/**
 * 연결 자체가 죽었음을 뜻하는 에러 신호 패턴.
 *
 * stdio 컨테이너가 죽거나(exit 미감지) streamable-http 세션이 무효화되면 풀에
 * 남은 client 는 status='connected' 로 남아 sync 로는 사망을 감지할 수 없고,
 * 실제 callTool 실패만이 확정 신호다. 이 패턴에 걸리면 상위(tool-router)가
 * 죽은 client 를 풀에서 evict → 다음 ensureUserServers 가 fresh respawn 하여
 * "컨테이너 死 → 앱 재시작 전까지 도구 영구 불능" self-heal 갭을 해소한다.
 */
const CONNECTION_DEATH_PATTERN =
    /not connected|session not found|connection closed|transport closed|client closed|ECONNREFUSED|ECONNRESET|socket hang up|EPIPE|broken pipe/i;

/**
 * 에러 메시지가 "연결 사망"(재연결/respawn 필요) 신호인지 판별합니다.
 * 순수 함수 — tool-router 의 evict-on-error self-heal 에서 사용.
 */
export function isConnectionDeathError(message: string): boolean {
    return CONNECTION_DEATH_PATTERN.test(message ?? '');
}

/**
 * raw 에러 메시지를 카테고리로 분류합니다.
 *
 * @param message - 도구가 반환했거나 throw 된 에러 메시지
 * @returns 카테고리 + 재시도 가능 여부 + 교정 힌트
 */
export function classifyToolError(message: string): ToolErrorClassification {
    // 이미 안내가 붙은 글(안쪽 도구의 실패를 바깥 도구가 그대로 돌려준 경우 — mcp_call)은 원문만 본다.
    // 붙은 안내 문장의 낱말이 분류를 바꾸지 않고, 안쪽 분류와 같게 읽힌다. 긴 글은 앞·뒤 일부만 본다.
    const raw = message ?? '';
    const guidanceAt = raw.indexOf(GUIDANCE_HEAD);
    const pieces = classificationPieces(guidanceAt >= 0 ? raw.slice(0, guidanceAt) : raw);
    // 결과를 알 수 없는 호출 — 분류는 끝난 사유대로 두고, 재시도를 권하지 않는 것과 안내만 따로 붙인다
    const unknownOutcome = pieces.map(unknownOutcomeCategory).find(Boolean);
    if (unknownOutcome) return { category: unknownOutcome, retryable: false, hint: UNKNOWN_OUTCOME_HINT };
    for (const rule of CATEGORY_RULES) {
        if (pieces.some((piece) => rule.pattern.test(rule.mask ? rule.mask(piece) : piece))) {
            return { category: rule.category, retryable: rule.retryable, hint: rule.hint };
        }
    }
    return { ...DEFAULT_CLASSIFICATION };
}

/**
 * 분류 결과를 모델에게 전달할 에러 텍스트로 포맷합니다.
 * 원문 메시지를 보존하면서 카테고리·재시도 가능성·교정 힌트를 덧붙입니다.
 * 이미 안내가 붙은 글이면 그대로 돌려준다 — mcp_call 처럼 안쪽 도구의 실패를 바깥 디스패처가 다시 감쌀 때
 * `[오류 유형]` 과 환각 방지 지시가 두 번 붙던 것을 막는다(2026-12-19).
 *
 * @param rawMessage - 원본 에러 메시지
 * @param classification - classifyToolError 결과 (생략 시 내부 계산)
 * @returns 모델 친화적 에러 텍스트
 */
export function formatToolError(
    rawMessage: string,
    classification?: ToolErrorClassification
): string {
    if ((rawMessage ?? '').includes(GUIDANCE_HEAD)) return rawMessage;
    const c = classification ?? classifyToolError(rawMessage);
    const retryLabel = c.retryable ? ', 재시도 가능' : '';
    return `${rawMessage}${GUIDANCE_HEAD}${c.category}${retryLabel}] ${c.hint}\n${ANTI_FABRICATION_GUIDANCE}`;
}

/** 모델에게 준 오류 글에서 원문만 — 모델 없이 사용자에게 그대로 보일 때 쓴다 */
export function toolErrorMessage(text: string): string {
    return text.replace(/^Error:\s*/, '').split(GUIDANCE_HEAD)[0];
}
