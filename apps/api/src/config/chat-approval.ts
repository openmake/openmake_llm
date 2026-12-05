/**
 * 채팅 도구 승인(W3 S3) — 채팅 도구 루프가 도구를 실행하기 전 사람의 승인을 받을지 정하는 설정.
 * 정책 값과 판정 규칙은 agent-task 와 같다(`config/task-sandbox` 의 all/high-risk/none, `config/tool-policy` 의 위험 등급).
 * 미설정이면 운영(production)은 high-risk, 개발·테스트는 none — 종전 채팅 동작을 개발 환경에서 바꾸지 않는다.
 *
 * @module config/chat-approval
 */
import type { TaskSandboxApprovalPolicy } from './task-sandbox';
import { boolEnvDefault, isProductionEnv } from './secure-defaults';

/** PURE: env 승인 정책 — 'all'|'high-risk'|'none' 만 받고 그 밖은 undefined(기본을 쓰게). */
export function parseApprovalPolicy(raw: string | undefined): TaskSandboxApprovalPolicy | undefined {
    return raw === 'all' || raw === 'high-risk' || raw === 'none' ? raw : undefined;
}

/** PURE: 양의 정수면 그 값, 아니면(미설정·숫자 아님·0 이하) fallback. */
function positiveIntOr(raw: string | undefined, fallback: number): number {
    const n = parseInt(raw || '', 10);
    return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** PURE: 0 이상의 정수면 그 값(0 = 그 상한을 끈다), 아니면(미설정·숫자 아님·음수) fallback. */
function nonNegativeIntOr(raw: string | undefined, fallback: number): number {
    const n = parseInt(raw ?? '', 10);
    return Number.isFinite(n) && n >= 0 ? n : fallback;
}

/**
 * 오염 문맥에서도 taint 로 묻지 않는 내장 조회 도구(기본) — 모델이 정하는 입력이 검색어·주장 문장·이름·id 뿐인 읽기성 조회다.
 * 스펙 S3 의 "외부 출력 뒤 쓰기 도구는 승인" 보다 넓게 묻지 않게 한다(검색 2회부터 매번 카드가 뜨는 승인 피로 방지).
 * ⚠️ 모델이 임의의 URL·경로를 넘기는 도구(extract_webpage·web_scrape, image_path 를 받는 vision_ocr·analyze_image 등)는 넣지 않는다 —
 * 오염된 문맥에서는 그 인자가 유출 통로가 된다. 집합에 있어도 도구 자체의 등급이 정책상 승인 대상이면 그대로 묻는다(등급표 불변).
 */
const DEFAULT_TAINT_EXEMPT_TOOLS = ['web_search', 'fact_check', 'load_skill', 'agent_task_list', 'agent_task_get'] as const;

/** PURE: 쉼표 목록 env — 미설정이면 기본, 설정했으면(빈 값 포함) 그 목록으로 바꾼다(빈 값 = 예외 없음). */
export function parseToolNameSet(raw: string | undefined, fallback: readonly string[]): ReadonlySet<string> {
    if (raw === undefined) return new Set(fallback);
    return new Set(raw.split(',').map((s) => s.trim()).filter(Boolean));
}

/**
 * 오염 문맥에서도 **사용자가 이 메시지에 적은 주소(그 아래 페이지)** 를 읽을 때는 taint 로 묻지 않는 페이지 읽기 도구(기본) — 인자 `url` 이 읽을 곳이다.
 * taint 승인의 목적은 외부 내용(검색 결과·읽은 페이지)에 심긴 지시가 모델에게 **새로 고르게 한** 주소로 대화 내용을 내보내는 것을 막는 데 있다.
 * 사용자가 직접 준 곳은 외부 내용을 보고 고른 곳이 아니다 — 설치 준비의 "적은 주소는 새 곳이 아니다"(#2138)와 같은 규칙.
 * 범위는 `config/message-urls.isWithinMessageUrls`(같은 호스트 + 적은 경로와 같거나 그 아래 — 하위 도메인·다른 경로는 아니다).
 * 2026-12-05 운영: "https://forum.cosmos.network 과 https://x.com/cosmoshub 를 조사해서 …" 에서 첫 읽기 뒤 같은 포럼의 다음 페이지 읽기가
 * 승인 카드를 2분 기다리다 만료됐고, 그 뒤 읽기는 모두 대기 없이 거절됐다.
 * ⚠️ taint 판정만 바꾼다 — 도구 자체의 등급이 정책상 승인 대상이면(정책 all 의 external) 그대로 묻고, 읽은 결과는 여전히 대화를 오염시킨다.
 */
const DEFAULT_USER_URL_READ_TOOLS = ['extract_webpage', 'web_scrape'] as const;

/**
 * 오염 문맥에서도 **이 답변에서 검색 provider 가 돌려준 결과 주소와 정확히 같은 주소** 를 읽을 때는 taint 로 묻지 않는 페이지 읽기 도구(기본) — 인자 `url` 이 읽을 곳이다.
 * 결과 주소는 모델이 외부 내용을 본 뒤 지어낸 것이 아니라 provider 가 정한 것이라 새 데이터를 실어 나를 수 없다(쿼리·경로·하위 경로가 하나라도 다르면 다른 주소 —
 * `config/message-urls.exactUrlKey`). 근거로 삼는 결과는 **오염 전에 고른 검색어** 의 결과뿐이다 — 사전 주입 검색·오케스트레이터 `web.search`·오염 전에 부른
 * `SEARCH_RESULT_TOOLS`. 오염 뒤의 검색은 검색어를 외부 내용이 고르게 할 수 있어(`site:<공격자 사이트> <비밀>` → 공격자 페이지가 결과) 근거가 아니고,
 * 읽은 페이지가 등록한 출처(`readPage` — 리디렉션 끝 주소)도 근거가 아니다.
 * 2026-12-05 운영 v1.162.10: "오늘 한국 주요 뉴스 3가지" 에서 `web_search` 결과(출처 29번)의 기사 주소를 그대로 읽는 `extract_webpage` 가 승인 카드를 2분 기다렸다
 * (카드를 못 그리는 iOS·REST 는 바로 거절). 사용자 결정 "자동승인".
 * ⚠️ taint 판정만 바꾼다 — 정책 all 은 그대로 묻고, 읽은 결과는 여전히 대화를 오염시킨다.
 */
const DEFAULT_SEARCH_RESULT_READ_TOOLS = DEFAULT_USER_URL_READ_TOOLS;

/**
 * 결과 주소를 위 완화의 근거로 쓰는 검색 도구 — 결과가 검색 provider 가 준 주소 목록(구조화 출처 `sources`)인 도구.
 * 결과 주소를 출처로 내지 않는 조회(fact_check·research_topic)와 읽은 페이지를 출처로 내는 도구(extract_webpage·web_scrape)는 아니다.
 * 운영에서 넓힐 값이 아니라(넓히면 근거가 바뀐다) env 로 받지 않는다.
 */
const SEARCH_RESULT_TOOLS: ReadonlySet<string> = new Set(['web_search']);

/**
 * 오염 뒤 검색어 규칙 — 예외 도구(TAINT_EXEMPT_TOOLS: web_search·fact_check)는 오염 뒤에도 묻지 않고 나가서, 외부 내용에 심긴 지시가 대화 속 내용을
 * 검색어에 실어 검색 provider(Base 의 SearXNG 가 묶는 엔진·Google·Google News·위키백과·DuckDuckGo, 켜진 add-on 검색 provider)로 보낼 수 있다.
 * `site:<공격자 사이트> <비밀>` 은 그 사이트를 색인하는 엔진의 사이트 관리 도구(검색어 통계)로 사이트 쪽에도 보일 수 있다.
 * 검색마다 묻지 않고(S3 의 승인 피로 방지 그대로) **오염된 뒤의 배치에서 고른 검색어** 가 아래에 걸릴 때만 기존 taint 승인 경로로 묻는다
 * (카드가 없는 iOS·REST 는 거절 — 모델에게는 검색어를 줄여 다시 하라는 문구가 간다, prompts/chat-approval):
 *  - 범위(SCOPE_CHECK): 사이트를 지목하는 연산자(`site:`·`inurl:` 등)의 피연산자가 사용자가 이 메시지에 적은 호스트(주소·도메인 꼴 낱말·연산자)도,
 *    오염 전 검색 결과 주소의 호스트도 아니다(그 하위 도메인은 같은 곳으로 본다 — 상위 도메인은 아니다: `site:github.io` 는 남의 페이지를 덮는다).
 *  - 모양(SHAPE_CHECK): 사용자가 적었거나 오염 전 결과에 그대로 나온 것이 아닌 주소, 자격증명·키·토큰·해시 꼴(utils/redact 의 자격증명 패턴 + OPAQUE_TOKEN), 이메일 주소.
 *  - 길이(MAX_CHARS·MAX_WORDS): 정상 검색어는 짧은 자연어다(운영 예: "2026년 12월 5일 오늘 주요 뉴스" 19자, "윤석열 무인기 침투 항소심 징역 23년 선고 12월 5일" 30자·9낱말).
 *  - 횟수(MAX_CALLS): 한 답변(부모와 서브에이전트 합계)에서 위에 걸리지 않고 승인 없이 나간 오염 뒤 검색이 이만큼이면 다음 것은 묻는다. 같은 도구 반복 가드
 *    (LOOP_DETECTION.SAME_TOOL_WARN_AT 3·BREAK_AT 5)는 배치를 실행한 **뒤에** 세고 서브에이전트를 세지 않아, 한 배치에 여러 검색을 몰아 부르면 묶지 못한다.
 * 짧은 자연어 검색어에 몇 낱말을 실어 보내는 것은 결정적 규칙으로 막을 수 없다(남는 위험 — 한 답변에서 최대 MAX_CALLS × MAX_CHARS 자).
 */
const TAINTED_QUERY = {
    /** 검색어를 provider 로 보내는 도구와 그 검색어 인자 — 예외 도구일 때만 본다(예외가 아니면 오염 뒤에 이미 묻는다). 근거가 바뀌는 값이라 env 로 받지 않는다. */
    TOOL_ARGS: { web_search: 'query', fact_check: 'claim', research_topic: 'topic' } as Readonly<Record<string, string>>,
    /** 범위 판정 — CHAT_TOOL_APPROVAL_TAINTED_QUERY_SCOPE(false 로 끔) */
    SCOPE_CHECK: boolEnvDefault(process.env.CHAT_TOOL_APPROVAL_TAINTED_QUERY_SCOPE, true, true),
    /** 모양 판정(주소·자격증명/토큰 꼴·이메일) — CHAT_TOOL_APPROVAL_TAINTED_QUERY_SHAPE(false 로 끔) */
    SHAPE_CHECK: boolEnvDefault(process.env.CHAT_TOOL_APPROVAL_TAINTED_QUERY_SHAPE, true, true),
    /** 검색어 글자 수 상한(코드 포인트) — CHAT_TOOL_APPROVAL_TAINTED_QUERY_MAX_CHARS(0 = 끔). provider 로 가는 절단 상한(WEB_SEARCH_QUERY_MAX_CHARS 200)보다 좁다 */
    MAX_CHARS: nonNegativeIntOr(process.env.CHAT_TOOL_APPROVAL_TAINTED_QUERY_MAX_CHARS, 100),
    /** 검색어 낱말 수 상한(공백으로 나눈 수) — CHAT_TOOL_APPROVAL_TAINTED_QUERY_MAX_WORDS(0 = 끔) */
    MAX_WORDS: nonNegativeIntOr(process.env.CHAT_TOOL_APPROVAL_TAINTED_QUERY_MAX_WORDS, 20),
    /** 한 답변에서 승인 없이 나가는 오염 뒤 검색 수 상한 — CHAT_TOOL_APPROVAL_TAINTED_QUERY_MAX_CALLS(0 = 끔) */
    MAX_CALLS: nonNegativeIntOr(process.env.CHAT_TOOL_APPROVAL_TAINTED_QUERY_MAX_CALLS, 3),
    /** 사이트를 지목하는 검색 연산자와 피연산자(따옴표 묶음 또는 공백·괄호 전까지) — 제외 연산자(`-site:`)는 범위가 아니다. g 플래그: matchAll 로만 쓴다. */
    SCOPE_OPERATOR: /(?:^|[\s(])(?:site|inurl|allinurl|link|related|cache|info):\s*("[^"]*"|[^\s()]+)/gi,
    /** 사용자 글 속 도메인 꼴 낱말(`forum.cosmos.network`, 주소·연산자 안의 호스트 포함) — 사용자가 적은 호스트. g 플래그: matchAll 로만 쓴다. */
    USER_DOMAIN: /(?<![\w@.-])(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}(?![\w-])/gi,
    /** 키·토큰·해시 꼴 — 영문과 숫자가 섞인 20자 이상 덩어리(하이픈 없이 — 하이픈으로 이은 낱말은 아니다) 또는 UUID. 접두가 있는 자격증명은 utils/redact 가 본다. */
    OPAQUE_TOKEN: /(?<![A-Za-z0-9_+/=])(?=[A-Za-z0-9_+/=]*\d)(?=[A-Za-z0-9_+/=]*[A-Za-z])[A-Za-z0-9_+/=]{20,}|\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/i,
    /** 낱말 구분 */
    WORD_SEPARATOR: /\s+/,
} as const;

export const CHAT_TOOL_APPROVAL = {
    /** 채팅 기본 승인 정책 — CHAT_TOOL_APPROVAL_POLICY. 조직 하한(TOOL_APPROVAL_POLICY_MIN)과 더 엄격한 쪽을 쓴다. */
    POLICY: parseApprovalPolicy(process.env.CHAT_TOOL_APPROVAL_POLICY) ?? (isProductionEnv() ? 'high-risk' : 'none'),
    /** 승인 대기 상한(ms) — 넘으면 거절(timeout)로 끝낸다. 대화 중이라 agent-task(30분)보다 짧다. CHAT_TOOL_APPROVAL_TIMEOUT_MS */
    TIMEOUT_MS: positiveIntOr(process.env.CHAT_TOOL_APPROVAL_TIMEOUT_MS, 120_000),
    /** 오염 문맥 판정 — 외부 내용(검색·MCP·브라우저 결과)이 들어온 대화에서 읽기 아닌 도구도 묻는다. CHAT_TOOL_APPROVAL_TAINT */
    TAINT_ENABLED: boolEnvDefault(process.env.CHAT_TOOL_APPROVAL_TAINT, true),
    /** 오염 문맥에서도 taint 로 묻지 않는 도구 — CHAT_TOOL_APPROVAL_TAINT_EXEMPT(쉼표, 설정하면 기본을 대체). 위 DEFAULT_TAINT_EXEMPT_TOOLS 주의 참고 */
    TAINT_EXEMPT_TOOLS: parseToolNameSet(process.env.CHAT_TOOL_APPROVAL_TAINT_EXEMPT, DEFAULT_TAINT_EXEMPT_TOOLS),
    /**
     * 사용자가 이 메시지에 적은 주소(그 아래 페이지)를 읽을 때는 taint 로 묻지 않는 페이지 읽기 도구 — CHAT_TOOL_APPROVAL_USER_URL_READ_TOOLS
     * (쉼표, 설정하면 기본을 대체 — 빈 값이면 이 완화 없이 종전대로 묻는다). 위 DEFAULT_USER_URL_READ_TOOLS 주의 참고
     */
    USER_URL_READ_TOOLS: parseToolNameSet(process.env.CHAT_TOOL_APPROVAL_USER_URL_READ_TOOLS, DEFAULT_USER_URL_READ_TOOLS),
    /**
     * 이 답변에서 오염 전에 고른 검색어의 결과 주소를 그대로 읽을 때는 taint 로 묻지 않는 페이지 읽기 도구 — CHAT_TOOL_APPROVAL_SEARCH_RESULT_READ_TOOLS
     * (쉼표, 설정하면 기본을 대체 — 빈 값이면 이 완화 없이 종전대로 묻는다. 사용자가 준 주소 완화와 따로 끈다). 위 DEFAULT_SEARCH_RESULT_READ_TOOLS 주의 참고
     */
    SEARCH_RESULT_READ_TOOLS: parseToolNameSet(process.env.CHAT_TOOL_APPROVAL_SEARCH_RESULT_READ_TOOLS, DEFAULT_SEARCH_RESULT_READ_TOOLS),
    /** 결과 주소를 위 완화의 근거로 쓰는 검색 도구(env 없음) — 위 SEARCH_RESULT_TOOLS 참고 */
    SEARCH_RESULT_TOOLS,
    /** 오염 뒤 검색어 규칙 — 위 TAINTED_QUERY 참고(services/chat-service/chat-taint-rules) */
    TAINTED_QUERY,
} as const;
