/**
 * @openmake/shared-types — 프론트(apps/web) ↔ 백엔드(apps/api) 공통 타입 계약.
 *
 * 백엔드 응답 래퍼(api-response)와 핵심 도메인 모델을 한 곳에서 정의해
 * 프론트/백엔드가 동일 타입을 import 하도록 한다. (API 계약을 코드로 강제)
 *
 * 외부 분리 서버는 이 타입 계약 밖에 있다(설계 유지):
 *   - LLM 추론/임베딩 → 외부 vLLM/LiteLLM (OpenAI 호환 API)
 *   - DB → docker 분리 운영
 */

import type { AgentTaskIsolation } from "./agent-task-isolation";

/* ── API 응답 래퍼 (backend utils/api-response 와 1:1) ───────────────── */
export interface ApiMeta {
  timestamp: string;
}

export interface ApiSuccess<T> {
  success: true;
  data: T;
  meta: ApiMeta;
}

export interface ApiErrorBody {
  code: string;
  message: string;
  details?: unknown;
}

export interface ApiFailure {
  success: false;
  error: ApiErrorBody;
  meta: ApiMeta;
}

export type ApiResponse<T> = ApiSuccess<T> | ApiFailure;

/* ── 도메인 모델 ─────────────────────────────────────────────────────── */
export type UserRole = "admin" | "user" | "guest";

export interface User {
  id: string;
  email: string;
  username?: string;
  role: UserRole;
  is_active?: boolean;
  created_at?: string;
  last_login?: string;
}

export interface ConversationSession {
  id: string;
  title?: string;
  user_id?: string | null;
  model?: string;
  messageCount?: number;
  created_at?: string;
  updated_at?: string;
  /** 폴더(157) — null 이면 미분류 */
  folderId?: string | null;
  /** 태그(157) */
  tags?: string[];
  /** 고정 시각(227, ISO) — null 이면 고정 안 함 */
  pinnedAt?: string | null;
}

/** 대화 폴더(157) — 사용자 소유 */
export interface ConversationFolder {
  id: string;
  name: string;
  position: number;
  sessionCount: number;
  /**
   * 폴더 색 이름(227) — `@openmake/config` CONVERSATION_FOLDER_COLORS 중 하나, null 이면 색 없음.
   * 옛 서버 응답에는 필드가 없다. 웹은 이름을 디자인 토큰으로 그린다(16진수가 아니다).
   */
  color?: string | null;
  createdAt: string;
  updatedAt: string;
}

export type ChatRole = "user" | "assistant" | "system";

/** 웹검색 구조화 출처(F19.4) — 본문 [N] 인용과 같은 번호. 서버 formatSearchSources 와 같은 순서·캡 */
export interface SearchSourceRef {
  n: number;
  title: string;
  url: string;
  snippet: string;
  /** 결과 도메인(표시용) */
  source?: string;
}

export interface ChatMessage {
  role: ChatRole;
  content: string;
  model?: string;
  tokens?: number;
  /**
   * 붙인 이미지 — 이번 브라우저에서 붙인 것은 data URL, 이력 조회(다시 연 대화)는 같은 출처 경로
   * (`/api/chat/sessions/:sid/messages/:mid/images/:n`, 225 — 소유자·관리자만). 같은 출처 경로를 history 로 보내면 서버가 요청 세션의 것만
   * 저장 파일에서 읽어 모델에 싣는다(이미지 총량 상한 안에서). 현재 턴 images 의 경로는 뺀다.
   */
  images?: string[];
  created_at?: string;
  /** assistant 답변의 웹검색 출처(156) — 히스토리 payload(클라→서버)에는 싣지 않는다 */
  sources?: SearchSourceRef[];
  /** assistant 답변의 생성 소요 시간(ms, 저장값) — 이력 조회에만 있다. 히스토리 payload(클라→서버)에는 싣지 않는다 */
  responseTimeMs?: number;
  /** assistant 답의 스트림 messageId(WS done 과 같은 값) — 피드백 키. 이력 조회에만, 키 없이 저장된 답에는 없다 */
  clientMessageId?: string;
  /** 요청한 로그인 사용자가 이 답에 남긴 마지막 👍/👎(D10) — 이력 조회에만 */
  feedback?: "thumbs_up" | "thumbs_down";
  /** 이 답의 웹 검색 횟수(D12) — 생성 중 search_count 와 같은 값. 이력 조회에만, 검색이 없었거나 옛 답에는 없다 */
  searchCount?: number;
  /** 끝까지 받지 못하고 중단된 답 — content 는 그때까지 받은 글(없으면 빈 글). 끝난 답에는 없다 */
  interrupted?: boolean;
}

/* ── WebSocket 채팅 프로토콜 (sockets/ws-chat-handler 와 페어) ───────── */
/** 첨부 텍스트 파일 (백엔드 ws-chat-handler files[] · attach-context AttachedFileInput 호환) */
export interface WsAttachedFile {
  id: string;
  name: string;
  type: string;
  /** 텍스트 내용 (바이너리는 미전송). 클라이언트가 캡 초과 시 절단 */
  content?: string;
  /** 추출 대상 바이너리 문서(PDF/docx/xlsx/pptx 등)의 base64 원본. 백엔드가 텍스트로 추출해 content 를 채운다 */
  data?: string;
  size?: number;
  /** 전송 전 캡으로 내용을 절단했음 */
  truncated?: boolean;
}

export interface WsChatRequest {
  type: "chat";
  message: string;
  /** 클라이언트 발급 멱등 키(140) — 같은 id 재전송은 새 생성 없이 이전 messageId 로 done 만 다시 온다 */
  clientRequestId?: string;
  model?: string;
  /** images: 이전 턴의 이미지(data URL, 또는 다시 연 대화의 저장 이미지 경로 — 서버가 요청 세션의 것만 읽어 싣는다) — 멀티턴 vision 용, 요청 전체 data URL 수는 images 와 합쳐 MAX_IMAGES 이하(경로는 세지 않는다) */
  history?: Array<{ role: ChatRole; content: string; images?: string[] }>;
  sessionId?: string | null;
  /** Browser-scoped anonymous owner id for guest sessions. */
  anonSessionId?: string;
  images?: string[];
  /** 첨부 텍스트 파일 — 백엔드가 fileContext 채널로 LLM 에 주입 */
  files?: WsAttachedFile[];
  webSearch?: boolean;
  /** Sequential Thinking 모드 (UI thinkingEnabled 토글) */
  thinkingMode?: boolean;
  /** 이미지 생성 모드 — ON 이면 메시지를 프롬프트로 이미지를 직접 생성 */
  imageMode?: boolean;
  /** 아티팩트 모드 — ON 이면 모델이 <artifact> 산출물을 생성하도록 유도 */
  artifactMode?: boolean;
  /** 응답 스타일 — 백엔드 chat/style.ts 가 system prompt 앞에 style guard 를 prepend (concise=간결, verbose=상세) */
  style?: "concise" | "default" | "verbose";
  enabledTools?: Record<string, boolean>;
  /** 켜진 채팅 모드(add-on) — add-on id → true. 서버가 일반 채팅 대신 그 모드로 턴을 처리한다 */
  modes?: Record<string, boolean>;
  /** 통합(add-on)별 외부 컨텍스트 참조 — add-on id → 참조. 컴포저의 컨텍스트 선택기가 보낸다(백엔드가 LLM 전용 채널에 접두 주입) */
  contextRefs?: Record<string, { id: string; title: string }>;
  /** 개인정보: false 면 백엔드가 대화 기록 저장을 생략 (설정 페이지 토글). 기본 true */
  saveHistory?: boolean;
  /** 개인정보: false 면 메모리 학습 비활성 (saveHistory 와 독립). 기본 true */
  memoryLearning?: boolean;
  /** 커스텀 에이전트(user_agents) id — 지정 시 백엔드가 산업 에이전트 자동라우팅을 우회하고 해당 페르소나 system_prompt 를 prepend */
  userAgentId?: string;
  /**
   * 기기 GPS 현재 위치 (폰 기능 2단계, 옵트인) — 클라이언트가 위치 관련 턴에만 첨부.
   * 서버는 주변 장소 질문에 참고할 수 있도록 system 컨텍스트에 결정적으로 주입한다.
   * 저장하지 않는 턴 단위 값.
   */
  userLocation?: { lat: number; lng: number };
  /**
   * 클라이언트 표면 — 좁은 화면(모바일 네이티브)에 맞는 답변 형식을 요청할 때 'ios'.
   * 미지정은 기존 동작(데스크톱 기준). 서버는 이 값으로 answer-format 에 화면 폭
   * 지시를 덧붙일 뿐, 내용/기능 분기는 하지 않는다.
   */
  client?: "ios";
  /**
   * 채팅 도구 승인 카드를 그리는 클라이언트(W3 S3) — true 일 때만 서버가 승인이 필요한 도구 호출에서 `chat_approval_pending` 을 보내고 결정을 기다린다.
   * 미지정이면(카드를 못 그리는 클라이언트) 그런 호출은 기다리지 않고 거절된다.
   */
  approvalCards?: boolean;
  /**
   * 채팅에서 맡긴 에이전트 작업의 카드(진행·승인·결과 파일)를 그리는 클라이언트 — true 일 때만 서버가 문서 파일 제작 요청을 모델 답변 없이
   * 바로 작업으로 맡기고, 맡긴 턴을 정해진 안내로 끝낸다. 미지정이면 종전대로 모델이 고르고 모델이 답한다.
   */
  taskCards?: boolean;
  /**
   * 사용자가 작성창에서 고른 에이전트 작업 승인 모드 — 이 턴에 서버가 맡기는 작업에 쓴다(`taskCards` 클라이언트만). 고른 적 없으면 보내지 않고
   * 서버 기본값을 따른다. 조직 승인 하한이 더 엄격하면 하한이 이기고, 작업 목표를 모델이 쓴 위임에서는 서버 기본값보다 엄격할 때만 쓴다.
   */
  taskApprovalPolicy?: "all" | "high-risk" | "none";
  /** 비교 모드(두 모델 동시 답변) 패널 식별자. 같은 사용자의 스트림 키에 접미사로 붙어 레인별로 독립 스트림을 가진다. 형식 `^[a-z0-9_-]{1,16}$`, 그 외는 무시(레인 없음). (2026-09-09) */
  lane?: string;
  /**
   * 화면 언어(UI 로케일, 예: 'ko'·'en') — 서버가 보내는 오류 안내(error 이벤트 message)의 언어만 정한다(2026-12-05).
   * 답변 언어(설정 언어·메시지 감지)에는 쓰지 않는다. 없거나 서버가 모르는 값이면 종전대로 답변 언어로 안내한다.
   */
  uiLanguage?: string;
  /**
   * 이 생성의 이어받기 식별자를 클라이언트가 정한다(UUID v4, 2026-10-29) — 첫 이벤트 전에 끊겨도 `resume{exact:true}` 로
   * 이 생성을 지정한다. 서버는 형식이 맞을 때만 쓰고, 없거나 틀리면 종전처럼 발급한다(이벤트 봉투의 streamId 로 확인).
   */
  streamId?: string;
}

/** init 의 서버 기능 — 연결마다 온다. 구 서버는 필드가 없다(지원하지 않음으로 본다). */
export interface WsServerCapabilities {
  /** chat 의 클라이언트 streamId 와 `resume{exact:true}` 를 지원한다 */
  exactResume?: boolean;
}

/** 아티팩트 메타 — 백엔드 llm/artifact-parser.ts ArtifactInfo 와 동일 계약. */
export interface ArtifactMeta {
  id: string;
  kind: string;
  title: string;
  lang: string | null;
}

/** MCP 도구 결과의 resource content (백엔드 external-tool-exec 가 추출해 emit). */
export interface McpToolResource {
  uri: string;
  mimeType?: string;
  text?: string;
}

/** 도구 위험 등급 — 승인 카드가 "왜 승인이 필요한지"를 보여 주는 근거. 백엔드 config/tool-policy 의 ToolRiskClass 와 같은 값. */
export type ToolRiskClass = "read" | "write" | "destructive" | "exec" | "network" | "external" | "control";

/** 승인 거절 사유 — 백엔드 approval-gate 의 ApprovalRejectReason 과 같은 값(user: 사람이 거절, timeout: 무응답 만료, abort: 요청 중단 등). */
export type ApprovalRejectReason = "timeout" | "user" | "abort" | "parked" | "unattended" | "policy_floor";

/**
 * 도구 실행 안에서 정책이나 서킷이 막아 실행하지 않은 호출의 종류 — 백엔드 tool-contract 의 ToolPolicyDenialKind 와 같은 값.
 * role: 역할 게이트 · hook: 정책 훅 · egress: 반출 관문(내부 전용 작업) · args: 위험 인자·작업 폴더 밖 경로 인자 · ssrf: SSRF 가드에 막힌 주소 ·
 * circuit: 서킷 차단(같은 도구가 반복 실패해 잠시 막았다 — 정책 거절이 아니라 잠시 뒤 풀린다, 화면은 "일시 차단").
 */
export type ToolPolicyDenialKind = "role" | "hook" | "egress" | "args" | "ssrf" | "circuit";

/**
 * 에이전트 작업 스텝의 거절 표지 — 도구 호출을 실행하지 않은 까닭(백엔드 agent-task/step-denial 과 같은 값, 스텝의 denial 칸).
 * 어휘는 채팅 도구 카드 요약(mcp_tool_result.summary)과 같고 둘 중 하나만 실린다:
 * deniedReason: 승인을 받지 못했다(사람의 거절·무응답 만료·승인 창 없음·정책 바닥, 중단은 싣지 않는다) ·
 * deniedPolicy: 도구 실행 안에서 정책이나 서킷이 막았다(종류 — circuit 이면 "일시 차단"). 거절한 자리가 싣는다 — 일반 실패·성공·옛 스텝에는 없다.
 * deniedRetryAfterMs: 서킷 차단(deniedPolicy circuit)에만 — 막힌 순간 기준 차단이 풀릴 때까지 남은 시간(ms, 0 이상 정수). 스텝은 나중에 다시 열리므로
 * 화면은 스텝 기록 시각(created_at, 진행 알림은 ts) + 이 값으로 지금 기준 남은 시간을 셈하고, 지났으면 시간을 보이지 않는다. 모르면 없다.
 */
export type AgentTaskStepDenial =
  | { deniedReason: ApprovalRejectReason }
  | { deniedPolicy: ToolPolicyDenialKind; deniedRetryAfterMs?: number };

/**
 * 스트림 이벤트 공통 봉투(F19.11, 2026-09-17) — 채팅 스트림 이벤트에 서버가 덧붙이는 이어받기 커서.
 * `streamId` 는 스트림(한 번의 생성)마다 새로 발급되고 `seq` 는 그 안에서 1부터 단조 증가한다(토큰 포함).
 * 클라이언트는 마지막으로 받은 값을 기억해 재연결 시 `resume{streamId, afterSeq}` 로 보내고,
 * `seq <= afterSeq` 인 이벤트는 중복이므로 무시한다. 구 서버는 필드가 없다.
 */
export interface WsStreamEnvelope {
  streamId?: string;
  seq?: number;
}

/** 재연결 후 놓친 에이전트 작업 진행 이벤트 요청 — 서버는 afterSeq 뒤 이벤트를 다시 보내고, 남아 있지 않으면 `agent_task_resync` 를 보낸다. */
export interface WsAgentTaskResumeRequest {
  type: "agent_task_resume";
  /** 마지막으로 받은 agent_task_progress 의 seq */
  afterSeq: number;
}

/**
 * 앱 수준 생존 확인(2026-10-29) — 브라우저는 프로토콜 ping 을 볼 수 없어 half-open 소켓을 늦게 안다.
 * 클라이언트가 주기적으로 보내면 서버가 즉시 `pong`(같은 t)으로 답한다. 빈도 제한·활동 갱신에 세지 않는다.
 */
export interface WsPingRequest {
  type: "ping";
  /** 클라이언트가 붙인 값(보낸 시각 등) — pong 에 그대로 돌아온다 */
  t?: number;
}

/** 재연결 후 끊긴 스트림 이어받기 요청 — 커서가 없거나 다른 스트림이면 서버는 미전달 이벤트만 재생한다(종전 동작). */
export interface WsResumeRequest {
  type: "resume";
  /** 게스트 스트림 키 */
  anonSessionId?: string;
  /** 비교 모드 레인 */
  lane?: string;
  /** 마지막으로 받은 이벤트의 streamId */
  streamId?: string;
  /** 마지막으로 받은 이벤트의 seq — 같은 스트림이면 이 뒤 이벤트만 재생 */
  afterSeq?: number;
  /**
   * true 면 streamId 가 등록된 스트림과 정확히 같을 때만 이어받는다 — 다르거나 없으면 서버는 아무것도 바꾸지 않고
   * `resume_none` 으로 답한다(같은 키로 생성 중인 다른 탭을 빼앗지 않는다). init.capabilities.exactResume 인 연결에서만 보낸다. (2026-10-29)
   */
  exact?: boolean;
}

export type WsServerEvent =
  | { type: "token"; token: string }
  | { type: "thinking"; token: string; messageId?: string }
  | { type: "thinking_summary"; summary: string; messageId?: string }
  /** 답변 검증 지적 — done 이후 judge 모델 1회 점검 결과. 지적이 없으면 이 이벤트는 오지 않는다. */
  | { type: "answer_verification"; issues: string; messageId?: string }
  | { type: "session_created"; sessionId: string }
  /**
   * 이 답변을 **실제로** 생성하는 모델 — 선택 모델이 아니라 자동 선택·쿼터 강등·외부→로컬 폴백을 거친 결과.
   * 값이 바뀔 때만 온다(첫 확정 1회 + 폴백 시 1회). 형식은 응답 model 과 같다(로컬은 bare id, 외부는 `<provider>:<model>`).
   */
  | { type: "served_model"; model: string }
  /** 연결 직후 서버 build id — 클라가 기억해 두고 다른 build 재수신 시 배포로 간주(reload). */
  | { type: "build_id"; buildId: string }
  /**
   * 인증 토큰 만료 임박 경고(쿨다운 있음). 웹은 HttpOnly 쿠키라 토큰을 못 읽으므로
   * REST refresh(쿠키 회전) 후 WS 재연결(새 핸드셰이크)로 갱신한다.
   */
  | { type: "token_warning"; message: string }
  /** 오류 시 디버그 본문 24h 임시 보관 고지(saveHistory=false 여도 재현용). */
  | { type: "debug_retained"; captureId: string; expiresAt: string; ttlHours: number }
  /**
   * 백엔드 메타 알림 (ws-chat-handler onSystemEvent).
   * 현재 소비: 'model_fallback' — 선택 모델 실패로 다른 모델이 답했음을 고지.
   */
  | {
      type: "system_event";
      payload: { type: string; message: string; metadata?: Record<string, unknown> };
    }
  | {
      type: "done";
      messageId?: string;
      /** 백엔드 실제 페이로드(ws-chat-handler): 스트리밍 완료 시 토큰 메트릭. tokensPerSec 는 toFixed(2) 문자열. */
      metrics?: { tokensPerSec: string; tokenCount: number };
      /** 아티팩트가 있으면 raw 코드펜스가 placeholder 로 치환된 본문 — 클라가 누적 본문을 이걸로 reset. */
      cleanedContent?: string;
      /** 같은 clientRequestId 의 재전송이라 새 생성 없이 끝냈음(140) */
      deduplicated?: boolean;
      /** 작업 게이트 제안 — 이 요청은 여러 단계의 작업(agent-task)으로 처리하는 편이 낫다는 판정 확률. 서버 설정이 on 이고 기준 이상일 때만 온다 */
      taskSuggestion?: { pTrue: number };
    }
  /** 중단 확인 — streamId 는 중단한 스트림(레지스트리에 붙어 있었을 때만, 2026-10-29) */
  | { type: "aborted"; message?: string; streamId?: string }
  /**
   * 끊겼던 스트림 이어받기 (2026-09-05). 클라이언트가 재연결 후 `{type:"resume", anonSessionId?}` 를
   * 보내면 서버가 진행 중(또는 방금 끝난) 스트림의 본문 스냅샷을 주고 이어서 스트리밍한다.
   * content 는 지금까지의 답변 전체 — 클라는 마지막 assistant 본문을 이 값으로 되돌린 뒤 후속
   * token 을 이어 붙인다. finished=true 면 뒤따르는 done/error 로 곧 끝난다.
   */
  | {
      type: "stream_resume";
      messageId?: string;
      sessionId?: string;
      content: string;
      thinking?: string;
      finished: boolean;
      /** 이 스트림의 식별자(F19.11) — 클라이언트 커서가 다르면 새 스트림으로 본다 */
      streamId?: string;
      /** 스냅샷이 반영한 마지막 순번 */
      lastSeq?: number;
      /** 재생해야 할 이벤트 일부가 링버퍼에서 밀려났음 — 아티팩트는 done.cleanedContent 로 재구성할 것 */
      gap?: boolean;
      /** 마지막으로 발행한 served_model 값 — 링에서 밀려났어도 답하는 모델을 알 수 있게 스냅샷에 싣는다 */
      servedModel?: string;
    }
  /** resume 요청에 이어받을 스트림이 없음 — 클라는 대기 상태를 풀면 된다. exact 요청이면 요청한 streamId 를 돌려준다. */
  | { type: "resume_none"; streamId?: string }
  /** 앱 수준 `ping` 응답 — t 는 ping 이 보낸 값 그대로(숫자가 아니었으면 없음). */
  | { type: "pong"; t?: number }
  /**
   * 에이전트 작업 진행 이벤트를 일부 놓쳤고 서버에 더는 남아 있지 않다(보관 범위 초과·서버 재시작) —
   * 클라이언트는 보고 있는 작업·승인함을 REST 로 다시 읽는다. `agent_task_resume` 의 응답으로만 온다.
   */
  | { type: "agent_task_resync" }
  /**
   * 이 답변의 웹검색 출처(F19.4) — 사전 주입 검색은 생성 시작 전, web_search 도구는 호출 직후 온다.
   * 같은 턴에 여러 번 오면 마지막 목록이 본문 [N] 의 번호 체계다(서버도 마지막 목록을 저장한다).
   */
  | { type: "search_sources"; messageId?: string; sources: SearchSourceRef[] }
  /** 이 턴의 웹 검색 횟수(D12) — 검색할 때마다 지금까지의 합계. 규칙은 @openmake/config search-count, 저장값(ChatMessage.searchCount)과 같다 */
  | { type: "search_count"; messageId?: string; count: number }
  | {
      type: "error";
      message: string;
      /** 에러 분류(quota_exceeded / api_keys_exhausted / provider code 등) */
      errorType?: string;
      /** 재시도 가능까지 남은 초(quota/키 소진). */
      retryAfter?: number;
      /** 키 쿨다운 해제 시각(ISO) — api_keys_exhausted. */
      resetTime?: string;
      totalKeys?: number;
      keysInCooldown?: number;
    }
  | { type: "init"; data?: unknown; capabilities?: WsServerCapabilities }
  | {
      type: "agent_selected";
      agent: {
        type: string;
        name: string;
        /** 영어 표시 이름 — 한국어 외 UI 는 이것을 쓴다(산업·범용 에이전트만, 커스텀 에이전트는 없음) */
        nameEn?: string;
        emoji?: string;
        phase?: string;
        reason?: string;
        confidence?: number;
      };
    }
  | {
      type: "skills_activated";
      skillNames: string[];
      /** 시스템 시드 스킬의 영어 표시 이름(스킬 이름 → 영어) — 사용자·확장 스킬은 없다 */
      skillNamesEn?: Record<string, string>;
    }
  // MCP 도구 호출 진행 (백엔드 ws-chat-handler onMcpToolStart/onMcpToolResult)
  | { type: "mcp_tool_start"; toolName: string; messageId?: string }
  // 채팅 도구 승인(W3 S3, ws-chat-handler onChatApprovalPending/Decided) — 결정은 REST /api/chat/approvals/:approvalId/approve|reject
  | {
      type: "chat_approval_pending";
      approvalId: string;
      toolName: string;
      /** 승인 카드에 보일 인자 — 비밀 값을 가린 사본(실행은 원래 인자로 한다) */
      args: Record<string, unknown>;
      riskClass: ToolRiskClass;
      /** 무응답 만료 시각(epoch ms) — 지나면 거절(timeout)로 끝난다 */
      expiresAt: number;
      /** 이 호출이 갈 외부 서버의 표시 이름 — 외부 서버 도구가 아니거나 서버를 찾지 못하면 없다 */
      serverName?: string;
      /**
       * 이 대화에서 그 서버를 계속 허용할 수 있는가 — true 일 때만 카드가 선택지를 보인다. 고르면 approve 본문에 `allowServerInChat: true` 를 싣고,
       * 그 뒤 이 대화에서 그 서버의 모든 도구는 승인을 묻지 않는다. 정책이 모든 호출을 묻게 돼 있거나 다른 까닭으로도 묻는 호출이면 없다.
       */
      canAllowServer?: boolean;
      messageId?: string;
    }
  | { type: "chat_approval_decided"; approvalId: string; decision: "approved" | "rejected"; reason?: ApprovalRejectReason; messageId?: string }
  | {
      type: "mcp_tool_result";
      toolName: string;
      resources?: McpToolResource[];
      /**
       * 도구 호출 요약 — 채팅의 도구 카드가 보여 준다. 결과 전문이 아니라 앞부분(서버가 자름)이다.
       * denied: 승인을 받지 못했거나 정책·서킷이 막아 실행하지 않은 호출(ok 는 false · preview 는 모델에게 돌려준 거절 글).
       * deniedReason: 승인 거절의 사유 — chat_approval_decided.reason 과 같은 어휘(user 사람이 거절 · timeout/parked 무응답 · unattended 승인 창을 띄울 수 없는 클라이언트 · policy_floor 정책 바닥). 시작 알림 없이 이 결과만 온다(durationMs 0).
       * deniedPolicy: 도구 실행 안에서 정책이나 서킷이 막은 호출의 종류(ToolPolicyDenialKind, circuit 이면 "일시 차단") — 시작 알림 뒤에 온다(그 "실행 중" 항목을 닫는다). deniedReason 과 함께 실리지 않는다.
       * deniedRetryAfterMs: 서킷 차단(deniedPolicy circuit)에만 — 막힌 순간 기준 차단이 풀릴 때까지 남은 시간(ms, 0 이상 정수). 받은 시각 기준으로 "약 N분 뒤 다시"를 붙인다. 모르면 없다.
       * allowedServerKey·allowedServerName: 사용자가 이 대화에서 계속 허용한 외부 서버의 호출 — 묻지 않고 실행했거나, 방금 카드에서 계속 허용을 골랐다. 허용 취소(DELETE /api/chat/approvals/allowed/:sessionId/:serverKey)에 쓴다.
       */
      summary?: {
        ok: boolean;
        durationMs: number;
        args?: string;
        preview?: string;
        denied?: boolean;
        deniedReason?: ApprovalRejectReason;
        deniedPolicy?: ToolPolicyDenialKind;
        deniedRetryAfterMs?: number;
        allowedServerKey?: string;
        allowedServerName?: string;
      };
      messageId?: string;
    }
  // 채팅 모드 진행 (백엔드 ws-chat-handler onModeProgress) — progress 모양은 그 모드가 정한다. modeId 는 add-on id
  | { type: "chat_mode_progress"; modeId: string; progress: Record<string, unknown>; messageId?: string }
  // 아티팩트 스트리밍 (백엔드 ws-chat-handler.ts 송출)
  | { type: "artifact_start"; artifact: ArtifactMeta; messageId?: string }
  | { type: "artifact_chunk"; id: string; delta: string; messageId?: string }
  | { type: "artifact_end"; id: string; messageId?: string }
  // 에이전트 작업 진행상황 (백엔드 sockets/handler.ts agent_task_progress relay)
  | {
      type: "agent_task_progress";
      taskId: string;
      status: string;
      progress: number;
      currentTurn: number;
      /**
       * 방금 기록된 스텝 요약(4-5 실시간 스트림) — "현재 단계" 라이브 표시용.
       * denial: 실행하지 않은 호출의 거절 표지 — 거절 스텝에만 실린다(카드는 "실패" 대신 "거절됨 · 사유").
       */
      step?: { stepType: string; toolName?: string; preview?: string; denial?: AgentTaskStepDenial };
      /** 승인 이관·에스컬레이션·철회 대상 승인 id(HITL 2단계) — 계획 편집 알림엔 없다 */
      approvalId?: string;
      /** 승인·계획 변경 알림 사유 — 받은 클라이언트는 승인함(·계획)을 다시 읽는다. "isolation" 은 종료 뒤 worktree 정리 결과(isolation.outcome)를 알린다 — 받은 쪽은 격리 표시만 갱신한다 */
      reason?: "assigned" | "escalated" | "revoked" | "plan_edited" | "isolation";
      /** 로컬 실행의 worktree 격리 상태(200) — 시작 때 한 번, 종료 정리 뒤(reason "isolation") 한 번 실린다 */
      isolation?: AgentTaskIsolation;
      /** 멈춘 작업이 기다리는 것 — "device_wait" 는 로컬 기기 연결 대기, "hitl_parked" 는 사용자 답 대기, "browser_takeover" 는 사용자가 브라우저를 넘겨받음 */
      waitReason?: string;
      /** 사용자별 순번(증가) — 재연결 때 `agent_task_resume{afterSeq}` 로 보내면 그 뒤 이벤트만 다시 받는다 */
      seq?: number;
      /** 서버가 이벤트를 낸 시각(epoch ms) */
      ts?: number;
    };
/** 조직 역할 (127) */
export type OrgRole = "owner" | "admin" | "member";

/** 사용자 관점 조직 멤버십 — GET /api/users/me/organizations (F22 Phase A) */
export interface OrgMembership {
  orgId: string;
  name: string;
  slug: string;
  role: OrgRole;
  monthlyTokenBudget: number | null;
}

/** 활성 조직 컨텍스트 — /api/auth/me 의 activeOrganization (null = 개인) */
export interface ActiveOrganization {
  orgId: string;
  orgRole: OrgRole;
}

export interface MePayload {
  user: User;
  /** F22 Phase A: 활성 조직(없으면 null). 구 서버는 필드 자체가 없다. */
  activeOrganization?: ActiveOrganization | null;
}
export * from "./knowledge";
export * from "./api-errors";
export * from "./model-assignments";
export * from "./admin-local-bridge";
export * from "./agent-task-metrics";
export * from "./mcp-monitoring";
export * from "./conversation-share";
export * from "./agent-task-isolation";
export * from "./desktop-update";
export * from "./default-model-selection";
export * from "./browser-session";
export * from "./gateway-models";

export * from "./developer-quickstart";
