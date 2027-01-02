import { create } from "zustand";
import { persist, createJSONStorage, type StateStorage } from "zustand/middleware";
import type {
  AgentTaskIsolation,
  AgentTaskStepDenial,
  ChatMessage as SharedChatMessage,
  ChatRole,
  SearchSourceRef,
  ToolRiskClass,
  UserRole,
  WsAttachedFile,
} from "@openmake/shared-types";
import { enqueueFollowup, removeFollowup, type QueuedFollowup } from "./followup-queue";
import { startToolCall, finishToolCall, settleToolCalls, type ToolCallView, type ToolCallSummary } from "./tool-calls";
import { uuid } from "./local-id";
import type { AccountProtectionNotice } from "./account-protection-notice";
import type { Making } from "./turn-summary";

/**
 * 채팅 메시지 (기존 state.js chatHistory 항목 대응).
 * shared-types ChatMessage 를 기반으로 store 고유 필드(streaming)만 확장한다.
 */
interface ChatMessage extends Pick<SharedChatMessage, "role" | "content" | "images"> {
  /** 이 답변을 만들며 모델이 부른 도구(lib/tool-calls) — 새로고침하면 남지 않는다(서버가 저장하지 않는 표시용 요약) */
  toolCalls?: ToolCallView[];
  /** 서버 messageId (WS done 이벤트 · 다시 연 대화는 이력의 clientMessageId) — 메시지 피드백(👍/👎) 전송용 (assistant 메시지). */
  id?: string;
  /** 내가 이 답에 남긴 마지막 👍/👎 — 다시 연 대화의 이력에서(D10). 표시 전용, 히스토리 payload 에는 싣지 않는다 */
  feedback?: "thumbs_up" | "thumbs_down";
  /** 히스토리에서 불러온 DB 메시지 id — "여기서 분기"(clone uptoMessageId) 기준점. 스트리밍 중 메시지엔 없다. */
  dbId?: string;
  /** 스트리밍 진행 중 여부 (assistant 메시지) */
  streaming?: boolean;
  /** 에이전트 작업 메시지 — agent_task_progress 로 라이브 업데이트되는 메시지 식별자 */
  taskId?: string;
  /** 추론(thinking) 내용 — ws thinking 이벤트로 누적, 타임라인 블록으로 표시 */
  reasoning?: string;
  /** 추론 요약 헤드라인 — 생각 종료 시 별도 모델이 생성 (ws thinking_summary, 클로드 웹식) */
  reasoningSummary?: string;
  /** 구조화 답변 데이터 (structuredMode=true 시 REST /api/chat/structured 응답). 있으면 카드 UI 로 렌더. */
  structured?: StructuredAnswerData;
  /** 에이전트 작업이 승인 대기(paused)일 때 표시할 대기 중 도구 호출 — 채팅 인라인 승인. */
  approvals?: PendingApproval[];
  /** 에이전트 작업 구조화 상태 — 채팅 인라인 카드(AgentTaskCard)로 렌더(이모지 대신 벡터 아이콘). */
  agentTask?: AgentTaskState;
  /** 표시 전용 시스템 안내(예: 가로채기 모드 안내) — 백엔드 history payload 에는 제외(스냅샷 전용). */
  notice?: boolean;
  /** 답이 끊긴 안내(notice) — error: 오류로 끝남 · stopped: 사용자가 멈춤. 메시지 목록이 답 자리에 "다시 시도" 와 함께 그린다 */
  noticeKind?: "error" | "stopped";
  /** 오류 안내의 분류(ws error.errorType — 제공자 오류는 ProviderErrorCode 소문자) — "다른 모델로" 를 보일지 정한다(L14). 표시 전용 */
  errorType?: string;
  /** 답 소요 시간(ms) — 이번 브라우저에서 잰 턴 시간(보내기 → 끝). 다시 연 기록의 답은 서버가 저장한 생성 시간(responseTimeMs)이고, 저장값이 없으면 없다 */
  elapsedMs?: number;
  /** user 메시지에 파일 첨부가 있었음 — 첨부 원본은 히스토리 미보존이라 재생성 대상에서 제외. */
  hasAttachments?: boolean;
  /**
   * 모델 폴백 고지 — 선택한 모델이 실패해 다른 모델이 답한 경우.
   * 표시가 없으면 사용자가 "선택한 모델이 답했다"고 오인한다(실측).
   */
  modelFallback?: { from: string; to: string; reason?: string; code?: string; toolRouteReason?: "tool_unsupported" | "empty_tool_turn" | "forced_tool_missing" };
  /**
   * 이 답변을 실제로 생성한 모델(ws served_model·stream_resume.servedModel, 히스토리는 DB model).
   * 선택 모델과 다를 수 있다(자동 선택·쿼터 강등·외부→로컬 폴백). 히스토리 payload 에는 싣지 않는다.
   */
  servedModel?: string;
  /** 웹검색 출처(F19.4) — 본문 [N] 인용 칩. ws search_sources 또는 히스토리 로드. 히스토리 payload 에는 싣지 않는다 */
  sources?: SearchSourceRef[];
  /**
   * 이 답의 웹 검색 횟수(D12) — 생성 중엔 ws search_count, 다시 연 기록은 저장값(searchCount). 요약 알약 "검색 N회" 가
   * 도구 호출 수 대신 이 값을 쓴다(사전 검색도 센다). 없으면 종전대로 도구 호출로 센다. 히스토리 payload 에는 싣지 않는다
   */
  searchCount?: number;
  /**
   * 이 답을 받으며 시작한 아티팩트 id(artifact_start) — 끝까지 받은 답은 본문의 `[[artifact:id]]` 가 카드가 되고,
   * done 없이 끝난 답(중지 · 오류)은 자리표시가 없어 메시지 목록이 이 목록으로 카드를 그린다. 히스토리 payload 에는 싣지 않는다
   */
  artifactIds?: string[];
  /**
   * 첨부 파일 작업으로 자동 위임한 카드 — "채팅으로 다시 보내기" 가 같은 첨부를 채팅으로 다시 보낼 때 쓴다.
   * 그리지 않고 히스토리 payload 에도 싣지 않는다(새로 고치면 카드와 함께 사라진다).
   */
  rerouteAttachments?: { files?: Array<WsAttachedFile & { rawFile?: File }>; images?: string[] };
}

/**
 * 토글이 아니라 문구를 보고 에이전트 작업으로 보낸 까닭 — 카드에 위임 안내와 "채팅으로 다시 보내기" 를 그린다.
 * report: 조사형 보고서(lib/report-task-intent) · file: 첨부 + 파일 가공 의도(lib/file-task-intent, Option B)
 * document: 채팅으로 보낸 문서 파일 제작 요청을 서버가 그대로 맡겼다(lib/agent-task-progress startedTaskOf) — 앞에 "맡겼다" 는 답변이 있다
 */
export type AgentTaskAutoDelegation = "report" | "file" | "document";

/** 재생성 · 다시 시도 요청(MessageList → Composer). model 은 이번 한 번만 쓰는 모델(L14) — 없으면 selectedModel */
export interface ResendRequest {
  fromIndex: number;
  content: string;
  images?: string[];
  model?: string;
}

/** "채팅으로 다시 보내기" 진행 — 카드(MessageList)가 요청하고 소켓을 가진 Composer 가 처리한다(lib/agent-task-chat-reroute). */
export interface ChatRerouteState {
  taskId: string;
  /** requested: 눌렀다 · working: 취소·전송 중 · failed: 실패(카드가 까닭을 보인다) */
  phase: "requested" | "working" | "failed";
  /** cancel: 작업을 멈추지 못했다(채팅으로 보내지 않았다) · send: 채팅으로 보내지 못했다 */
  failure?: "cancel" | "send";
}

/** 에이전트 작업 인라인 카드 상태. */
export interface AgentTaskState {
  goal: string;
  status: string; // pending | running | paused | completed | failed | cancelled
  currentTurn: number;
  progress: number;
  /** 완료 시 결과 본문(markdown). */
  result?: string;
  /** 완료 시 deliverable 아티팩트 id 목록(store 에 등록됨 → 칩 렌더). */
  artifactIds?: string[];
  /** 완료 시 workspace 산출물 파일 경로 목록. */
  files?: string[];
  /** 완료 시 코드 작업(openmake_code) git diff — 있으면 카드에 DiffView 로 렌더. */
  diff?: string;
  /** 실패 사유(오류 코드 또는 원문)와 서버 분류 — 실패한 작업의 카드가 원인과 다음 행동을 보인다. */
  error?: string;
  failureClass?: string | null;
  /** 멈춘 작업이 기다리는 것 — device_wait 면 로컬 기기 연결을 기다린다(승인 대기와 구분해 보인다). */
  waitReason?: string;
  /**
   * 방금 실행된 스텝 요약(4-5 실시간 스트림) — "현재 단계" 라인 표시. denial: 실행하지 않은 호출의 거절 표지(거절 스텝에만).
   * at: 서버가 그 진행 알림을 낸 시각(ts, 없으면 받은 시각 epoch ms) — 서킷 차단의 남은 시간을 지금 기준으로 다시 셈하는 기준.
   */
  lastStep?: { stepType: string; toolName?: string; preview?: string; denial?: AgentTaskStepDenial; at?: number };
  /** 로컬 실행 worktree 격리 상태(200) — 서버 값(진행 이벤트·작업 조회)을 그대로. 없으면 표시 없음. */
  isolation?: AgentTaskIsolation;
  /** 문구를 보고 자동 위임한 작업이면 그 까닭 — 토글로 시작한 작업엔 없다. */
  autoDelegated?: AgentTaskAutoDelegation;
}

/** 에이전트 작업 도구 호출 승인 대기 (백엔드 approval-gate PendingApproval 대응). */
export interface PendingApproval {
  approvalId: string;
  taskId: string;
  toolName: string;
  args: Record<string, unknown>;
  /** 실행 전 미리보기(unified diff, 138) — 파일 쓰기 도구만 */
  preview?: string;
}

/** 채팅 도구 승인 대기(W3 S3, ws chat_approval_pending) — 스트리밍 답변 아래 승인 카드로 그린다. */
export interface PendingChatApproval {
  approvalId: string;
  toolName: string;
  /** 비밀 값을 가린 사본 */
  args: Record<string, unknown>;
  riskClass: ToolRiskClass;
  /** 무응답 만료 시각(epoch ms) — 지나면 서버가 거절(timeout)로 끝낸다 */
  expiresAt: number;
  /** 이 호출이 갈 외부 서버의 표시 이름 */
  serverName?: string;
  /** 이 대화에서 그 서버를 계속 허용할 수 있는가 — 서버가 허락한 호출에만 선택지를 보인다 */
  canAllowServer?: boolean;
}

/** 채팅 모드(add-on) 진행상황 — 모양은 그 모드의 웹 add-on 이 정한다(addons/types.ts ChatModeExtension.toProgress). */
interface ModeProgressInfo {
  modeId: string;
  progress: unknown;
}

/** 오케스트레이터 작업 1건 (백엔드 orchestrator_plan/orchestrator_task 이벤트의 task 대응). */
interface OrchestratorTaskInfo {
  id: string;
  capability: string;
  instruction?: string;
  status: "pending" | "running" | "ok" | "failed";
  summary?: string;
  ms?: number;
  /** 이 작업을 실제로 처리한 모델(서버가 실행 대상을 알 때만) */
  model?: string;
  /** 실패 종류 코드(서버 판정, 실패일 때만) */
  reason?: string;
  /** 실패했고 실행 대상이 외부일 때 그 provider id(서버가 보낼 때만) */
  provider?: string;
  /** 웹 표시용 — running 으로 바뀐 시각(이미 running 이면 유지) */
  startedAt?: number;
}

/**
 * 멀티모달 오케스트레이터 진행상황 (ws system_event payload.type=orchestrator_status|plan|task).
 * phase 는 status 이벤트, tasks 는 plan 으로 채워지고 task 이벤트로 상태가 갱신된다.
 */
interface OrchestratorProgressInfo {
  phase: "planning" | "executing" | "synthesizing";
  detail?: string;
  complexity?: string;
  tasks: OrchestratorTaskInfo[];
}

/**
 * 구조화 답변 (백엔드 schemas/structured-answer.schema.ts StructuredAnswer 대응).
 * structuredMode 에서 POST /api/chat/structured 가 반환. content 에는 동일 내용의 markdown 도 함께 저장된다.
 */
export interface StructuredAnswerData {
  intent: string;
  title: string;
  conclusion: string;
  summary?: string;
  sections: {
    heading: string;
    body: string;
    bullets?: string[];
    table?: { headers: string[]; rows: string[][] };
  }[];
  risks?: string[];
  action_items?: string[];
  confidence: "high" | "medium" | "low";
}

export type { ChatRole };

/**
 * 아티팩트 (claude.ai-style 산출물). 백엔드 ws artifact_* 스트림으로 누적되거나
 * REST GET /api/sessions/:sid/artifacts 로 복원된다.
 */
export interface Artifact {
  id: string;
  kind: string;
  title: string;
  lang: string | null;
  content: string;
  /** 스트리밍 진행 중 (artifact_start ~ artifact_end) */
  streaming?: boolean;
  /**
   * 본문이 아직 서버에 없다 — artifact_start 부터 그 답의 done 까지(서버는 답을 끝낼 때 저장한다).
   * done 없이 끝난 답(중지 · 오류 · 끊긴 채 이어받지 못함)의 아티팩트는 계속 true 라, 서버가 필요한 동작(내보내기 변환 ·
   * 공유 · 댓글 · 버전)을 감춘다. 같은 id 를 다시 받아 그 답이 done 으로 끝나면 지운다. 저장본 · 작업 산출물에는 없다.
   * 끊긴 것으로 보일지는 isArtifactInterrupted 로 본다(지금 흐르는 답의 것은 아직 받는 중이다).
   */
  unsaved?: boolean;
  /** Agent Task 산출물이면 원본 task id — 세션 artifacts 테이블이 아닌 스텝 저장분이라
   *  export(pdf/docx)가 task 전용 엔드포인트를 타야 한다. 채팅 아티팩트는 미설정. */
  taskId?: string;
}

export type ChatStyle = "concise" | "default" | "verbose";
export function isChatStyle(value: unknown): value is ChatStyle {
  return value === "default" || value === "concise" || value === "verbose";
}

/** 추론 강도 — thinkingEnabled 가 켜졌을 때만 의미. 백엔드 ws `thinkingLevel` 계약과 1:1. */
type ThinkingLevel = "low" | "medium" | "high";
export type AgentThinkingLevel = "off" | ThinkingLevel;

/** store 인증 사용자 — shared-types User 의 표시용 부분집합 (name 은 username 매핑). */
interface AuthUser {
  id: string;
  email: string;
  name?: string;
  role: UserRole;
  /** 활성 조직 (F22) — 없으면 null. 조직 공유 자원 노출·공유 토글 표시 조건. */
  activeOrgId?: string | null;
  activeOrgRole?: "owner" | "admin" | "member" | null;
}

interface AppState {
  // 채팅
  chatHistory: ChatMessage[];
  currentSessionId: string | null;
  /**
   * 대화를 연 쪽이 알던 제목(그 세션 id 와 함께) — openChatSession·loadSessionIntoStore 가 담고 clearChat 이 비운다.
   * 채팅 헤더는 "최근 대화" 목록 캐시에 없는 대화(프로젝트 대화·오래된 대화·방금 분기한 대화)일 때 이것을 쓴다.
   * 세션 id 가 바뀌면(스트림이 다른 세션을 알려 준 때 등) 쓰지 않는다.
   */
  knownSessionTitle: { sessionId: string; title: string } | null;
  isGenerating: boolean;
  /** 대화를 지울 때마다 1 늘어난다(clearChat) — 지운 시점에 흐르던 답변을 소켓 훅이 중단·무시하는 신호 */
  chatEpoch: number;
  /** empty state 빠른 시작 카드 → composer prefill 용 드래프트 */
  inputDraft: string;
  /** 현재 응답에 선택된 에이전트 + 활성 스킬 (ws agent_selected / skills_activated) */
  activeAgent: { name: string; emoji?: string } | null;
  activeSkills: string[];
  /** 사용자가 채팅에 적용한 커스텀 에이전트(페르소나). 지정 시 WS userAgentId 로 전송돼 백엔드가 해당 system_prompt 를 주입. 네비게이션·재방문에 유지되도록 영속. */
  activeUserAgent: { id: string; name: string; icon?: string | null } | null;
  /** add-on 컨텍스트 참조(컴포저 선택기, add-on id → 참조) — 같은 대화 내에서만 유지. 대화 전환/새 대화 시 리셋(clearChat + 로드 지점) — 다른 대화로 누수되면 무관한 질문까지 그 add-on 의 도구로 유도된다. */
  contextRefs: Record<string, { id: string; title: string }>;
  /** 실행 중인 채팅 모드의 진행상황 — 생성 중에만 값이 있다 */
  modeProgress: ModeProgressInfo | null;
  /** 오케스트레이터 진행상황 (ws system_event orchestrator_*) — 스트리밍 중 배너로 표시, done/skipped 시 clear. */
  orchestratorProgress: OrchestratorProgressInfo | null;
  /** 스트리밍 assistant 가 생기기 전에 도착한 served_model — 첫 자리표시가 생길 때 싣고 비운다(그 전엔 "분석 중" 표시에 노출) */
  pendingServedModel: string | null;
  /** 현재 실행 중인 MCP/내장 도구명 (ws mcp_tool_start→표시, mcp_tool_result/done→clear). */
  activeTool: string | null;
  /** 보이는 글 없이 만드는 중인 것(system_event generation_progress) — 글·생각·도구·아티팩트가 오거나 턴이 시작·종료되면 비운다 */
  preparing: Making | null;
  /**
   * 재생성 요청 — MessageList(소켓 미보유)가 등록하고 Composer(단일 소켓 보유)가 처리.
   * fromIndex 이후 히스토리를 잘라낸 뒤 content/images 를 재전송한다.
   * model 이 있으면 이번 한 번만 그 모델로 보낸다(오류 안내의 "다른 모델로", L14) — 저장한 기본 모델 · selectedModel 은 그대로다.
   */
  resendRequest: ResendRequest | null;
  /** 자동 위임 작업을 채팅으로 다시 보내기 — 카드가 요청하고 Composer 가 처리한다. 대화를 지우면 비운다 */
  chatReroute: ChatRerouteState | null;
  /** 답변 중에 보낸 후속 메시지 대기열 — 답변이 끝나면 use-chat-socket 이 순서대로 하나씩 보낸다(lib/followup-queue) */
  followupQueue: QueuedFollowup[];
  /** 지금 답변에서 모델이 부른 도구 — 답변이 끝나면 그 답변 메시지의 toolCalls 로 옮긴다 */
  turnToolCalls: ToolCallView[];
  /** 지금 답변이 기다리는 채팅 도구 승인 — 결정(chat_approval_decided)·스트림 종료·대화 전환 시 비운다 */
  pendingChatApprovals: PendingChatApproval[];
  /** 마지막으로 보낸 턴의 시작 시각(setStreaming(true)) — 활동 표시의 경과 초와 답의 elapsedMs. 대화를 지우면 비운다 */
  turnStartedAt: number | null;

  // 아티팩트
  artifacts: Artifact[];
  activeArtifactId: string | null;
  artifactPanelOpen: boolean;
  /**
   * 답이 끝나며(setStreaming(false)) 받은 데까지로 멈춘 아티팩트 id — 서버는 중지·오류 때 artifact_end 를 보내지 않는다.
   * 끊김(소켓 닫힘)으로 멈춘 생성을 이어받으면(resumeAssistant) 다시 생성 중으로 돌린다. 새 턴(setStreaming(true))·대화 지우기에서 비우고,
   * 아티팩트 목록을 바꾸면(setArtifacts) 목록에 남은 id 만 둔다.
   */
  interruptedArtifactIds: string[];
  /** 지금 턴에서 시작한 아티팩트 id — 그 답이 done 으로 끝나면(서버 저장) unsaved 를 지운다. 새 턴에서 비운다 */
  turnArtifactIds: string[];
  /**
   * 출처 패널 — 답 아래 "출처 N" 이 연 그 답의 출처 배열(같은 참조로 어느 답인지 안다). 오른쪽 칸은 아티팩트 패널과 함께 쓴다:
   * **나중에 연 것만 열린다** — openSourcesPanel 은 아티팩트 패널을 닫고, 아티팩트 패널을 여는 동작(setArtifactPanelOpen(true)·
   * startArtifact)은 출처 패널을 닫는다. 이 규칙은 이 파일의 그 동작들에만 있다. 보이는지는 selectOpenSources 로 본다.
   */
  sourcesPanel: { sources: SearchSourceRef[] } | null;

  // 워크스페이스 셸 (시안 v2 — 접힌 레일 · 명령 팔레트)
  /** 데스크톱 사이드바를 60px 레일로 접었는지 — 새로 고쳐도 유지(영속). 모바일 드로어는 늘 펼친다 */
  sidebarCollapsed: boolean;
  /**
   * 출처 · 아티팩트 패널을 열 때 사이드바를 레일로 접지 않는다 — 패널이 열린 동안 사용자가 사이드바를 다시 펼치면 true,
   * 다시 접으면 false(그 선택을 기억한다, 영속). 시안 v2: 패널을 열면 대화 열을 넓히려 레일로 접는다(AR1 · AR12).
   */
  sidebarKeptWithPanel: boolean;
  /** 패널이 사이드바를 레일로 접었는지 — 패널을 닫으면 펼쳐 되돌린다(영속: 새로 고친 뒤에도 되돌린다) */
  sidebarRailedByPanel: boolean;
  /** 명령 팔레트(⌘K)가 열려 있는지 — 사이드바·드로어의 검색 행과 단축키가 함께 연다 */
  commandPaletteOpen: boolean;
  /** 좁은 화면(lg 아래)의 메뉴 드로어가 열려 있는지 — 하단 탭 "메뉴" 와 채팅 머리줄 ☰ 이 같이 연다(components/mobile-sidebar). 영속하지 않는다 */
  mobileDrawerOpen: boolean;
  setMobileDrawerOpen: (open: boolean) => void;
  /** 명령 팔레트에서 고른 폴더 — 대화 기록 화면이 그 폴더로 거르고 비운다(K1) */
  historyFolderRequest: string | null;
  requestHistoryFolder: (folderId: string | null) => void;
  toggleSidebarCollapsed: () => void;
  setCommandPaletteOpen: (open: boolean) => void;

  // 모드 토글 (기존 state.js)
  thinkingEnabled: boolean;
  /** 추론 강도 — thinkingEnabled=true 일 때 전송. 모델별 지원값 정규화는 서버 담당. */
  thinkingLevel: ThinkingLevel;
  /** 켜진 채팅 모드의 add-on id — 모드끼리·에이전트 작업 모드와 상호배타. 요청에 modes[<id>]=true 로 실린다 */
  activeChatMode: string | null;
  agentTaskMode: boolean;
  /** 에이전트 작업 승인 3모드 — all=Manual(전부 승인·기본)·high-risk=Auto(고위험만)·none=Skip(전부 자동). */
  agentApprovalMode: "all" | "high-risk" | "none";
  /**
   * 사용자가 이 화면에서 승인 모드를 직접 골랐는가(setAgentApprovalMode). 자동 위임(첨부 가공·조사형 보고서)은 고른 값을 그대로 쓰고,
   * 고른 적이 없으면 종전 기본(high-risk)으로 돈다 — 기본값 all 은 고른 것이 아니다. 승인 모드처럼 새로 고침에는 남기지 않는다.
   */
  agentApprovalModeChosen: boolean;
  /** 에이전트 작업 추론 수준(184) — off 가 기본(종전 동작). 채팅의 thinkingLevel 과 별개(작업 단위). */
  agentThinkingLevel: AgentThinkingLevel;
  /** 에이전트 작업 Git repo URL(Phase 2) — 있으면 태스크가 해당 repo 를 clone 해 작업 후 PR 생성. */
  /** Cowork D2: 로컬 실행 토글 — ON 이면 작업이 데스크톱 앱이 연결한 폴더에서 실행(executor='local'). */
  agentLocalExecutor: boolean;
  /** 다중 디바이스(101): 로컬 실행 대상 브리지 디바이스 id — null 은 최근 접속 디바이스 폴백. */
  agentLocalDeviceId: string | null;
  /** 폴더 선택(102): 로컬 실행 폴더 — 연결 루트 기준 상대경로. null 은 루트. */
  agentLocalFolderRel: string | null;
  /**
   * 장기 실행(작성창 "장시간 실행" 토글) — ON 이면 다음 작업을 longRunning: {} 로 만든다. 기본 꺼짐.
   * 비용이 큰 선택이라 작업 하나를 보내면 꺼지고(composer submit), 새로 고침에도 남기지 않는다(partialize 제외).
   */
  agentLongRunning: boolean;
  mcpToolsEnabled: Record<string, boolean>;

  // 개인정보 설정 (설정 페이지 · 서버 preferences 영속) — 채팅 WS 메시지로 전송돼 백엔드가 존중.
  saveHistory: boolean; // false 면 서버가 대화 기록 저장 생략
  memoryLearning: boolean; // false 면 메모리 학습 비활성 (saveHistory 와 독립)

  // 모델 / 스타일
  selectedModel: string; // 'default' = 자동
  /** selectedModel 을 기록한 사용자 id — 저장 안 된 값 넘기기는 같은 사용자일 때만 한다(계정 전환 누수 방지). null = 모름(구 버전 값) */
  selectedModelOwner: string | null;
  style: ChatStyle;
  styleOwnerId: string | null;

  // 인증
  auth: { currentUser: AuthUser | null; isGuestMode: boolean };
  /** /api/auth/me 1회 동기화가 끝났는가 — 끝나기 전엔 게스트로 보이므로 role 가드가 판정을 미룬다 */
  authResolved: boolean;
  /**
   * 로그인 확인의 답을 충분히 기다렸다(답은 아직 없다) — 목록을 손님으로 우선 채우는 데만 쓴다(lib/use-viewer-known).
   * 권한·로그인 권유·이어 보기처럼 누구인지 알아야 하는 판정은 `authResolved` 를 본다.
   */
  authWaitOver: boolean;
  /** 요청이 많아(429) 누구인지 아직 모른다 — 손님이라고 말하지 않는다(lib/use-auth-busy). 서버가 답하면 풀린다 */
  authBusy: boolean;
  /** 서버가 적어 둔, 아직 확인하지 않은 보안 알림(components/account-protection-notice) — 다른 계정으로 바뀌면 보이지 않는다 */
  accountProtection: { userId: string; notice: AccountProtectionNotice } | null;

  // actions
  setChatHistory: (fn: (prev: ChatMessage[]) => ChatMessage[]) => void;
  appendMessage: (m: ChatMessage) => void;
  appendToken: (token: string) => void;
  /** 재연결 이어받기 — 마지막 assistant 본문을 서버 스냅샷으로 되돌리고 스트리밍 상태로 복귀 */
  resumeAssistant: (content: string, reasoning?: string) => void;
  /** 진행 중(또는 마지막) assistant 메시지에 모델 폴백 고지를 부착 */
  setModelFallback: (info: NonNullable<ChatMessage["modelFallback"]>) => void;
  /** 실제 응답 모델 — 스트리밍 assistant 에 기록(첫 토큰 전이면 자리표시 assistant 를 만든다) */
  setServedModel: (model: string) => void;
  appendThinking: (token: string) => void;
  setThinkingSummary: (summary: string) => void;
  setMessageSources: (sources: SearchSourceRef[]) => void;
  /** 이 턴의 웹 검색 횟수(D12, ws search_count) — 스트리밍 중인 답에 붙인다(없으면 자리표시를 만든다) */
  setMessageSearchCount: (count: number) => void;
  /**
   * 생성 표시를 켜고(새 턴) 끈다(답이 끝남). 끌 때 `saved` 는 그 답이 done 으로 끝났다는 뜻 — 서버가 이 턴의 아티팩트를
   * 저장했으므로 unsaved 를 지운다. 그 밖의 끝(중지 · 오류 · 끊김)은 아티팩트를 받은 데까지로 멈추고 unsaved 를 남긴다.
   */
  setStreaming: (v: boolean, opts?: { saved?: boolean }) => void;
  setCurrentSessionId: (id: string | null) => void;
  setInputDraft: (t: string) => void;
  setActiveAgent: (a: { name: string; emoji?: string } | null) => void;
  setActiveSkills: (s: string[]) => void;
  setActiveUserAgent: (a: { id: string; name: string; icon?: string | null } | null) => void;
  /** add-on 컨텍스트 참조 설정 — ref 가 null 이면 그 add-on 의 참조를 지운다 */
  setContextRef: (addonId: string, ref: { id: string; title: string } | null) => void;
  clearContextRefs: () => void;
  setModeProgress: (p: ModeProgressInfo | null) => void;
  /** 채팅 모드 토글 — 켜면 다른 모드와 에이전트 작업 모드는 꺼진다 */
  toggleChatMode: (addonId: string) => void;
  setOrchestratorProgress: (p: OrchestratorProgressInfo | null) => void;
  /** orchestrator_task 이벤트 — 같은 id 의 작업 상태를 갱신(plan 을 못 받았으면 추가). */
  updateOrchestratorTask: (task: OrchestratorTaskInfo) => void;
  setActiveTool: (t: string | null) => void;
  setPreparing: (making: Making) => void;
  /** 대기열에 넣는다 — 빈 메시지·상한 초과면 false */
  enqueueFollowup: (text: string) => boolean;
  removeFollowup: (id: string) => void;
  toolCallStarted: (toolName: string) => void;
  toolCallFinished: (toolName: string, summary?: ToolCallSummary) => void;
  /** 답변 종료 — 남은 실행 중 항목을 닫고 마지막 답변 메시지에 붙인다(답변 메시지가 없으면 버린다) */
  commitTurnToolCalls: () => void;
  requestResend: (r: ResendRequest) => void;
  clearResendRequest: () => void;
  setChatReroute: (r: ChatRerouteState | null) => void;
  setPrivacyPrefs: (patch: { saveHistory?: boolean; memoryLearning?: boolean }) => void;
  /** WS done 시 마지막 assistant 메시지에 서버 messageId 부여(+cleanedContent 시 본문 reset) — 피드백 전송용. */
  finalizeLastAssistant: (messageId: string, cleanedContent?: string) => void;
  clearChat: () => void;

  // 아티팩트 actions
  startArtifact: (meta: Omit<Artifact, "content" | "streaming">) => void;
  appendArtifactDelta: (id: string, delta: string) => void;
  endArtifact: (id: string) => void;
  setActiveArtifact: (id: string | null) => void;
  setArtifactPanelOpen: (v: boolean) => void;
  /** 출처 패널 열기 — 아티팩트 패널은 닫힌다(sourcesPanel 주석) */
  openSourcesPanel: (sources: SearchSourceRef[]) => void;
  closeSourcesPanel: () => void;
  setArtifacts: (list: Artifact[]) => void;
  /** 완료된 아티팩트들을 패널 자동 오픈 없이 store 에 등록(dedup by id) — 에이전트 작업 인라인용. */
  registerArtifacts: (list: Artifact[]) => void;

  toggle: (key: "thinkingEnabled" | "agentTaskMode") => void;
  setSelectedModel: (m: string, owner: string | null) => void;
  setAgentApprovalMode: (m: "all" | "high-risk" | "none") => void;
  setAgentThinkingLevel: (v: AgentThinkingLevel) => void;
  setAgentLocalExecutor: (v: boolean) => void;
  setAgentLongRunning: (v: boolean) => void;
  setAgentLocalDeviceId: (v: string | null) => void;
  setAgentLocalFolderRel: (v: string | null) => void;
  cycleStyle: () => void;
  setStyle: (m: ChatStyle) => void;
  cycleThinkingLevel: () => void;
  setThinkingLevel: (v: ThinkingLevel) => void;
  setAuth: (auth: AppState["auth"]) => void;
  setAuthResolved: (v: boolean) => void;
  setAuthWaitOver: (v: boolean) => void;
  setAuthBusy: (v: boolean) => void;
}

const STYLE_ORDER: ChatStyle[] = ["default", "concise", "verbose"];
// 낮음 → 보통 → 높음 순환. 기본 medium (기존 서버 폴백 high 보다 보수적 — 추론 토큰 낭비 억제).
const THINKING_LEVEL_ORDER: ThinkingLevel[] = ["low", "medium", "high"];

/**
 * primary(전용) 모드 — 상호배타. 하나를 켜면 나머지는 자동으로 꺼진다.
 * 백엔드 message-pipeline 은 primary 모드 "하나"만 실행하고 나머지는 조용히 무시하므로,
 * 동시 활성 시 UI 에는 켜진 것처럼 보이지만 실제로는 안 먹는 착시를 제거하기 위함.
 */
const PRIMARY_MODE_KEYS = [
  "agentTaskMode",
] as const;

/** SSR(서버 평가) 시 localStorage 부재로 인한 ReferenceError 방지 — 클라에서만 실제 저장소 사용. */
const noopStorage: StateStorage = {
  getItem: () => null,
  setItem: () => {},
  removeItem: () => {},
};

/**
 * 답이 끝날 때 아직 생성 중인 아티팩트를 받은 데까지로 멈춘다 — 멈춘 id 는 이어받기 때 되돌리려고 남긴다.
 * 생성 중인 아티팩트는 지금 흐르는 채팅 답의 것뿐이다(작업 산출물·저장본은 처음부터 streaming: false).
 */
function settleStreamingArtifacts(s: Pick<AppState, "artifacts" | "interruptedArtifactIds">): Partial<AppState> {
  const cut = s.artifacts.filter((a) => a.streaming).map((a) => a.id);
  if (cut.length === 0) return {};
  return {
    artifacts: s.artifacts.map((a) => (a.streaming ? { ...a, streaming: false } : a)),
    interruptedArtifactIds: [...new Set([...s.interruptedArtifactIds, ...cut])],
  };
}

/** 답이 끝날 때의 아티팩트 — 생성 중인 것을 멈추고, done 으로 끝났으면(saved) 이 턴의 것을 저장됨으로 둔다 */
function endTurnArtifacts(s: Pick<AppState, "artifacts" | "interruptedArtifactIds" | "turnArtifactIds">, saved: boolean): Partial<AppState> {
  const settled = settleStreamingArtifacts(s);
  if (!saved) return settled;
  const turn = new Set(s.turnArtifactIds);
  const base = settled.artifacts ?? s.artifacts;
  return {
    artifacts: base.map((a) => {
      if (!a.unsaved || !turn.has(a.id)) return a;
      const next = { ...a };
      delete next.unsaved;
      return next;
    }),
    interruptedArtifactIds: [],
    turnArtifactIds: [],
  };
}

/**
 * 받다가 답이 done 없이 끝나 서버에 없는 아티팩트인지 — 패널 안내 · 대화 카드 표시에 쓴다.
 * 지금 흐르는 턴의 것은 아직 받는 중이라 아니다(그 답이 끝나면 저장되거나 끊긴다).
 */
export function isArtifactInterrupted(s: Pick<AppState, "isGenerating" | "turnArtifactIds">, a: Artifact | undefined): boolean {
  return !!a?.unsaved && !a.streaming && !(s.isGenerating && s.turnArtifactIds.includes(a.id));
}

/** 이어받은 생성의 아티팩트를 다시 생성 중으로 — 끊길 때 멈춘 것만(그 사이 끝난 것은 재생되는 artifact_end·done 이 다시 내린다) */
function resumeInterruptedArtifacts(s: Pick<AppState, "artifacts" | "interruptedArtifactIds">): Partial<AppState> {
  if (s.interruptedArtifactIds.length === 0) return {};
  const ids = new Set(s.interruptedArtifactIds);
  return { artifacts: s.artifacts.map((a) => (ids.has(a.id) ? { ...a, streaming: true } : a)), interruptedArtifactIds: [] };
}

/** 새 스트리밍 assistant 자리표시 — 먼저 도착해 보류된 served_model 을 함께 싣는다(호출자가 보류값을 비운다). */
function newStreamingAssistant(s: { pendingServedModel: string | null }, fields: Omit<ChatMessage, "role">): ChatMessage {
  return { role: "assistant", streaming: true, ...(s.pendingServedModel ? { servedModel: s.pendingServedModel } : {}), ...fields };
}

export const useAppStore = create<AppState>()(
  persist(
    (set, get) => ({
  chatHistory: [],
  currentSessionId: null,
  knownSessionTitle: null,
  isGenerating: false,
  chatEpoch: 0,
  inputDraft: "",
  activeAgent: null,
  activeSkills: [],
  activeUserAgent: null,
  contextRefs: {},
  modeProgress: null,
  orchestratorProgress: null,
  pendingServedModel: null,
  activeTool: null,
  preparing: null,
  resendRequest: null,
  chatReroute: null,
  followupQueue: [],
  turnToolCalls: [],
  pendingChatApprovals: [],
  turnStartedAt: null,

  artifacts: [],
  activeArtifactId: null,
  artifactPanelOpen: false,
  interruptedArtifactIds: [],
  turnArtifactIds: [],
  sourcesPanel: null,

  sidebarCollapsed: false,
  sidebarKeptWithPanel: false,
  sidebarRailedByPanel: false,
  commandPaletteOpen: false,
  mobileDrawerOpen: false,
  setMobileDrawerOpen: (open) => set({ mobileDrawerOpen: open }),
  // 패널이 열린 동안 사용자가 접고 펴면 그 선택을 기억하고(다음 패널부터 따른다), 되돌리기는 사용자에게 넘긴다
  toggleSidebarCollapsed: () =>
    set((s) => {
      const collapsed = !s.sidebarCollapsed;
      if (!selectSidePanelOpen(s)) return { sidebarCollapsed: collapsed };
      return { sidebarCollapsed: collapsed, sidebarKeptWithPanel: !collapsed, sidebarRailedByPanel: false };
    }),
  setCommandPaletteOpen: (open) => set({ commandPaletteOpen: open }),
  historyFolderRequest: null,
  requestHistoryFolder: (folderId) => set({ historyFolderRequest: folderId }),

  thinkingEnabled: true, // 기본 ON — tool calling 중 추론(thinking) 과정을 화면에 노출
  thinkingLevel: "medium",
  activeChatMode: null,
  agentTaskMode: false,
  agentApprovalMode: "all",
  agentApprovalModeChosen: false,
  agentThinkingLevel: "off",
  agentLocalExecutor: false,
  agentLocalDeviceId: null,
  agentLocalFolderRel: null,
  agentLongRunning: false,
  mcpToolsEnabled: {},

  saveHistory: true,
  memoryLearning: true,

  selectedModel: "default",
  selectedModelOwner: null,
  style: "default",
  styleOwnerId: null,

  auth: { currentUser: null, isGuestMode: true },
  authResolved: false,
  authWaitOver: false,
  authBusy: false,
  accountProtection: null,

  setPrivacyPrefs: (patch) => set(() => ({ ...patch })),
  finalizeLastAssistant: (messageId, cleanedContent) =>
    set((s) => {
      const hist = [...s.chatHistory];
      for (let i = hist.length - 1; i >= 0; i--) {
        if (hist[i].role === "assistant") {
          // cleanedContent: 아티팩트 승격 시 raw 코드펜스가 placeholder 로 치환된 본문 —
          // 클라가 token 단위로 누적한 원문을 이걸로 reset 해 펜스 원문+아티팩트 칩 이중 렌더를 막는다.
          hist[i] = {
            ...hist[i],
            id: messageId,
            ...(typeof cleanedContent === "string" ? { content: cleanedContent } : {}),
          };
          break;
        }
      }
      return { chatHistory: hist };
    }),
  setChatHistory: (fn) => set((s) => ({ chatHistory: fn(s.chatHistory) })),
  appendMessage: (m) => set((s) => ({ chatHistory: [...s.chatHistory, m] })),
  setModelFallback: (info) =>
    set((s) => {
      const hist = [...s.chatHistory];
      // 스트리밍 시작 전에 도착할 수 있으므로, 없으면 자리표시 assistant 를 만들지 않고
      // 다음 토큰이 붙을 메시지에 적용되도록 빈 assistant 를 하나 준비한다.
      const last = hist[hist.length - 1];
      if (last && last.role === "assistant" && last.streaming) {
        hist[hist.length - 1] = { ...last, modelFallback: info };
      } else {
        hist.push(newStreamingAssistant(s, { content: "", modelFallback: info }));
      }
      return { chatHistory: hist, pendingServedModel: null };
    }),
  setServedModel: (model) =>
    set((s) => {
      // 보통 첫 토큰보다 먼저 온다 — 자리표시를 여기서 만들면 "분석 중" 인디케이터(에이전트·스킬)가 곧바로
      // 사라지므로, 스트리밍 assistant 가 없으면 보류했다가 첫 자리표시에 싣는다. 폴백 갱신은 기존 메시지에 바로 반영.
      const hist = [...s.chatHistory];
      const last = hist[hist.length - 1];
      if (!(last && last.role === "assistant" && last.streaming)) return { pendingServedModel: model };
      hist[hist.length - 1] = { ...last, servedModel: model };
      return { chatHistory: hist, pendingServedModel: null };
    }),
  appendToken: (token) =>
    set((s) => {
      const hist = [...s.chatHistory];
      const last = hist[hist.length - 1];
      if (last && last.role === "assistant" && last.streaming) {
        hist[hist.length - 1] = { ...last, content: last.content + token };
      } else {
        hist.push(newStreamingAssistant(s, { content: token }));
      }
      return { chatHistory: hist, pendingServedModel: null, preparing: null };
    }),
  resumeAssistant: (content, reasoning) =>
    set((s) => {
      const hist = [...s.chatHistory];
      const last = hist[hist.length - 1];
      if (last && last.role === "assistant") {
        hist[hist.length - 1] = {
          ...last,
          content,
          ...(reasoning ? { reasoning } : {}),
          streaming: true,
        };
      } else {
        hist.push(newStreamingAssistant(s, { content, ...(reasoning ? { reasoning } : {}) }));
      }
      return { chatHistory: hist, isGenerating: true, pendingServedModel: null, preparing: null, ...resumeInterruptedArtifacts(s) };
    }),
  appendThinking: (token) =>
    set((s) => {
      const hist = [...s.chatHistory];
      const last = hist[hist.length - 1];
      if (last && last.role === "assistant" && last.streaming) {
        hist[hist.length - 1] = { ...last, reasoning: (last.reasoning || "") + token };
      } else {
        // thinking 은 보통 답변 토큰보다 먼저 도착 — assistant placeholder 를 생성해 누적
        hist.push(newStreamingAssistant(s, { content: "", reasoning: token }));
      }
      return { chatHistory: hist, pendingServedModel: null, preparing: null };
    }),
  setMessageSources: (sources) =>
    set((s) => {
      // 사전 주입 검색은 첫 토큰보다 먼저 온다 — 스트리밍 assistant 가 없으면 placeholder 를 만들어 부착(appendThinking 과 같은 규칙)
      const hist = [...s.chatHistory];
      const last = hist[hist.length - 1];
      if (last && last.role === "assistant" && last.streaming) hist[hist.length - 1] = { ...last, sources };
      else hist.push(newStreamingAssistant(s, { content: "", sources }));
      return { chatHistory: hist, pendingServedModel: null };
    }),
  setMessageSearchCount: (searchCount) =>
    set((s) => {
      // 사전 검색 횟수는 첫 토큰보다 먼저 온다 — setMessageSources 와 같은 규칙으로 스트리밍 답에 붙인다
      const hist = [...s.chatHistory];
      const last = hist[hist.length - 1];
      if (last && last.role === "assistant" && last.streaming) hist[hist.length - 1] = { ...last, searchCount };
      else hist.push(newStreamingAssistant(s, { content: "", searchCount }));
      return { chatHistory: hist, pendingServedModel: null };
    }),
  setThinkingSummary: (summary) =>
    set((s) => {
      // 요약은 스트리밍 중(첫 토큰 직후) 또는 done 직후 도착 — 마지막 assistant 에 부착
      const hist = [...s.chatHistory];
      for (let i = hist.length - 1; i >= 0; i--) {
        if (hist[i].role === "assistant") {
          hist[i] = { ...hist[i], reasoningSummary: summary };
          break;
        }
      }
      return { chatHistory: hist };
    }),
  setStreaming: (v, opts) =>
    set((s) => {
      const hist = [...s.chatHistory];
      const last = hist[hist.length - 1];
      if (last && last.role === "assistant") {
        // 흐르던 답이 끝나면 이번 턴 시간을 남긴다 — 끊겼다 이어받은 답은 끝날 때 다시 적는다(시작 시각은 새로 보낼 때만 바뀐다)
        const elapsed = !v && last.streaming && s.turnStartedAt !== null ? { elapsedMs: Math.max(0, Date.now() - s.turnStartedAt) } : {};
        hist[hist.length - 1] = { ...last, streaming: v, ...elapsed };
      }
      // 스트림 종료 — 소비되지 못한 보류 모델(첫 토큰 전 오류 등)이 다음 턴 메시지에 붙지 않게 비운다.
      // 끝나는 모든 경로(정상·중지·대체·오류·이어받을 것 없음·끊김)가 이 동작을 부른다 — 아직 생성 중인 아티팩트도 함께 멈춘다
      // (패널이 "생성 중…" 으로 남아 미리보기·내보내기를 막지 않게). done 으로 끝난 답만 이 턴의 아티팩트를 저장됨으로 둔다.
      // 새 턴은 이전 턴의 멈춘 목록 · 턴 목록을 비운다 — 끊긴 아티팩트의 unsaved 는 아티팩트에 남아 다음 턴에도 간다.
      return {
        chatHistory: hist,
        isGenerating: v,
        preparing: null,
        ...(v
          ? { turnStartedAt: Date.now(), interruptedArtifactIds: [], turnArtifactIds: [] }
          : { pendingServedModel: null, ...endTurnArtifacts(s, opts?.saved === true) }),
      };
    }),
  setCurrentSessionId: (id) => set({ currentSessionId: id }),
  setInputDraft: (t) => set({ inputDraft: t }),
  setActiveAgent: (a) => set({ activeAgent: a }),
  setActiveSkills: (s) => set({ activeSkills: s }),
  setActiveUserAgent: (a) => set({ activeUserAgent: a }),
  setContextRef: (addonId, ref) => set((s) => {
    const next = { ...s.contextRefs };
    if (ref) next[addonId] = ref; else delete next[addonId];
    return { contextRefs: next };
  }),
  clearContextRefs: () => set({ contextRefs: {} }),
  setModeProgress: (p) => set({ modeProgress: p }),
  toggleChatMode: (addonId) =>
    set((s) => (s.activeChatMode === addonId ? { activeChatMode: null } : { activeChatMode: addonId, agentTaskMode: false })),
  setOrchestratorProgress: (p) => set({ orchestratorProgress: p }),
  updateOrchestratorTask: (task) =>
    set((s) => {
      const cur = s.orchestratorProgress;
      if (!cur) return {};
      const idx = cur.tasks.findIndex((t) => t.id === task.id);
      // running 으로 바뀔 때만 시작 시각을 찍는다 — 같은 id 의 running 이 다시 와도 경과 시간이 0 으로 돌아가지 않게
      const startedAt = (prev?: OrchestratorTaskInfo) =>
        task.status === "running" && prev?.status !== "running" ? { startedAt: Date.now() } : {};
      const tasks =
        idx >= 0
          ? cur.tasks.map((t, i) => (i === idx ? { ...t, ...task, ...startedAt(t) } : t))
          : [...cur.tasks, { ...task, ...startedAt() }];
      return { orchestratorProgress: { ...cur, tasks } };
    }),
  setActiveTool: (t) => set({ activeTool: t, preparing: null }),
  setPreparing: (making) => set({ preparing: making }),
  enqueueFollowup: (text) => {
    const r = enqueueFollowup(get().followupQueue, text, uuid());
    if (r.accepted) set({ followupQueue: r.queue });
    return r.accepted;
  },
  removeFollowup: (id) => set((s) => ({ followupQueue: removeFollowup(s.followupQueue, id) })),
  toolCallStarted: (toolName) => set((s) => ({ turnToolCalls: startToolCall(s.turnToolCalls, toolName) })),
  // 받은 시각 — 서킷 차단의 남은 시간("약 N분 뒤 다시")을 지금 기준으로 다시 셈하는 기준(lib/tool-denial-labels)
  toolCallFinished: (toolName, summary) => set((s) => ({ turnToolCalls: finishToolCall(s.turnToolCalls, toolName, summary, Date.now()) })),
  commitTurnToolCalls: () =>
    set((s) => {
      if (s.turnToolCalls.length === 0) return {};
      const hist = [...s.chatHistory];
      const i = hist.length - 1;
      // 이번 답변의 메시지 — 마지막 메시지가 답변일 때만(오류 안내로 끝났으면 그 앞의 답변)
      const target = hist[i]?.role === "assistant" ? i : hist[i - 1]?.role === "assistant" ? i - 1 : -1;
      if (target >= 0) hist[target] = { ...hist[target], toolCalls: settleToolCalls(s.turnToolCalls) };
      return { chatHistory: hist, turnToolCalls: [] };
    }),
  requestResend: (r) => set({ resendRequest: r }),
  clearResendRequest: () => set({ resendRequest: null }),
  setChatReroute: (r) => set({ chatReroute: r }),
  clearChat: () =>
    set((s) => ({
      // 흐르던 답변은 버린다 — 소켓 훅이 chatEpoch 변화를 보고 서버에 중단을 보내고 남은 이벤트를 거른다
      chatEpoch: s.chatEpoch + 1,
      isGenerating: false,
      chatHistory: [],
      currentSessionId: null,
      knownSessionTitle: null,
      inputDraft: "",
      activeAgent: null,
      activeSkills: [],
      contextRefs: {},
      modeProgress: null,
      orchestratorProgress: null,
      pendingServedModel: null,
      activeTool: null,
      preparing: null,
      resendRequest: null,
      chatReroute: null,
      followupQueue: [],
      turnToolCalls: [],
      pendingChatApprovals: [],
      turnStartedAt: null,
      artifacts: [],
      activeArtifactId: null,
      artifactPanelOpen: false,
      interruptedArtifactIds: [],
      turnArtifactIds: [],
      sourcesPanel: null,
    })),

  startArtifact: (meta) =>
    set((s) => {
      const existing = s.artifacts.findIndex((a) => a.id === meta.id);
      // 같은 id 를 다시 받으면 본문을 비우고 처음부터 — 그 답이 done 으로 끝날 때까지는 서버에 없다
      const next: Artifact = { ...meta, content: "", streaming: true, unsaved: true };
      const artifacts =
        existing >= 0
          ? s.artifacts.map((a, i) => (i === existing ? next : a))
          : [...s.artifacts, next];
      // 이 답에 딸린 아티팩트로 적는다 — 흐르는 답이 아직 없으면(토큰보다 먼저 옴) 자리표시를 만든다(appendThinking 과 같은 규칙).
      // 생성 중이 아닐 때는 메시지를 만들지 않는다.
      const hist = [...s.chatHistory];
      const last = hist[hist.length - 1];
      let consumedModel = false;
      if (last && last.role === "assistant" && last.streaming) {
        if (!last.artifactIds?.includes(meta.id)) hist[hist.length - 1] = { ...last, artifactIds: [...(last.artifactIds ?? []), meta.id] };
      } else if (s.isGenerating) {
        hist.push(newStreamingAssistant(s, { content: "", artifactIds: [meta.id] }));
        consumedModel = true;
      }
      return {
        preparing: null,
        artifacts,
        chatHistory: hist,
        turnArtifactIds: s.turnArtifactIds.includes(meta.id) ? s.turnArtifactIds : [...s.turnArtifactIds, meta.id],
        interruptedArtifactIds: s.interruptedArtifactIds.filter((id) => id !== meta.id),
        activeArtifactId: meta.id,
        artifactPanelOpen: true,
        sourcesPanel: null,
        ...(consumedModel ? { pendingServedModel: null } : {}),
      };
    }),
  appendArtifactDelta: (id, delta) =>
    set((s) => ({
      preparing: null,
      artifacts: s.artifacts.map((a) =>
        a.id === id ? { ...a, content: a.content + delta } : a,
      ),
    })),
  endArtifact: (id) =>
    set((s) => ({
      artifacts: s.artifacts.map((a) => (a.id === id ? { ...a, streaming: false } : a)),
    })),
  setActiveArtifact: (id) => set({ activeArtifactId: id }),
  setArtifactPanelOpen: (v) => set(v ? { artifactPanelOpen: true, sourcesPanel: null } : { artifactPanelOpen: false }),
  openSourcesPanel: (sources) => set({ sourcesPanel: { sources }, artifactPanelOpen: false }),
  closeSourcesPanel: () => set({ sourcesPanel: null }),
  setArtifacts: (list) =>
    set((s) => ({
      artifacts: list,
      activeArtifactId: list.length > 0 ? (s.activeArtifactId ?? list[list.length - 1].id) : null,
      interruptedArtifactIds: s.interruptedArtifactIds.filter((id) => list.some((a) => a.id === id)),
      turnArtifactIds: s.turnArtifactIds.filter((id) => list.some((a) => a.id === id)),
    })),
  registerArtifacts: (list) =>
    set((s) => {
      // 패널 자동 오픈 없이 append (dedup by id).
      const ids = new Set(s.artifacts.map((a) => a.id));
      const added = list.filter((a) => !ids.has(a.id));
      return added.length > 0 ? { artifacts: [...s.artifacts, ...added] } : {};
    }),

  toggle: (key) =>
    set((s) => {
      const next = !s[key];
      // primary 모드를 켤 때만 나머지 primary 모드를 자동 off (상호배타).
      // 끄는 경우·비-primary(thinking) 토글은 단순 flip.
      if (next && (PRIMARY_MODE_KEYS as readonly string[]).includes(key)) {
        const cleared: Record<string, boolean> = {};
        for (const k of PRIMARY_MODE_KEYS) {
          if (k !== key) cleared[k] = false;
        }
        cleared[key] = true;
        // 채팅 모드(add-on)와도 상호배타 — 백엔드는 primary 모드 하나만 실행한다
        return { ...cleared, activeChatMode: null } as Partial<AppState>;
      }
      return { [key]: next } as Partial<AppState>;
    }),
  setSelectedModel: (m, owner) => set({ selectedModel: m, selectedModelOwner: owner }),
  setAgentApprovalMode: (m) => set({ agentApprovalMode: m, agentApprovalModeChosen: true }),
  setAgentThinkingLevel: (v) => set({ agentThinkingLevel: v }),
  setAgentLocalExecutor: (v) => set({ agentLocalExecutor: v }),
  setAgentLongRunning: (v) => set({ agentLongRunning: v }),
  // 디바이스 변경 시 폴더 선택은 리셋 — 다른 디바이스의 경로가 남지 않게.
  setAgentLocalDeviceId: (v) => set({ agentLocalDeviceId: v, agentLocalFolderRel: null }),
  setAgentLocalFolderRel: (v) => set({ agentLocalFolderRel: v }),
  cycleStyle: () =>
    set((s) => ({
      style: STYLE_ORDER[(STYLE_ORDER.indexOf(s.style) + 1) % STYLE_ORDER.length],
      styleOwnerId: s.auth.currentUser?.id ?? null,
    })),
  setStyle: (style) => set((s) => ({ style, styleOwnerId: s.auth.currentUser?.id ?? null })),
  cycleThinkingLevel: () =>
    set((s) => ({
      thinkingLevel:
        THINKING_LEVEL_ORDER[
          (THINKING_LEVEL_ORDER.indexOf(s.thinkingLevel) + 1) % THINKING_LEVEL_ORDER.length
        ],
    })),
  setThinkingLevel: (v) => set({ thinkingLevel: v }),
  setAuth: (auth) => set({ auth }),
  setAuthResolved: (v) => set({ authResolved: v }),
  setAuthWaitOver: (v) => set({ authWaitOver: v }),
  setAuthBusy: (v) => set({ authBusy: v }),
    }),
    {
      name: "openmake-prefs",
      storage: createJSONStorage(() =>
        typeof window !== "undefined" ? window.localStorage : noopStorage,
      ),
      // 사용자 환경설정만 영속화 — 채팅/아티팩트 등 휘발성 세션 상태는 제외
      partialize: (s) => ({ selectedModel: s.selectedModel, selectedModelOwner: s.selectedModelOwner, style: s.style, styleOwnerId: s.styleOwnerId, thinkingLevel: s.thinkingLevel, activeUserAgent: s.activeUserAgent, sidebarCollapsed: s.sidebarCollapsed, sidebarKeptWithPanel: s.sidebarKeptWithPanel, sidebarRailedByPanel: s.sidebarRailedByPanel }),
    },
  ),
);

/** 보이는 출처 패널의 출처 — 그 출처를 가진 답이 지금 대화에 없으면(대화 전환·기록 다시 불러오기) null 이라 패널이 닫힌 것과 같다 */
export function selectOpenSources(s: Pick<AppState, "sourcesPanel" | "chatHistory">): SearchSourceRef[] | null {
  const open = s.sourcesPanel?.sources;
  return open && s.chatHistory.some((m) => m.sources === open) ? open : null;
}

/** 오른쪽 칸(아티팩트 · 출처 패널)이 보이는지 — 아티팩트 패널은 보일 아티팩트가 있을 때만 그린다(ArtifactPanel 의 visible) */
export function selectSidePanelOpen(s: Pick<AppState, "artifactPanelOpen" | "artifacts" | "sourcesPanel" | "chatHistory">): boolean {
  return (s.artifactPanelOpen && s.artifacts.length > 0) || !!selectOpenSources(s);
}
