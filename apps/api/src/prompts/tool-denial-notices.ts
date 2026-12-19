/**
 * 실행 전 거절 문구 — 디스패처(tool-contract/tool-dispatch)가 도구를 실행하지 않고 돌려주는 글(2026-12-19).
 *
 * 역할 게이트·정책 훅·반출 관문 거절은 도구가 고장 난 것도 인자가 틀린 것도 아니라 정책이 그 호출을 거절한 것인데,
 * 분류기가 "도구 실행 중 오류가 발생했습니다. 인자를 점검하거나…"(execution)를 붙여 모델이 인자를 바꿔 다시 두드렸다.
 * 도구 이름의 낱말(`browser_network_requests` 의 network)에 걸려 "일시 장애, 재시도 가능"(provider)이 붙기도 했다.
 *
 * - 머리(첫 줄)는 종전 문구 그대로다 — 사용자 화면은 첫 줄만 쓰고(tool-error-classifier `toolErrorMessage`),
 *   로그·레드팀 판정(`/현재 역할/`)·기존 시험이 이 글을 본다. 모델에게 가는 도구 결과 문구다(화면 로케일 문자열이 아니다).
 * - 머리 안의 고정 글(표지)을 분류기가 읽는다 — 정책 거절은 permission, 서킷 차단은 provider(일시 장애·재시도 가능).
 *   prompts/tool-arg-block-notices 의 `TOOL_ARG_BLOCK_HEADS` 와 같은 방식이다. 표지를 바꾸면 분류도 함께 바뀐다(시험이 묶는다).
 *
 * @module prompts/tool-denial-notices
 */

/** 정책 거절 표지 — 머리 안의 고정 글. 분류기가 permission(재시도 불가)으로 읽는다 */
export const TOOL_POLICY_DENIAL_MARKS = {
    /** 역할 게이트 — 뒤에 역할 이름과 `)로 실행할 수 없습니다.` 가 온다 */
    role: '현재 역할(',
    /** pre 훅 deny — 뒤에 `: <훅이 준 사유>` 가 온다 */
    hook: '정책 훅에 의해 거절되었습니다',
    /** 반출 관문(내부 전용 문맥) */
    egress: '외부로 자료를 보내는 도구를 쓸 수 없습니다(내부 전용)',
} as const;

/** 서킷 차단 표지 — 정책 거절이 아니라 일시 차단이다. 분류기가 provider(일시 장애, 재시도 가능)로 읽는다 */
export const TOOL_CIRCUIT_OPEN_MARK = '반복 실패로 일시 비활성화되었습니다';

/** 역할 게이트 안내 — tool-role-gate 가 실제로 보는 것(현재 역할의 등급이 이 도구가 요구하는 등급보다 낮다)만 적는다 */
const ROLE_DENIED_GUIDANCE = '역할 정책으로 막은 호출입니다(도구 오류가 아닙니다). 이 도구는 현재 역할보다 높은 역할에만 허용되어 '
    + '같은 호출을 다시 해도 막힙니다. 이 도구 없이 다른 도구나 방법으로 하고, 이 도구가 꼭 필요하면 '
    + '사용자에게 이 도구를 쓸 권한이 필요하다고 알리세요.';

/** 역할 게이트 거절 — 머리(종전 문구 그대로) + 다음 줄 안내 */
export function roleDeniedNotice(toolName: string, role: string | undefined): string {
    return `도구 "${toolName}" 은 ${TOOL_POLICY_DENIAL_MARKS.role}${role})로 실행할 수 없습니다.\n${ROLE_DENIED_GUIDANCE}`;
}

/** pre 훅 deny — 훅이 준 사유를 그대로 싣는다(종전 문구 그대로, 디스패처와 task 실행기가 함께 쓴다) */
export function hookDeniedNotice(toolName: string, reason: string): string {
    return `도구 "${toolName}" 호출이 ${TOOL_POLICY_DENIAL_MARKS.hook}: ${reason}`;
}

/**
 * SSRF 차단 안내 — 모델이 주소를 직접 고르는 도구(web_scrape·web_map·web_crawl·extract_webpage)의 실패 글 다음 줄.
 * 분류 표지는 SSRF 가드의 오류 머리(config/security `SSRF_BLOCKED_PREFIX`)다 — 이 안내는 분류와 상관없다.
 * security/ssrf-guard 가 실제로 보는 것만 적는다: http·https 가 아닌 scheme, 내부·사설·예약 IP 대역으로 풀리는 주소,
 * 리디렉션마다 같은 검사, https → http 로 내리는 리디렉션. 던지는 오류 메시지에는 넣지 않는다 — 감사·설치 원본 오류·
 * 확장 원격 MCP 등록이 같은 메시지를 쓴다.
 */
const SSRF_BLOCKED_GUIDANCE = '보안 정책(SSRF 방어)으로 막은 주소입니다(도구 오류가 아닙니다). http·https 가 아닌 주소와 '
    + '내부·사설·예약 IP(127.x·10.x·192.168.x 등)로 풀리는 주소는 가져올 수 없고, 리디렉션도 이동할 때마다 같은 검사를 받습니다'
    + '(https 에서 http 로 내리는 이동도 막습니다). 공개 인터넷의 http(s) 주소로 바꿔 다시 호출하세요. 같은 주소로 다시 부르면 또 막힙니다.';

/** SSRF 차단이면 실패 글 다음 줄에 안내를 붙인다 — 첫 줄(실패 글)은 그대로 */
export function withSsrfBlockedGuidance(failureText: string, ssrfBlocked: boolean): string {
    return ssrfBlocked ? `${failureText}\n${SSRF_BLOCKED_GUIDANCE}` : failureText;
}

/** 서킷 차단 거절(종전 문구 그대로) — 무엇 때문인지(반복 실패)와 할 일(지금은 다른 도구·방법)을 이미 말한다 */
export function circuitOpenNotice(toolName: string): string {
    return `도구 "${toolName}" 은 ${TOOL_CIRCUIT_OPEN_MARK}. 잠시 후 자동으로 재시도되며, 지금은 다른 도구나 방법을 사용하세요.`;
}
