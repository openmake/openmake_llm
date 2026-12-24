/**
 * @openmake/config — 프론트(apps/web) ↔ 백엔드(apps/api) 공통 상수·계약.
 * 외부 분리 서버(vLLM/LiteLLM, DB)는 각자 env 로 주입하므로 여기 포함하지 않는다.
 */

/** CSRF Double-Submit Cookie 계약 (backend config/security 와 1:1). */
export const CSRF = {
  COOKIE_NAME: "csrf_token",
  HEADER_NAME: "X-CSRF-Token",
  TOKEN_ENDPOINT: "/api/csrf-token",
} as const;

/** 인증 쿠키 이름. */
export const AUTH = {
  COOKIE_NAME: "auth_token",
  REFRESH_COOKIE_NAME: "refresh_token",
} as const;

export { PORTS, resolveWebPort } from "./ports.cjs";

/**
 * WS 연결 주소의 쿼리 — 웹이 연결할 때 화면 언어를 싣는다(`?uiLanguage=en`). 서버는 chat 요청보다 먼저
 * 나가는 연결 단계 오류 안내(Origin 거부·연결 한도·토큰 만료·메시지 형식 등)를 그 언어로 낸다.
 * 없거나 서버에 문구가 없는 값이면 한국어(종전). 연결 중 화면 언어가 바뀌면 chat 요청의 uiLanguage 가 덮어쓴다.
 */
export const WS_CONNECT_QUERY = {
  UI_LANGUAGE: "uiLanguage",
} as const;

/** 다른 소켓의 새 요청이 진행 중인 채팅을 대체했을 때 aborted 이벤트에 싣는 구분값. */
export const WS_STREAM_ABORT_SUPERSEDED = "superseded";

/** 변경(mutating) 메서드 — CSRF 헤더 주입 대상. */
export const MUTATING_METHODS = ["POST", "PUT", "PATCH", "DELETE"] as const;

/** 아티팩트 코드 실행 가능성 판정 (샌드박스 표준 라이브러리 기준). */
export { checkRunnable, type RunnableVerdict } from "./artifact-runnable";

/** 아티팩트 디자인 시스템(Astryx) 런타임 — 파일 이름·경로·판정 (웹 미리보기·공유 뷰어·API 공용). */
export {
  ARTIFACT_DESIGN_RUNTIME,
  ARTIFACT_DESIGN_SYSTEM_IMPORT,
  usesArtifactDesignSystem,
} from "./artifact-design-system";

/**
 * 자격증명 파일 글롭 — 코드 탐색 제외(grep_code·repo_map)와 쓰기 승인 상향(approval-gate)의
 * **단일 출처**. 서버(apps/api)와 디바이스 코어(local-bridge-core) 양쪽이 여기서 읽는다 — 목록을
 * 두 곳에 복제하면 한쪽만 고쳐져 제외가 조용히 약해진다(2026-09-07 코드 리뷰 지적).
 * 파일명(basename) 글롭이며 디렉토리 이름에도 적용된다: rg -g · grep --exclude/--exclude-dir ·
 * find -name 에 그대로 쓰이고, 디바이스는 같은 글롭을 정규식으로 매칭한다.
 */
export const SENSITIVE_FILE_PATTERNS: readonly string[] = [
  ".env", ".env.*", "*.pem", "*.key", "*.p12", "*.pfx", "*.jks", "*.keystore",
  "id_rsa", "id_rsa.*", "id_ed25519", "id_ed25519.*", ".npmrc", ".netrc", ".pgpass", ".htpasswd",
  "credentials", "credentials.*", "service-account*.json", "*.kdbx",
];

/** 아티팩트 내려받기 파일 이름(알려진 확장자 · 중복 확장자 방지) — 웹 원본 내려받기 · 변환 폴백과 API 변환 내보내기 · 게시 번들 공용. */
export {
  ARTIFACT_FILE_EXTENSION_GROUPS,
  ARTIFACT_FILE_NAME,
  canonicalArtifactExtension,
  splitKnownArtifactExtension,
  artifactOriginalFileName,
  artifactConvertedFileName,
} from "./artifact-filename";

/** 답 본문의 마크다운 코드 영역 판정(코드 안 `<artifact>` 는 예시 글) — API 스트리밍 파서 · 저장 후처리와 웹 태그 원문 나누기 공용. */
export { MarkdownCodeTracker, type MarkdownCodeCheck } from "./markdown-code";

/** CSP 위반 보고 수신 경로 — 웹 proxy(보고 주소)와 API 라우트(수신)가 함께 쓴다. */
export { CSP_REPORT } from "./csp-report";

/** 아티팩트 신뢰 CDN(단일 출처) — 웹 미리보기 셸 CSP 와 API 공개 뷰어 CSP 공용. */
export { ARTIFACT_TRUSTED_CDNS, parseArtifactTrustedCdns } from "./artifact-trusted-cdns";

/** 대화 폴더 색 이름 목록(227) — API 입력 검증과 웹 색 고르기 · 토큰 매핑 공용. */
export {
  CONVERSATION_FOLDER_COLORS,
  isConversationFolderColor,
  type ConversationFolderColor,
} from "./conversation-folder-colors";

/** 답 하나의 웹 검색 횟수 규칙(D12) — 서버 저장 · 생성 중 알약 · 다시 연 알약 공용. */
export { SEARCH_TOOL_NAMES, TOOL_NAME_SEPARATOR, bareToolName, isSearchToolName } from "./search-count";

/** 브라우저 사이트 정책 (서버·기기 공용 판정). */
export * from "./browser-site-policy";
/** 브라우저 제한된 제어 흐름(if·repeat) 검사·평탄화 (서버·기기 공용). */
export * from "./browser-flow";
/** 백그라운드 작업 위임 의도 (웹 자동 위임·서버 위임 도구 공용 판정). */
export {
  detectPresentationChatIntent,
  hasTaskDelegateIntent,
  needsTaskSandbox,
} from "./task-delegate-intent";
export { isFileDeliverableRequest } from "./file-deliverable-request";
