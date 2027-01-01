/**
 * API Key 스코프 정의 (L2) — 키가 접근할 수 있는 기능 축을 좁혀 유출 피해를 제한한다.
 *
 * 와일드카드 `*` 는 전 스코프 허용(기존/UI 발급 키 기본값 — 하위호환). 특정 스코프만 가진
 * 키는 해당 축에서만 동작하고, 스코프가 빈 키는 어디에도 닿지 못한다. 무엇이 어느 스코프인지는 아래 표(API_KEY_ACCESS·WS_MESSAGE_ACCESS)가 전부다:
 *   - bridge: 로컬 브리지(CLI/데스크톱) 등록 + 그 앱들이 부르는 에이전트 작업 REST. 토큰 소진 추론 API 는 불가.
 *   - chat:   채팅 추론(/api/v1/*, /api/chat*, WS chat) — 토큰을 소비하는 축.
 *
 * 켜진 add-on 이 자기 스코프를 더 얹는다(addon-host/contributions) — 예: 봇 프로세스가 자기 운영 설정을 받아오는 축.
 *
 * @module config/api-key-scopes
 */

import { contributedApiKeyScopes } from '../addon-host/contributions';

export const API_KEY_SCOPES = {
    BRIDGE: 'bridge',
    CHAT: 'chat',
} as const;

/** Base 스코프 또는 add-on 이 기여한 스코프 문자열 */
export type ApiKeyScope = typeof API_KEY_SCOPES[keyof typeof API_KEY_SCOPES] | (string & {});

/** 전체 권한 키 — 요구 스코프로 쓰면 스코프를 좁힌 키는 통과하지 못한다 */
export const FULL_ACCESS_SCOPE = '*';

/**
 * API 키로 할 수 있는 일 → 필요한 스코프(보안 점검 A1-5). 키를 받는 지점(REST 미들웨어·WS)은 모두 이 표로 묻는다.
 * CLI(apps/cli)와 데스크톱 앱은 bridge 키로 bridge·agentTasks·sharedTasks·rsi 만 쓴다 — 여기를 좁히면 그 앱들이 멈춘다.
 */
export const API_KEY_ACCESS = {
    /** 채팅 추론 — /api/v1/*, /api/chat*, 그 결과 이미지(/generated) */
    chat: API_KEY_SCOPES.CHAT,
    /** 브리지 등록·상태·폴더 — WS bridge_*, /api/local-bridge/* */
    bridge: API_KEY_SCOPES.BRIDGE,
    /** 에이전트 작업 중 CLI·데스크톱 앱이 부르는 것 — BRIDGE_TASK_ROUTES 의 경로, 서브에이전트·공유, 진행 이벤트 */
    agentTasks: API_KEY_SCOPES.BRIDGE,
    /**
     * 그 밖의 모든 작업 경로 — 결과 파일·감사 기록·취소·삭제·갈라내기·계획 수정·결재 이관·브라우저 화면 등.
     * 앱이 부르지 않으므로 좁힌 키에는 열지 않는다. 새로 더한 경로도 여기에 든다(agentTaskRouteScope).
     */
    agentTasksOther: FULL_ACCESS_SCOPE,
    /** 공유된 작업 보기 — /api/shared-tasks/* */
    sharedTasks: API_KEY_SCOPES.BRIDGE,
    /** 자기개선 증거 올리기·지침 받기 — /api/rsi/* (관리자 라우트 /api/admin/rsi 는 키를 받지 않는다) */
    rsi: API_KEY_SCOPES.BRIDGE,
    /** 원격 화면 중계에 PC 로 붙기 — WS /api/remote/ws */
    remoteRelay: API_KEY_SCOPES.BRIDGE,
    /** 키 발급·수정 — 좁힌 키가 전체 권한 키를 만들지 못하게 한다. 키 값 확인(reveal)은 이 표에 없다 — 전체 권한 키도 거절한다(routes/api-keys.routes) */
    apiKeys: FULL_ACCESS_SCOPE,
} as const satisfies Readonly<Record<string, ApiKeyScope>>;

/**
 * bridge 키로 부를 수 있는 작업 경로(/api/agent-tasks 아래) — CLI(apps/cli/src/api.ts)와 데스크톱 앱(openmake_code 의
 * omk-api/src/endpoints.rs)이 부르는 것만 적는다. 여기 없는 경로는 전체 권한 키만 통과하므로, 경로를 더해도 저절로 열리지 않는다.
 * 대소문자·끝 빗금은 Express 라우터처럼 가리지 않는다.
 */
const BRIDGE_TASK_ROUTES: ReadonlyArray<readonly [method: string, path: RegExp]> = [
    ['GET', /^\/?$/],
    ['POST', /^\/?$/],
    ['GET', /^\/[^/]+\/?$/],
    ['GET', /^\/[^/]+\/steps\/?$/i],
    ['POST', /^\/[^/]+\/(?:execute|resume)\/?$/i],
    ['POST', /^\/[^/]+\/approvals\/auto-approve\/?$/i],
    ['GET', /^\/approvals\/pending\/?$/i],
    ['POST', /^\/approvals\/[^/]+\/(?:approve|reject|answer)\/?$/i],
];

/** 작업 라우터의 요청 하나에 필요한 스코프. path 는 라우터 기준 경로(req.path)다 */
export function agentTaskRouteScope(method: string, path: string): ApiKeyScope {
    const open = BRIDGE_TASK_ROUTES.some(([m, pattern]) => m === method && pattern.test(path));
    return open ? API_KEY_ACCESS.agentTasks : API_KEY_ACCESS.agentTasksOther;
}

/**
 * WS 메시지 종류 → 필요한 스코프. 표에 없는 종류는 전체 권한 키만 통과한다.
 * bridge_* 는 여기 없다 — ws-bridge-handler 가 닫기 코드 계약(앱과 1:1)에 맞춰 직접 검사한다.
 */
export const WS_MESSAGE_ACCESS: Readonly<Record<string, ApiKeyScope>> = {
    chat: API_KEY_ACCESS.chat,
    abort: API_KEY_ACCESS.chat,
    resume: API_KEY_ACCESS.chat,
    request_agents: API_KEY_ACCESS.chat,
    refresh: API_KEY_ACCESS.chat,
    agent_task_resume: API_KEY_ACCESS.agentTasks,
};

/** 발급 시 허용하는 스코프 문자열 화이트리스트 (미지 스코프 거부 — 오타·권한 오해 방지). */
export const ALLOWED_API_KEY_SCOPES: ReadonlySet<string> = new Set([
    FULL_ACCESS_SCOPE, API_KEY_SCOPES.BRIDGE, API_KEY_SCOPES.CHAT, ...contributedApiKeyScopes(),
]);

/**
 * 키의 scopes 가 요구 스코프를 만족하는가. `*` 는 전부 허용. 스코프가 비었거나 없는 키는 아무 권한이 없다 —
 * 전체 권한은 `*` 를 적은 키만 갖는다(2026-12-24 — 그 전에는 빈 키를 스코프가 생기기 전의 키로 보아 전체 권한을 줬다).
 */
export function apiKeyHasScope(scopes: readonly string[] | undefined | null, required: ApiKeyScope): boolean {
    if (!scopes) return false;
    return scopes.includes(FULL_ACCESS_SCOPE) || scopes.includes(required);
}
