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
} as const;
