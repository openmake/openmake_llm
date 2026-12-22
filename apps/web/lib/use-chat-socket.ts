"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { WEB_CHAT_MODES } from "@/addons/registry";
import { useQueryClient } from "@tanstack/react-query";
import { useLocale, useTranslations } from "next-intl";
import type { AgentTaskIsolation, WsChatRequest, WsServerEvent, WsAttachedFile, WsStreamEnvelope } from "@openmake/shared-types";
import { isolationFromEvent, isolationFromTask, isIsolationOnlyUpdate, startTerminalFetch, isLatestTerminalFetch } from "./agent-task-isolation";
import { verificationFromTask, type AgentTaskVerificationExtra } from "./agent-task-verification";
import { WS_CONNECT_QUERY, WS_STREAM_ABORT_SUPERSEDED } from "@openmake/config";
import { wsBaseUrlFor } from "./ws-url";
import { nextFollowup } from "./followup-queue";
import { acceptStreamEvent, cursorAfterResume, resumeCursorFields, EMPTY_STREAM_CURSOR, type StreamCursor } from "./ws-seq";
import { createWsLiveness } from "./ws-liveness";
import { wsErrorText } from "./ws-error-text";
import { clearsPendingAbort, messagesOnReopen } from "./ws-pending-abort";
import { discardOnReset, discardOnSend, filterStreamEvent, EMPTY_DISCARD, type StreamDiscardState } from "./stream-discard";
import { useAppStore, type PendingApproval, type AgentTaskState, type AgentTaskAutoDelegation } from "./store";
import { ApiClient, csrfHeaders, refreshOnce } from "./api-client";

import { gaEvent, GA_EVENTS } from "./analytics";
import { getAnonSessionId } from "./anon-session";
import { recoverFinishedAnswer } from "./session-loader";
import { openChatSession } from "./open-chat-session";
import { canResumeInto, isReloadedPage, saveOpenChatMarker, saveStreamResumeMarker, takeOpenChatMarker, takeStreamResumeMarker, tabStorage } from "./stream-resume-marker";
import { CLIENT_TIMING } from "./config";
import { announceAgentTaskChange } from "./agent-task-change";
import { trackAgentTaskStart } from "./agent-task-chat-reroute";
import { AUTH_RESTORED_EVENT } from "./auth-sync";
import { autoTaskGoal } from "./auto-task-goal";
import { autoTaskLimit } from "./auto-task-limit";
import { longRunningCreateField } from "./agent-task-long-running";
import { uuid } from "./local-id";
import { toWireHistory } from "./chat-history-wire";
import { encodeMcpResources, type McpResourcePayload } from "@/components/chat/mcp-resource-card";
import { useErrorText } from "@/lib/error-text";
import { onGenerationStopRequest } from "@/lib/generation-stop";

/** aborted 이벤트의 선택 필드. 기존 서버는 생략할 수 있다. */
type ChatSocketEvent = WsServerEvent & { abortReason?: unknown };

// 배포 감지·토큰 갱신 상태는 소켓 재연결/훅 재마운트 간에도 유지되어야 하므로 모듈 레벨에 둔다.
let moduleKnownBuildId: string | null = null;
let moduleTokenRefreshing = false;
let moduleReloadPending = false;

/** 첨부 파일 UI 상태 — WS 계약(WsAttachedFile)에 브라우저 File 원본을 얹은 로컬 확장.
 *  rawFile 이 있으면 에이전트 작업 생성 시 multipart 로 원본을 스트리밍 업로드한다
 *  (base64-in-JSON 의 메모리/크기 한계 회피). WS 채팅 전송 시에는 제거된다. */
export type AttachedFileUI = WsAttachedFile & { rawFile?: File };

/** WS/REST 직렬화용 — 브라우저 File(rawFile)을 계약 필드에서 제거한다. */
function toWireFile(f: AttachedFileUI): WsAttachedFile {
  const { rawFile, ...rest } = f;
  void rawFile;
  return rest;
}

/** 청크 업로드 임계값 — chat.example.com 는 Cloudflare 무료 플랜이라 요청당 100MB 상한.
 *  바이너리 합계가 이를 넘보면 단일 multipart 대신 청크 경로로 전환한다(여유 마진 포함). */
const CHUNKED_UPLOAD_THRESHOLD_BYTES = 60 * 1024 * 1024;
/** 청크 크기 — Cloudflare 상한(100MB) 대비 충분히 작게. 서버 상한(기본 32MB) 이하여야 한다. */
const CHUNK_SIZE_BYTES = 24 * 1024 * 1024;

/** 파일 하나를 청크로 나눠 업로드(init → PUT×N → complete)하고 uploadId 를 반환.
 *  각 요청이 CHUNK_SIZE 이하라 Cloudflare 100MB 상한에 걸리지 않는다. */
async function uploadFileInChunks(file: File): Promise<string> {
  const totalChunks = Math.max(1, Math.ceil(file.size / CHUNK_SIZE_BYTES));
  const init = await ApiClient.post<{ data: { uploadId: string } }>(
    "/api/agent-task-uploads",
    { name: file.name, type: file.type || undefined, size: file.size, totalChunks },
  );
  const uploadId = init?.data?.uploadId;
  if (!uploadId) throw new Error("업로드 세션 생성 실패");
  for (let i = 0; i < totalChunks; i++) {
    const blob = file.slice(i * CHUNK_SIZE_BYTES, Math.min((i + 1) * CHUNK_SIZE_BYTES, file.size));
    const resp = await fetch(`/api/agent-task-uploads/${uploadId}/chunks/${i}`, {
      method: "PUT",
      credentials: "include",
      headers: { "Content-Type": "application/octet-stream", ...(await csrfHeaders()) },
      body: blob,
    });
    if (!resp.ok) throw new Error(`청크 ${i + 1}/${totalChunks} 업로드 실패 (HTTP ${resp.status})`);
  }
  const done = await fetch(`/api/agent-task-uploads/${uploadId}/complete`, {
    method: "POST",
    credentials: "include",
    headers: { "Content-Type": "application/json", ...(await csrfHeaders()) },
    body: "{}",
  });
  if (!done.ok) throw new Error(`업로드 완료 처리 실패 (HTTP ${done.status})`);
  return uploadId;
}

/**
 * 채팅 WebSocket hook — 백엔드 sockets/ws-chat-handler.ts 프로토콜.
 *
 * 송신: {type:'chat', message, model, history, sessionId, images, webSearch, modes, enabledTools}
 * 수신: {type:'token'|'done'|'error'|'aborted'|'session_created'|'init'|...}
 *
 * URL: dev 는 NEXT_PUBLIC_WS_URL(ws://localhost:52416, same-site 쿠키 전송),
 *      운영은 same-origin(location.host) → Nginx 업그레이드 프록시.
 * uiLanguage 를 주면 쿼리로 싣는다 — 서버가 chat 요청보다 먼저 나가는 연결 단계 오류 안내
 * (연결 한도·토큰 만료 등)를 화면 언어로 낸다(@openmake/config WS_CONNECT_QUERY).
 */
export function resolveWsUrl(uiLanguage?: string): string {
  const base = resolveWsBaseUrl();
  if (!uiLanguage) return base;
  const url = new URL(base);
  url.searchParams.set(WS_CONNECT_QUERY.UI_LANGUAGE, uiLanguage);
  return url.toString();
}

/** 결정 규칙은 lib/ws-url — proxy.ts 의 CSP connect-src 도 같은 규칙으로 출처를 싣는다. */
function resolveWsBaseUrl(): string {
  return wsBaseUrlFor(location);
}

/** store 의 대화 메시지 한 건(store 가 타입을 내보내지 않아 상태에서 꺼낸다) */
type ChatMessage = ReturnType<typeof useAppStore.getState>["chatHistory"][number];

/** 소켓이 열리기를 기다리며 들고 있는 채팅(아직 서버에 보내지 않았다) */
interface PendingSend {
  payload: WsChatRequest;
  /** 보낸 것처럼 띄운 말풍선(과 가로채기 안내) — 보내지 않고 끝나면 걷는다 */
  added: ChatMessage[];
  /** onUnsent 가 없을 때 inputDraft 로 되돌릴 본문 */
  draft: string;
  onUnsent?: () => void;
  timer: ReturnType<typeof setTimeout>;
}

/**
 * 들고 있던 채팅을 보내지 않고 거둔다 — 생성 중 표시를 풀고 보내지 않은 말풍선을 걷는다. 거둘 것이 없으면(null) false.
 * restore 면 입력도 입력창에 되돌린다: onUnsent 를 준 호출부는 본문·첨부를 직접 되돌리고, 없으면 본문만 inputDraft 로.
 */
function withdrawUnsent(pending: PendingSend | null, restore: boolean): boolean {
  if (!pending) return false;
  const { setChatHistory, setInputDraft, setStreaming } = useAppStore.getState();
  setStreaming(false);
  setChatHistory((prev) => prev.filter((m) => !pending.added.includes(m)));
  if (restore) {
    if (pending.onUnsent) pending.onUnsent();
    else if (pending.draft) setInputDraft(pending.draft);
  }
  return true;
}

export function useChatSocket() {
  const t = useTranslations("chatSocket");
  // 스트림 종료 시 사이드바/히스토리의 대화 목록 캐시를 무효화하기 위한 핸들.
  // (없으면 방금 만든 세션이 새로고침 전까지 "최근 대화"에 안 보임 — 게스트는 목록이
  // 비어 있어 "히스토리에 안 남는다"로 체감되던 결함)
  const queryClient = useQueryClient();
  // 콜백들이 stale deps(useCallback([]) 등)로 메모이즈되어 t 가 클로저에 갇히므로
  // ref 로 최신 t 를 참조한다(렌더 중 ref 쓰기 금지 규칙이라 effect 에서 갱신).
  const tRef = useRef(t);
  // 에이전트·스킬 칩 이름 선택용 UI 로케일 — t 와 같은 이유로 ref
  const locale = useLocale();
  const localeRef = useRef(locale);
  // 실패 원인을 화면 글로(서버에 닿지 못한 요청은 화면 언어의 안내) — t 와 같은 이유로 ref
  const errorText = useErrorText();
  const errorTextRef = useRef(errorText);
  useEffect(() => {
    tRef.current = t;
    localeRef.current = locale;
    errorTextRef.current = errorText;
  });

  const wsRef = useRef<WebSocket | null>(null);
  const [connected, setConnected] = useState(false);
  const reconnectRef = useRef(0);
  // 언마운트 후 발화하는 재연결 타이머를 취소하기 위한 핸들 + 언마운트 플래그.
  // (onclose 가 예약한 setTimeout(connect) 가 언마운트 뒤 좀비 소켓을 여는 것을 차단)
  const reconnectTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const unmountedRef = useRef(false);
  // connect 자기참조(재연결 예약)용 — useCallback 선언 내부에서 자신을 직접 참조하지 않도록 ref 경유
  const connectRef = useRef<() => void>(() => {});
  // 에이전트 작업 taskId → 목표(goal) — agent_task_progress 렌더에 사용
  // 구조화 답변(REST) 진행 중 AbortController — abort() 가 취소할 수 있게 보관
  // token_warning 갱신이 스트리밍 중 도착하면 스트림 종료 후 재연결하기 위한 예약 플래그.
  const reconnectAfterRefreshRef = useRef(false);
  // 스트림 이벤트가 알려 준 세션 id 를 적는 중인지 — 사용자의 대화 전환(같은 store 필드를 바꾼다)과 구분한다.
  const adoptingSessionIdRef = useRef(false);
  // 스트리밍 도중 소켓이 끊겼음(탭 백그라운드·절전 등) — 재연결 직후 서버에 resume 을 보내
  // 서버가 계속 생성해 둔 답변을 이어받는다(서버 ws-stream-registry 와 페어).
  // 탭마다 독립된 키를 발급하고 새로고침으로 복구할 때만 이전 키를 이어 쓴다.
  const laneRef = useRef<string | undefined>(undefined);
  const pendingResumeRef = useRef(false);
  // 생성 중에 누른 중단 — 죽은 소켓으로 보냈으면 서버에 닿지 않았다. 재연결 뒤 resume 다음에 다시 보내고,
  // 서버가 결과(aborted·done·error·resume_none)를 알려 주면 푼다(ws-pending-abort).
  const pendingAbortRef = useRef(false);
  // 첫 pong 전 무응답 재연결 예산 — 이 훅의 모든 소켓이 공유한다(ws-liveness earlyRetry, 비교 레인과는 따로).
  const earlyRetryRef = useRef({ remaining: CLIENT_TIMING.WS_LIVENESS_EARLY_RETRY_LIMIT });
  // 현재 소켓의 생존 확인 조작 — 네트워크·탭 복귀 때 바로 확인(probe)하거나 닫힌 소켓을 정리(drop)한다.
  const socketCtlRef = useRef<{ probe: () => void; drop: () => void } | null>(null);
  // 이어받기 커서(F19.11) — 마지막으로 받은 스트림 이벤트의 streamId·seq. resume 에 실어 중복 없이 이어받고,
  // 재생·재연결로 다시 온 seq <= lastSeq 이벤트는 무시한다(서버 ws-stream-registry 와 페어).
  const streamCursorRef = useRef<StreamCursor>(EMPTY_STREAM_CURSOR);
  // 대화를 지운 시점에 흐르던 답변 걸러내기 — 이번 요청의 스트림 id 와 버릴 스트림
  const activeStreamIdRef = useRef<string | null>(null);
  const discardRef = useRef<StreamDiscardState>(EMPTY_DISCARD);
  // 에이전트 작업 진행 이벤트의 마지막 순번 — 재연결 때 agent_task_resume 에 실어 놓친 이벤트만 다시 받는다
  // (서버 agent-task-progress-log 와 페어). 순번이 없는 서버(구버전)면 null 로 남아 종전처럼 동작한다.
  const lastTaskSeqRef = useRef<number | null>(null);
  // 작업별 종료 재조회 세대(200) — 재조회가 겹치면 나중에 시작한 것만 카드에 병합한다(앞 응답이 늦게 와도 덮지 않게).
  const terminalFetchGenRef = useRef(new Map<string, number>());
  // 답변이 정상 종료되면 대기열(답변 중에 보낸 후속 메시지)의 첫 항목을 보낸다 — sendChat 은 아래에서 정의되므로 ref 경유.
  // 전송에 성공했을 때만 대기열에서 뺀다(소켓이 닫혀 실패하면 남는다).
  const sendChatRef = useRef<(message: string, images?: string[], files?: AttachedFileUI[], contextRefs?: Record<string, { id: string; title: string }>) => boolean>(() => false);
  // 소켓이 열리기 전에 보낸 채팅(페이지를 연 직후·재연결 중) — 버리지 않고 들고 있다가 열리면 보낸다.
  // 화면은 보낸 것과 같게(말풍선·생성 중) 두고, WS_SEND_WAIT_MS 안에 열리지 않거나 그 사이 사용자가 중단하거나 다른 대화로
  // 전환하면 말풍선을 걷고 입력창에 되돌린다(withdrawUnsent). 컴포저가 사라지면(언마운트) 말풍선만 걷고, 새 대화는 되돌리지 않는다.
  const pendingSendRef = useRef<PendingSend | null>(null);
  const takePendingSend = () => {
    const pending = pendingSendRef.current;
    if (!pending) return null;
    pendingSendRef.current = null;
    clearTimeout(pending.timer);
    return pending;
  };
  // 열리기를 기다리던 채팅이 보내지 않고 끝났다(시간 초과·중단·대화 지우기·전환) — 그 사이 생성 중이라 미뤄 둔
  // 재핸드셰이크(세션 복원·토큰 갱신, reconnectAfterRefreshRef)를 지금 한다. 미룬 까닭(흐르는 답변을 끊지 않기)이 없어졌는데
  // 그대로 두면 다음 답변이 끝날 때까지 밀려, 그 사이 다시 보낸 메시지가 옛 인증(게스트) 소켓으로 나간다.
  const runDeferredReconnect = () => {
    if (!reconnectAfterRefreshRef.current) return;
    reconnectAfterRefreshRef.current = false;
    reconnectRef.current = 0;
    wsRef.current?.close();
  };
  const sendNextFollowup = () => {
    const s = useAppStore.getState();
    const next = nextFollowup(s.followupQueue, "done");
    if (!next) return;
    // 가로채기 모드(토론/딥리서치)는 컨텍스트 참조를 보내지 않는다 — Composer 의 직접 전송과 같은 규칙
    if (sendChatRef.current(next.text, undefined, undefined, s.activeChatMode ? undefined : s.contextRefs)) s.removeFollowup(next.id);
  };
  // MCP 도구 결과 resource — 스트리밍 중 append 하면 응답이 조각나므로(appendToken 이 카드를
  // 마지막 메시지로 오인) 버퍼에 모았다가 스트림 종료 시 flush 한다.
  const pendingMcpResourcesRef = useRef<McpResourcePayload[]>([]);

  const {
    appendMessage,
    setChatHistory,
    appendToken,
    resumeAssistant,
    setModelFallback,
    setServedModel,
    appendThinking,
    setThinkingSummary,
    setMessageSources,
    setStreaming,
    setCurrentSessionId,
    setActiveAgent,
    setActiveSkills,
    setModeProgress,
    setOrchestratorProgress,
    updateOrchestratorTask,
    setActiveTool,
    finalizeLastAssistant,
    startArtifact,
    appendArtifactDelta,
    endArtifact,
    registerArtifacts,
  } = useAppStore();

  const connect = useCallback(() => {
    if (typeof window === "undefined") return;
    if (unmountedRef.current) return;
    if (wsRef.current && wsRef.current.readyState <= 1) return;

    const ws = new WebSocket(resolveWsUrl(localeRef.current));
    wsRef.current = ws;

    // 끊김 처리 — onclose 와 죽은 소켓 버리기(dropSocket)가 함께 쓴다. 소켓마다 한 번만 돈다.
    let closedHandled = false;
    const handleClosed = () => {
      if (closedHandled) return;
      closedHandled = true;
      liveness.stop();
      setConnected(false);
      // 열리기를 기다리는 채팅이 있으면 서버에 이어받을 생성이 없다 — 생성 중 표시를 둔 채 다음 연결을 기다린다.
      if (!pendingSendRef.current) {
        // 생성 중에 끊겼으면 재연결 후 이어받기 대상으로 표시(서버는 유예 동안 계속 생성한다).
        if (useAppStore.getState().isGenerating) pendingResumeRef.current = true;
        setStreaming(false);
      }
      if (unmountedRef.current) return;
      // 지수 백오프 재연결 (최대 10회) — 타이머 핸들을 저장해 언마운트 시 취소 가능하게.
      if (reconnectRef.current < 10) {
        const delay = Math.min(
          CLIENT_TIMING.WS_RECONNECT_BASE_MS * 2 ** reconnectRef.current,
          CLIENT_TIMING.WS_RECONNECT_MAX_MS,
        );
        reconnectRef.current += 1;
        reconnectTimerRef.current = setTimeout(() => connectRef.current(), delay);
      }
    };
    // 죽은(half-open) 소켓 버리기 — 핸들러를 먼저 떼어 늦게 오는 onclose 가 두 번째 재연결을 걸지 않게 하고,
    // 1~2분 늦게 올 onclose 를 기다리지 않고 끊김 처리(이어받기 표시·재연결)를 지금 한다.
    const dropSocket = () => {
      ws.onopen = null;
      ws.onmessage = null;
      ws.onclose = null;
      ws.onerror = null;
      try {
        ws.close();
      } catch {
        /* already closed */
      }
      handleClosed();
    };
    // 생존 확인(ws-liveness) — 조용하면 앱 ping, 응답이 없으면 버리고 재연결. 서버 sockets/ws-app-ping 과 페어.
    const liveness = createWsLiveness({
      intervalMs: CLIENT_TIMING.WS_LIVENESS_INTERVAL_MS,
      timeoutMs: CLIENT_TIMING.WS_LIVENESS_TIMEOUT_MS,
      sendPing: () => ws.send(JSON.stringify({ type: "ping", t: Date.now() })),
      onDead: dropSocket,
      earlyRetry: earlyRetryRef.current,
    });
    socketCtlRef.current = { probe: () => liveness.probe(), drop: dropSocket };

    const adoptStreamSessionId = (id: string) => {
      adoptingSessionIdRef.current = true;
      try {
        setCurrentSessionId(id);
      } finally {
        adoptingSessionIdRef.current = false;
      }
    };

    ws.onopen = () => {
      // 언마운트 후 뒤늦게 열린 소켓이면 즉시 닫아 좀비를 방지.
      if (unmountedRef.current) {
        ws.close();
        return;
      }
      setConnected(true);
      reconnectRef.current = 0;
      liveness.start();
      let resume: Record<string, unknown> | null = null;
      if (pendingResumeRef.current) {
        pendingResumeRef.current = false;
        resume = { type: "resume", lane: laneRef.current, anonSessionId: getAnonSessionId(), ...resumeCursorFields(streamCursorRef.current) };
      }
      // resume 이 스트림(과 서버 중단 컨트롤러)을 이 소켓에 붙인 뒤에 중단을 다시 보낸다
      const reopen = messagesOnReopen(resume, pendingAbortRef.current);
      pendingAbortRef.current = reopen.pendingAbort;
      for (const m of reopen.messages) ws.send(JSON.stringify(m));
      // 열리기 전에 보낸 채팅을 지금 보낸다
      const queued = takePendingSend();
      if (queued) ws.send(JSON.stringify(queued.payload));
      if (lastTaskSeqRef.current !== null) {
        ws.send(JSON.stringify({ type: "agent_task_resume", afterSeq: lastTaskSeqRef.current }));
      }
    };

    // 버퍼에 모인 MCP resource 를 system(notice) 메시지로 flush — 스트림 종료 후에만 호출.
    const flushPendingMcpResources = () => {
      const pending = pendingMcpResourcesRef.current;
      if (pending.length === 0) return;
      pendingMcpResourcesRef.current = [];
      for (const p of pending) {
        // notice:true → 히스토리 payload 제외(백엔드로 안 샘). content 는 sentinel+JSON,
        // message-list 가 프리픽스를 감지해 McpResourceCard 로 렌더한다.
        appendMessage({ role: "system", notice: true, content: encodeMcpResources(p) });
      }
    };

    // 멀티모달 오케스트레이터 진행(system_event orchestrator_status|plan|task) → store 배너 상태.
    // status: phase 전이(done/skipped 면 배너 제거), plan: 작업 목록 초기화(pending),
    // task: 같은 id 작업의 상태·요약·소요 갱신. 알 수 없는 형태는 무시(fail-open).
    const applyOrchestratorEvent = (type: string, metadata: Record<string, unknown> | undefined) => {
      const md = (metadata ?? {}) as {
        phase?: string;
        detail?: string;
        complexity?: string;
        tasks?: Array<{ id?: string; capability?: string; instruction?: string }>;
        id?: string;
        capability?: string;
        status?: string;
        summary?: string;
        ms?: number;
        model?: string;
        reason?: unknown;
        provider?: unknown;
      };
      const prev = useAppStore.getState().orchestratorProgress;
      if (type === "orchestrator_status") {
        const phase = md.phase;
        if (phase === "planning" || phase === "executing" || phase === "synthesizing") {
          setOrchestratorProgress({
            phase,
            ...(md.detail ? { detail: String(md.detail) } : {}),
            ...(prev?.complexity ? { complexity: prev.complexity } : {}),
            tasks: prev?.tasks ?? [],
          });
        } else {
          // done | skipped | 기타 — 배너 숨김
          setOrchestratorProgress(null);
        }
        return;
      }
      if (type === "orchestrator_plan") {
        const complexity = md.complexity ? String(md.complexity) : undefined;
        if (complexity === "simple") {
          setOrchestratorProgress(null);
          return;
        }
        const tasks = (Array.isArray(md.tasks) ? md.tasks : [])
          .filter((t) => typeof t.id === "string" && typeof t.capability === "string")
          .map((t) => ({
            id: String(t.id),
            capability: String(t.capability),
            ...(t.instruction ? { instruction: String(t.instruction) } : {}),
            status: "pending" as const,
          }));
        setOrchestratorProgress({
          phase: prev?.phase ?? "executing",
          ...(prev?.detail ? { detail: prev.detail } : {}),
          ...(complexity ? { complexity } : {}),
          tasks,
        });
        return;
      }
      if (type === "orchestrator_task") {
        const status = md.status;
        if (typeof md.id !== "string" || typeof md.capability !== "string") return;
        if (status !== "pending" && status !== "running" && status !== "ok" && status !== "failed") return;
        updateOrchestratorTask({
          id: md.id,
          capability: md.capability,
          status,
          ...(md.summary ? { summary: String(md.summary) } : {}),
          ...(typeof md.ms === "number" ? { ms: md.ms } : {}),
          ...(typeof md.model === "string" && md.model ? { model: md.model } : {}),
          ...(typeof md.reason === "string" && md.reason ? { reason: md.reason } : {}),
          ...(typeof md.provider === "string" && md.provider ? { provider: md.provider } : {}),
        });
      }
    };

    // 명시적 즉시 재연결 — 현재 소켓을 닫으면 onclose 가 짧은 지연 후 새 핸드셰이크를 연다.
    const reconnectNow = () => {
      reconnectRef.current = 0;
      try {
        wsRef.current?.close();
      } catch {
        /* already closed */
      }
    };

    // 스트림 종료(done/aborted/error) 후 지연된 배포 reload / 토큰 갱신 재연결을 실행.
    const runDeferredAfterStream = () => {
      // 대화 목록 캐시 무효화 — 이번 턴이 만든/갱신한 세션이 사이드바 "최근 대화"에
      // 즉시 반영되게 한다(게스트 포함). 실패해도 다음 마운트 fetch 가 복구하므로 fire-and-forget.
      void queryClient.invalidateQueries({ queryKey: ["conversations"] });
      if (moduleReloadPending) {
        moduleReloadPending = false;
        location.reload();
        return;
      }
      if (reconnectAfterRefreshRef.current) {
        reconnectAfterRefreshRef.current = false;
        reconnectNow();
      }
    };

    // token_warning 처리 — 웹은 HttpOnly 쿠키라 토큰을 못 읽으므로 REST refresh(쿠키 회전) 후
    // WS 를 재연결(새 핸드셰이크가 새 쿠키로 재인증)한다. 스트리밍 중이면 종료 후로 미룬다.
    const refreshAndReconnect = () => {
      if (moduleTokenRefreshing) return;
      moduleTokenRefreshing = true;
      // 만료 경고는 같은 토큰을 쓰는 모든 탭에 동시에 온다 — 탭 간 잠금이 걸린 refreshOnce 로 보낸다.
      void refreshOnce()
        .then((ok) => {
          // 갱신 실패(세션 만료 등)면 재연결하지 않는다 — 다음 만료 경고/REST 401 인터셉트 흐름에 위임
          if (!ok) return;
          if (useAppStore.getState().isGenerating) reconnectAfterRefreshRef.current = true;
          else reconnectNow();
        })
        .finally(() => {
          moduleTokenRefreshing = false;
        });
    };

    ws.onmessage = (ev) => {
      liveness.noteInbound(); // 무엇이든 받았으면 살아 있다
      let data: ChatSocketEvent;
      try {
        data = JSON.parse(ev.data) as ChatSocketEvent;
      } catch {
        return;
      }
      if (data.type === "pong") {
        liveness.notePong(); // 생존 확인 응답 — 스트림 이벤트가 아니다(봉투·seq 없음)
        return;
      }
      if (clearsPendingAbort(data.type)) pendingAbortRef.current = false;
      // 대화를 지운 뒤에 도착한 그 답변의 이벤트(종료 포함)는 버린다 — 빈 새 대화에 이전 답변이 써지지 않게
      {
        const streamId = (data as WsStreamEnvelope).streamId;
        const filtered = filterStreamEvent(discardRef.current, streamId);
        discardRef.current = filtered.state;
        if (filtered.drop) return;
        if (typeof streamId === "string") activeStreamIdRef.current = streamId;
      }
      if (data.type === "stream_resume") {
        streamCursorRef.current = cursorAfterResume(streamCursorRef.current, data);
      } else {
        const accepted = acceptStreamEvent(streamCursorRef.current, data as WsServerEvent & WsStreamEnvelope);
        if (!accepted.apply) return; // 이미 받은 이벤트(재생 중복)
        streamCursorRef.current = accepted.cursor;
      }
      // 채팅 모드(add-on)의 진행 이벤트 — 중립 이벤트의 modeId 로 웹 add-on 을 찾고, 값의 모양은 그 add-on 이 정한다.
      // 빌드에서 빠진 add-on 의 modeId 면 배너를 그릴 곳이 없으므로 무시한다.
      if (data.type === "chat_mode_progress") {
        const progressMode = WEB_CHAT_MODES.find((m) => m.id === data.modeId);
        if (progressMode) {
          setModeProgress({ modeId: progressMode.id, progress: progressMode.toProgress(data.progress ?? {}) });
        }
        return;
      }
      switch (data.type) {
        case "token":
          if (data.token) appendToken(data.token);
          break;
        case "thinking":
          if (data.token) appendThinking(data.token);
          break;
        case "thinking_summary":
          if (typeof data.summary === "string" && data.summary) setThinkingSummary(data.summary);
          break;
        case "session_created":
          if (data.sessionId) adoptStreamSessionId(data.sessionId);
          break;
        case "stream_resume":
          // 끊긴 사이 서버가 계속 생성한 답변 스냅샷 — 마지막 assistant 본문을 통째로 되돌리고
          // 다시 스트리밍 상태로 둔다(후속 token/done 이 그대로 이어진다).
          if (data.sessionId) adoptStreamSessionId(data.sessionId);
          resumeAssistant(data.content, data.thinking);
          // 링에서 밀려났을 수 있는 served_model 을 스냅샷으로 복원
          if (typeof data.servedModel === "string" && data.servedModel) setServedModel(data.servedModel);
          break;
        // 이 답변을 실제로 생성하는 모델 — 값이 바뀔 때만 온다(폴백 시 재발행)
        case "served_model":
          if (typeof data.model === "string" && data.model) setServedModel(data.model);
          break;
        case "resume_none": {
          // 이어받을 스트림 없음(끊긴 사이 완료·보관 만료 등) — 생성은 끝났으므로 진행 표시를 풀고,
          // 저장된 답변이 있으면 그것으로 채운다. 없으면 안내만 남긴다.
          // 끊길 때 생성 표시는 이미 껐다 — 지금 생성 중이면 그 사이 새로 보낸 요청이라 건드리지 않는다.
          if (useAppStore.getState().isGenerating) break;
          setStreaming(false);
          setModeProgress(null);
          setOrchestratorProgress(null);
          setActiveTool(null);
          flushPendingMcpResources();
          useAppStore.getState().commitTurnToolCalls();
          useAppStore.setState({ pendingChatApprovals: [] });
          const lostSessionId = useAppStore.getState().currentSessionId;
          void recoverFinishedAnswer().then((recovered) => {
            const now = useAppStore.getState();
            if (now.isGenerating) return; // 그 사이 새로 보냈다 — 그 턴이 끝날 때 정리된다
            if (!recovered && now.currentSessionId === lostSessionId) appendMessage({ role: "system", notice: true, content: tRef.current("resumeNone") });
            runDeferredAfterStream();
          });
          break;
        }
        case "done":
          // sessionId 는 session_created 이벤트가 담당(done 페이로드엔 없음).
          // cleanedContent 가 있으면 누적 본문을 placeholder 치환본으로 reset(아티팩트 이중 렌더 방지).
          if (data.messageId) finalizeLastAssistant(data.messageId, data.cleanedContent);
          // done 은 서버가 이 답(과 그 아티팩트)을 저장한 뒤에 온다 — 이 턴의 아티팩트를 저장됨으로 둔다
          setStreaming(false, { saved: true });
          setModeProgress(null);
          setOrchestratorProgress(null);
          setActiveTool(null);
          flushPendingMcpResources();
          useAppStore.getState().commitTurnToolCalls();
          useAppStore.setState({ pendingChatApprovals: [] }); // 답변이 끝났으면 기다리던 승인도 없다
          runDeferredAfterStream();
          sendNextFollowup();
          break;
        case "aborted":
          setStreaming(false);
          setModeProgress(null);
          setOrchestratorProgress(null);
          setActiveTool(null);
          flushPendingMcpResources();
          useAppStore.getState().commitTurnToolCalls();
          useAppStore.setState({ pendingChatApprovals: [] });
          if (data.abortReason === WS_STREAM_ABORT_SUPERSEDED) {
            appendMessage({ role: "system", notice: true, content: tRef.current("streamSuperseded") });
          } else {
            // 사용자가 멈춘 답 — 받은 데까지 남기고 답 자리에 "멈춤" 안내 + 다시 생성(메시지 목록)
            appendMessage({ role: "system", notice: true, noticeKind: "stopped", content: tRef.current("streamStopped") });
          }
          runDeferredAfterStream();
          break;
        case "error": {
          // 스트리밍 assistant 의 streaming 플래그를 먼저 해소한다(setStreaming 은 마지막
          // 메시지가 assistant 일 때만 clear) — 이후 system 안내를 append 하면 마지막이
          // system 이 되어 잔존 플래그를 못 집는다(커서 깜빡임·피드백 버튼 미표시 회귀).
          setStreaming(false);
          flushPendingMcpResources();
          const errMsg = wsErrorText(data, tRef.current("unknownError"), (message, seconds) =>
            tRef.current("withRetryAfter", { message, seconds }),
          );
          appendMessage({
            role: "system",
            notice: true,
            noticeKind: "error", // 답 자리에 안내 + 다시 시도(메시지 목록)
            content: tRef.current("error", { message: errMsg }),
            // 오류 분류 — 모델을 바꾸면 나아질 오류에만 "다른 모델로"(L14, lib/constants/model-switch-errors)
            ...(typeof data.errorType === "string" && data.errorType ? { errorType: data.errorType } : {}),
          });
          setModeProgress(null);
          setOrchestratorProgress(null);
          setActiveTool(null);
          useAppStore.getState().commitTurnToolCalls();
          useAppStore.setState({ pendingChatApprovals: [] });
          runDeferredAfterStream();
          break;
        }
        case "mcp_tool_start":
          // 도구 실행 시작 — "🔍 {도구} 실행 중" 인디케이터(스트리밍 멈춘 듯한 혼선 해소).
          setActiveTool(data.toolName);
          useAppStore.getState().toolCallStarted(data.toolName); // 도구 카드
          break;
        // 채팅 도구 승인(W3 S3) — 대기는 스트리밍 답변 아래 카드로, 결정(승인·거절·만료)이 오면 카드를 뺀다.
        case "chat_approval_pending": {
          const { approvalId, toolName, args, riskClass, expiresAt, serverName, canAllowServer } = data;
          useAppStore.setState((s) => ({
            pendingChatApprovals: [...s.pendingChatApprovals.filter((a) => a.approvalId !== approvalId), { approvalId, toolName, args, riskClass, expiresAt, serverName, canAllowServer }],
          }));
          break;
        }
        case "chat_approval_decided":
          useAppStore.setState((s) => ({ pendingChatApprovals: s.pendingChatApprovals.filter((a) => a.approvalId !== data.approvalId) }));
          break;
        case "search_sources":
          // 웹검색 출처(F19.4) — 본문 [N] 인용 칩. 같은 턴에 여러 번 오면 마지막 목록이 이긴다
          if (Array.isArray(data.sources) && data.sources.length > 0) setMessageSources(data.sources);
          break;
        case "search_count":
          // 이 턴의 웹 검색 횟수(D12) — 지금까지의 합계가 온다. 저장값과 같아 다시 열어도 알약 숫자가 그대로다
          if (typeof data.count === "number" && data.count > 0) useAppStore.getState().setMessageSearchCount(data.count);
          break;
        case "mcp_tool_result":
          // 도구 결과 도착 — 인디케이터 해제(다음 도구 시작 시 다시 표시).
          setActiveTool(null);
          useAppStore.getState().toolCallFinished(data.toolName, data.summary); // 도구 카드(성공·실패, 시간, 인자·결과 앞부분)
          // resource content 가 있으면 폐기하지 않고 버퍼링 → 스트림 종료 시 카드로 렌더.
          if (Array.isArray(data.resources) && data.resources.length > 0) {
            pendingMcpResourcesRef.current.push({
              toolName: data.toolName,
              resources: data.resources,
            });
          }
          break;
        case "build_id":
          // 배포 감지 — 최초 buildId 를 기억하고, 이후 다른 buildId 재수신 시(재연결로 새 핸드셰이크)
          // 서버가 재배포된 것이므로 구버전 탭을 새로고침한다(스트리밍 중이면 종료 후).
          if (data.buildId) {
            if (moduleKnownBuildId === null) {
              moduleKnownBuildId = data.buildId;
            } else if (moduleKnownBuildId !== data.buildId) {
              if (useAppStore.getState().isGenerating) moduleReloadPending = true;
              else location.reload();
            }
          }
          break;
        case "token_warning":
          // 토큰 만료 임박 — REST refresh(쿠키 회전) 후 재연결로 세션 갱신.
          refreshAndReconnect();
          break;
        case "debug_retained":
          // 오류 본문 임시 보관 고지 — 사용자에게 보이는 안내(히스토리 제외).
          appendMessage({
            role: "system",
            notice: true,
            content: tRef.current("debugRetained", { hours: data.ttlHours }), // 화면 언어(종전엔 한국어·영어를 함께 박은 문구)
          });
          break;
        case "system_event":
          // 백엔드 메타 알림 — 모델 폴백 고지 + 멀티모달 오케스트레이터 진행(orchestrator_*).
          if (data.payload?.type?.startsWith("orchestrator_")) {
            applyOrchestratorEvent(data.payload.type, data.payload.metadata);
          } else if (data.payload?.type === "model_fallback") {
            const md = (data.payload.metadata ?? {}) as { from?: string; to?: string; reason?: string; code?: string; toolRouteReason?: unknown };
            setModelFallback({
              ...(md.toolRouteReason === "tool_unsupported" || md.toolRouteReason === "empty_tool_turn" || md.toolRouteReason === "forced_tool_missing"
                ? { toolRouteReason: md.toolRouteReason } : {}),
              from: String(md.from ?? ""),
              to: String(md.to ?? ""),
              ...(md.reason ? { reason: String(md.reason) } : {}),
              ...(md.code ? { code: String(md.code) } : {}),
            });
          }
          break;
        // 서버의 에이전트·시스템 스킬 이름은 한국어라, 한국어 외 UI 에선 영어 이름을 쓴다(없으면 원래 이름)
        case "agent_selected":
          setActiveAgent({
            name: (localeRef.current !== "ko" && data.agent.nameEn) || data.agent.name,
            emoji: data.agent.emoji,
          });
          break;
        case "skills_activated": {
          const namesEn = localeRef.current !== "ko" ? data.skillNamesEn : undefined;
          setActiveSkills(namesEn ? data.skillNames.map((n) => namesEn[n] ?? n) : data.skillNames);
          break;
        }
        case "artifact_start":
          startArtifact(data.artifact);
          break;
        case "artifact_chunk":
          appendArtifactDelta(data.id, data.delta);
          break;
        case "artifact_end":
          endArtifact(data.id);
          break;
        case "agent_task_resync": {
          // 놓친 진행 이벤트가 서버에 남아 있지 않다 — 승인함·배지·작업 상세가 다시 읽고, 채팅 카드는 작업 상태를 다시 가져온다.
          announceAgentTaskChange({ taskId: "", reason: "resync" });
          const open = useAppStore.getState().chatHistory.filter(
            (m) => m.taskId && !["completed", "failed", "cancelled"].includes(m.agentTask?.status ?? ""),
          );
          for (const m of open) {
            void ApiClient.get<{ data: { task: { status: string; progress: number; current_turn: number; waitReason?: string; isolation?: AgentTaskIsolation | null; verification_status?: string | null } } }>(`/api/agent-tasks/${m.taskId}`)
              .then((r) => {
                const task = r?.data?.task;
                if (!task) return;
                setChatHistory((prev) => prev.map((x) => (x.taskId === m.taskId
                  ? { ...x, agentTask: { goal: x.agentTask?.goal ?? "", ...(x.agentTask ?? {}), status: task.status, progress: task.progress, currentTurn: task.current_turn, waitReason: task.waitReason, ...isolationFromTask(task), ...verificationFromTask(task) } as AgentTaskState }
                  : x)));
              })
              .catch(() => { /* 조회 실패 — 다음 이벤트가 맞춘다 */ });
          }
          break;
        }
        case "agent_task_progress": {
          // 재연결 재생으로 다시 온 이벤트(이미 받은 순번)는 건너뛴다.
          if (typeof data.seq === "number") {
            if (lastTaskSeqRef.current !== null && data.seq <= lastTaskSeqRef.current) break;
            lastTaskSeqRef.current = data.seq;
          }
          // 에이전트 작업 진행을 구조화 상태(agentTask)로 갱신 → AgentTaskCard 가 벡터 아이콘으로 렌더.
          const { taskId, status, progress, currentTurn, step } = data;
          // 승인 이관·에스컬레이션·철회·계획 편집 알림 — 승인함·배지·작업 상세가 다시 읽는다.
          if (data.reason) announceAgentTaskChange({ taskId, approvalId: data.approvalId, reason: data.reason });
          const terminal =
            status === "completed" || status === "failed" || status === "cancelled";
          // 격리 상태(200) — 실린 이벤트(시작·종료 정리 뒤)면 카드에 넣는다.
          const isolationExtra = isolationFromEvent(data);
          // 스텝 실시간 스트림(4-5) — 있으면 "현재 단계"로 반영(터미널에선 정리).
          // at: 서버가 알림을 낸 시각(ts, 없으면 받은 시각) — 서킷 차단의 남은 시간을 지금 기준으로 다시 셈하는 기준(재연결 재생으로 늦게 받아도 맞게)
          const stepExtra: Partial<AgentTaskState> = step
            ? { lastStep: { ...step, at: typeof data.ts === "number" ? data.ts : Date.now() } as AgentTaskState["lastStep"] }
            : {};
          const merge = (extra: Partial<AgentTaskState> & AgentTaskVerificationExtra, approvals: PendingApproval[] | undefined) =>
            setChatHistory((prev) =>
              prev.map((m) =>
                m.taskId === taskId
                  ? {
                      ...m,
                      approvals,
                      agentTask: {
                        goal: m.agentTask?.goal ?? "",
                        ...(m.agentTask ?? {}),
                        status, currentTurn, progress,
                        // 대기 사유는 그 이벤트의 것만 — 다시 돌기 시작하면 지운다
                        waitReason: status === "paused" ? (data.waitReason ?? m.agentTask?.waitReason) : undefined,
                        ...isolationExtra,
                        ...extra,
                      } as AgentTaskState,
                    }
                  : m,
              ),
            );

          // 종료 뒤 정리 결과 알림(reason "isolation")이고 카드가 이미 끝났으면 격리 표시만 바꾼다 — 결과 재조회를 다시 돌리지 않는다.
          const cardStatus = useAppStore.getState().chatHistory.find((m) => m.taskId === taskId)?.agentTask?.status;
          if (isIsolationOnlyUpdate(data.reason, cardStatus)) {
            setChatHistory((prev) => prev.map((m) => (m.taskId === taskId && m.agentTask ? { ...m, agentTask: { ...m.agentTask, ...isolationExtra } } : m)));
          } else if (terminal) {
            const fetchGen = startTerminalFetch(terminalFetchGenRef.current, taskId);
            void (async () => {
              let result = "";
              const artifactIds: string[] = [];
              let files: string[] = [];
              let diff: string | undefined;
              let failure: Pick<AgentTaskState, "error" | "failureClass"> = {};
              let isolation: Pick<AgentTaskState, "isolation"> = {};
              let verification: AgentTaskVerificationExtra = {};
              try {
                const r = await ApiClient.get<{
                  data: { task: { result?: string; error?: string; failure_class?: string | null; isolation?: AgentTaskIsolation | null; verification_status?: string | null }; steps?: Array<{ step_type: string; content?: string }> };
                }>(`/api/agent-tasks/${taskId}`);
                result = r?.data?.task?.result ?? "";
                if (status === "failed" && r?.data?.task?.error) failure = { error: r.data.task.error, failureClass: r.data.task.failure_class ?? null };
                if (r?.data?.task) isolation = isolationFromTask(r.data.task);
                if (r?.data?.task) verification = verificationFromTask(r.data.task);
                // 코드 작업 diff 스텝 — 채팅 카드에 DiffView 로 인라인 렌더(마지막 diff 사용).
                diff = (r?.data?.steps ?? []).filter((s) => s.step_type === "diff").pop()?.content || undefined;
                // deliverable 아티팩트 — store 등록 후 카드가 칩으로 렌더.
                const arts = (r?.data?.steps ?? [])
                  .filter((s) => s.step_type === "artifact")
                  .map((s) => { try { return JSON.parse(s.content ?? ""); } catch { return null; } })
                  .filter((a): a is { id: string; kind: string; title?: string; lang?: string | null; content?: string } => !!a?.id);
                if (arts.length > 0) {
                  registerArtifacts(arts.map((a) => ({
                    // taskId: task 산출물은 artifacts 테이블이 아닌 스텝 저장분 — 패널의
                    // pdf/docx export 가 task 전용 엔드포인트로 라우팅하는 판별자.
                    id: a.id, kind: a.kind, title: a.title ?? a.id, lang: a.lang ?? null, content: a.content ?? "", streaming: false, taskId,
                  })));
                  for (const a of arts) artifactIds.push(a.id);
                }
              } catch { /* 결과 조회 실패 — 상태만 */ }
              try {
                const f = await ApiClient.get<{ data: { files: string[] } }>(`/api/agent-tasks/${taskId}/files`);
                files = f?.data?.files ?? [];
              } catch { /* 파일 없음 */ }
              if (!isLatestTerminalFetch(terminalFetchGenRef.current, taskId, fetchGen)) return;
              merge({ result, artifactIds, files, diff, lastStep: undefined, ...failure, ...isolation, ...verification }, undefined);
            })();
          } else if (status === "paused") {
            // 승인 대기 — 해당 task 의 pending approval 조회 → 카드에 인라인 승인 버튼.
            void (async () => {
              let mine: PendingApproval[] = [];
              try {
                const r = await ApiClient.get<{ data: { pending: PendingApproval[] } }>(`/api/agent-tasks/approvals/pending`);
                mine = (r?.data?.pending ?? []).filter((p) => p.taskId === taskId);
              } catch { /* 조회 실패 — 상태만 */ }
              merge(stepExtra, mine);
            })();
          } else {
            merge(stepExtra, undefined);
          }
          break;
        }
        default:
          break; // init / stats / update 등 비채팅 메타는 무시
      }
    };

    ws.onclose = handleClosed;

    ws.onerror = () => ws.close();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    unmountedRef.current = false; // StrictMode 재마운트 대비 리셋
    connectRef.current = connect;
    connect();
    return () => {
      unmountedRef.current = true; // 언마운트 시 재연결 중단
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      // 아직 연결 중인 소켓은 여기서 닫지 않는다 — 닫으면 브라우저가 "closed before the connection is
      // established" 를 찍는다(개발 모드 StrictMode 가 effect 를 정리했다 다시 실행할 때마다 발생).
      // 진짜 언마운트면 onopen 이 unmountedRef 를 보고 닫고, 재실행이면 connect() 가 이 소켓을 그대로 쓴다.
      if (wsRef.current?.readyState !== WebSocket.CONNECTING) wsRef.current?.close();
      // 열리기를 기다리던 채팅은 이 훅과 함께 끝난다 — 생성 중 표시를 풀고, 보내지 않은 말풍선이 전역 store 의 대화에 남지 않게 걷는다.
      // 입력은 되돌리지 않는다 — 되돌릴 입력창(컴포저)이 함께 사라진다.
      withdrawUnsent(takePendingSend(), false);
    };
  }, [connect]);

  // 세션 복원(auth-sync 의 refresh) 뒤 재핸드셰이크 — 쿠키 없이 붙은 게스트 소켓을 새 쿠키로 다시 연다.
  // 스트리밍 중이면 종료 후로 미룬다(token_warning 갱신과 같은 규칙).
  useEffect(() => {
    const onAuthRestored = () => {
      if (useAppStore.getState().isGenerating) {
        reconnectAfterRefreshRef.current = true;
        return;
      }
      reconnectRef.current = 0;
      wsRef.current?.close();
    };
    window.addEventListener(AUTH_RESTORED_EVENT, onAuthRestored);
    return () => window.removeEventListener(AUTH_RESTORED_EVENT, onAuthRestored);
  }, []);

  // 새로고침 뒤 답변 이어받기(lib/stream-resume-marker) — 떠날 때 생성 중이면 표식을 적고, 다시 열리면 인증 확정 뒤 한 번
  // 그 대화를 열어 resume 을 보낸다(세션 복원 재핸드셰이크가 끝난 소켓으로 — 아직 안 열렸으면 열릴 때 pendingResumeRef 로).
  const authResolved = useAppStore((s) => s.authResolved);
  useEffect(() => {
    const onPageHide = (e: PageTransitionEvent) => {
      if (e.persisted) return; // 뒤로 가기 캐시 — 그대로 돌아와 종전 재연결 경로가 잇는다
      const s = useAppStore.getState();
      if (!s.currentSessionId || pendingSendRef.current) return;
      if (!s.isGenerating) {
        saveOpenChatMarker(tabStorage(), s.currentSessionId, Date.now());
        return;
      }
      saveStreamResumeMarker(tabStorage(), { lane: laneRef.current, sessionId: s.currentSessionId, streamId: streamCursorRef.current.streamId, at: Date.now() });
    };
    window.addEventListener("pagehide", onPageHide);
    return () => window.removeEventListener("pagehide", onPageHide);
  }, []);
  useEffect(() => {
    if (!authResolved) return;
    const marker = takeStreamResumeMarker(tabStorage(), Date.now(), CLIENT_TIMING.STREAM_RESUME_MARKER_MAX_AGE_MS);
    // 생성 중이 아니었으면 새로고침일 때만 보던 대화를 다시 연다. 그 사이 다른 대화를 열었거나 메시지를 보냈으면 두고,
    // 열지 못하면(지운 대화 · 다른 계정) 종전대로 새 대화로 남는다.
    const openChatId = takeOpenChatMarker(tabStorage(), Date.now(), CLIENT_TIMING.OPEN_CHAT_MARKER_MAX_AGE_MS);
    if (!marker) {
      const s = useAppStore.getState();
      if (openChatId && isReloadedPage() && !s.currentSessionId && s.chatHistory.length === 0) void openChatSession(openChatId);
      return;
    }
    void openChatSession(marker.sessionId).then((result) => {
      const s = useAppStore.getState();
      if (result !== "opened" || unmountedRef.current || s.isGenerating || !canResumeInto(s.chatHistory)) return;
      laneRef.current = marker.lane;
      streamCursorRef.current = marker.streamId ? { streamId: marker.streamId, lastSeq: 0 } : EMPTY_STREAM_CURSOR;
      const ws = wsRef.current;
      if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "resume", lane: laneRef.current, anonSessionId: getAnonSessionId(), ...resumeCursorFields(streamCursorRef.current) }));
      else pendingResumeRef.current = true;
    });
  }, [authResolved]);

  // 네트워크·탭 복귀 — 소켓이 열려 있으면 살아 있는지 바로 확인(죽었으면 ws-liveness 가 제한시간 안에 버리고 재연결),
  // 이미 닫혔으면 백오프 대기를 버리고 바로 다시 연다.
  useEffect(() => {
    const onOnline = () => {
      const ws = wsRef.current;
      if (ws?.readyState === WebSocket.OPEN) {
        socketCtlRef.current?.probe();
        return;
      }
      if (ws?.readyState === WebSocket.CONNECTING) return;
      socketCtlRef.current?.drop(); // 닫히는 중이면 끊김 처리를 지금 끝낸다(이미 끝났으면 무동작)
      reconnectRef.current = 0;
      if (reconnectTimerRef.current) {
        clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = null;
      }
      connectRef.current();
    };
    const onVisibility = () => {
      if (document.visibilityState === "visible" && wsRef.current?.readyState === WebSocket.OPEN) socketCtlRef.current?.probe();
    };
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  // 반환값: 실제 전송 여부 — 재생성(resend) 경로가 히스토리 되감기 원복 판단에 사용.
  const sendChat = useCallback(
    (
      message: string,
      images?: string[],
      files?: AttachedFileUI[],
      contextRefs?: Record<string, { id: string; title: string }>,
      // failIfDisconnected: 소켓이 열려 있지 않으면 기다리지 않고 바로 실패(false) — 재생성처럼 실패 시 호출부가 원복하는 경로용
      // onUnsent: 소켓이 열리기를 기다리다 보내지 않고 끝났을 때(WS_SEND_WAIT_MS 시간 초과·그 사이 중단·다른 대화로 전환) 부른다 — 호출부가 입력(본문·첨부)을 되돌린다.
      //   주지 않으면 본문만 inputDraft 로 되돌린다(입력창의 글을 덮어쓴다).
      // model: 이번 요청만 이 모델로(오류 안내의 "다른 모델로", L14) — selectedModel · 저장한 기본 모델은 바꾸지 않는다
      opts?: { failIfDisconnected?: boolean; onUnsent?: () => void; model?: string },
    ): boolean => {
      const s = useAppStore.getState();
      const hasFiles = Array.isArray(files) && files.length > 0;
      const hasImages = Array.isArray(images) && images.length > 0;
      // 텍스트가 비어도 첨부(파일·이미지)만으로 전송 가능 — 서버(ws-chat-handler)도 본문·이미지·파일 중 하나만 있으면 받는다.
      // 종전엔 이미지를 세지 않아, 컴포저 전송 버튼은 켜졌는데 이미지만 붙인 메시지가 나가지 않았다.
      if ((!message.trim() && !hasFiles && !hasImages) || s.isGenerating) return false;

      // 소켓이 OPEN 이 아니면 send() 가 payload 를 조용히 폐기(CLOSED)하거나 throw(CONNECTING)한다.
      // 그대로 보내지 않고, 아래에서 만든 요청을 들고 있다가 열리면 보낸다(pendingSendRef) — 종전엔 안내만 붙이고
      // 버려, 페이지를 연 직후(핸드셰이크 중)·재연결 중의 첫 전송이 사라졌다(2026-12-05 운영 관측).
      const ws = wsRef.current;
      const open = !!ws && ws.readyState === WebSocket.OPEN;
      // 생성 중에 끊겨 재연결 뒤 이어받을 답변이 있으면(pendingResumeRef) 기다리지 않는다 — 열릴 때 resume 과 함께 나가면
      // 서버는 새 요청으로 그 답변을 끊고(같은 키의 이전 스트림 폐기), 화면엔 옛 답변 스냅샷이 새 질문 아래에 그려져
      // 새 답변이 그 뒤에 이어 붙는다. 종전처럼 안내하고 false — 컴포저는 입력을 그대로 둔다.
      if (!open && (opts?.failIfDisconnected || pendingResumeRef.current)) {
        appendMessage({ role: "system", notice: true, content: tRef.current("disconnected") });
        connect();
        return false;
      }

      // 첨부만 있고 본문이 비면 파일명을 표시용 본문으로 사용
      const displayContent =
        message.trim() || (hasFiles ? files!.map((f) => f.name).join(", ") : "");
      // hasAttachments: 첨부 원본은 히스토리에 보존되지 않으므로 재생성 대상에서 제외하는 표식
      const userMessage: ChatMessage = { role: "user", content: displayContent, images, ...(hasFiles ? { hasAttachments: true } : {}) };
      appendMessage(userMessage);
      setActiveAgent(null); // 새 질문 — 이전 에이전트/스킬 표시 초기화
      setActiveSkills([]);
      useAppStore.setState({ turnToolCalls: [], pendingChatApprovals: [] }); // 새 질문 — 이전 답변의 미확정 도구 표시·승인 카드를 비운다
      setStreaming(true); // assistant placeholder 는 첫 token 에서 생성, isGenerating=true

      activeStreamIdRef.current = null; // 이번 요청의 스트림 id 는 첫 이벤트에서 안다
      discardRef.current = discardOnSend(discardRef.current);
      laneRef.current ??= "t" + uuid().replaceAll("-", "").slice(0, 15);
      const model = opts?.model || s.selectedModel;
      const payload: WsChatRequest = {
        lane: laneRef.current,
        // 멱등 키(140) — 전송마다 새로 발급. 재생성(regenerate)도 의도된 새 요청이라 새 id.
        clientRequestId: uuid(), // http 접속에서도 발급한다(randomUUID 는 보안 컨텍스트 전용 — lib/local-id)
        type: "chat",
        message,
        model,
        // 표시 전용 안내(notice)는 히스토리에서 제외 — system 메시지가 중간 위치로 새어
        // 외부 provider 400(위치 위반)을 유발하는 것을 방지. 이전 턴 이미지는 요청 전체 상한 안에서 함께 보낸다.
        history: toWireHistory(s.chatHistory, images?.length ?? 0),
        sessionId: s.currentSessionId,
        anonSessionId: getAnonSessionId(),
        images: images ?? [],
        // rawFile(브라우저 File)은 WS 직렬화 불가 — 계약 필드만 전송
        files: (files ?? []).map(toWireFile),
        // 켜진 채팅 모드(add-on) — 서버가 그 모드로 턴을 처리한다
        ...(s.activeChatMode ? { modes: { [s.activeChatMode]: true } } : {}),
        thinkingMode: s.thinkingEnabled,
        // 추론 강도 — 토글이 켜진 경우에만 의미(서버가 thinkingMode=false 면 무시).
        ...(s.thinkingEnabled ? { thinkingLevel: s.thinkingLevel } : {}),
        style: s.style,
        enabledTools: s.mcpToolsEnabled,
        // add-on 컨텍스트 참조 — 접두 주입은 백엔드(그 add-on 의 채팅 통합) 담당
        contextRefs: contextRefs && Object.keys(contextRefs).length > 0 ? contextRefs : undefined,
        // 개인정보 설정 — 백엔드(ws-chat-handler)가 존중: false 면 기록 저장/메모리 학습 생략.
        saveHistory: s.saveHistory,
        memoryLearning: s.memoryLearning,
        // 커스텀 에이전트(페르소나) 적용 — 지정 시 백엔드가 산업 에이전트 자동라우팅을 우회하고 해당 system_prompt 주입.
        userAgentId: s.activeUserAgent?.id,
        // 채팅 도구 승인 카드를 그린다(W3 S3) — 서버가 승인이 필요한 호출을 이 카드로 묻는다(안 보내면 기다리지 않고 거절)
        approvalCards: true,
        // 화면 언어 — 서버 오류 안내의 언어만 정한다(답변 언어는 종전대로 메시지로 감지)
        uiLanguage: localeRef.current,
      };
      pendingAbortRef.current = false; // 새 생성 — 이전 턴의 남은 중단이 이 생성에 다시 보내지지 않게
      const added: ChatMessage[] = [userMessage];
      if (open) {
        ws.send(JSON.stringify(payload));
      } else {
        const timer = setTimeout(() => {
          // 끝내 열리지 않았다 — 보내지 못한 말풍선을 걷고 입력을 입력창에 되돌린 뒤 안내한다.
          if (!withdrawUnsent(takePendingSend(), true)) return;
          appendMessage({ role: "system", notice: true, content: tRef.current("disconnected") });
          runDeferredReconnect();
        }, CLIENT_TIMING.WS_SEND_WAIT_MS);
        pendingSendRef.current = { payload, added, draft: message, onUnsent: opts?.onUnsent, timer };
        connect(); // 닫힌 채 재연결 대기 중이면 지금 다시 연다(연결 중이면 무동작)
      }

      // GA4 핵심 인게이지먼트 — 방문자의 채팅 사용을 모드/모델 차원으로 계측(PII 없음).
      gaEvent(GA_EVENTS.chatMessageSent, {
        chat_mode: WEB_CHAT_MODES.find((m) => m.id === s.activeChatMode)?.analyticsName
          ?? (s.thinkingEnabled ? "thinking" : "default"),
        model_id: model,
        with_attachment: hasFiles || (images?.length ?? 0) > 0 ? "yes" : "no",
      });

      // 가로채기(bypass) 모드가 켜져 있으면 도구·아티팩트가 이번 응답에 적용되지 않으므로,
      // 스트리밍 직전에 표시 전용 안내를 삽입한다(notice: true → history payload 제외).
      if (s.activeChatMode) {
        const notice: ChatMessage = { role: "system", content: tRef.current("interceptNotice"), notice: true };
        added.push(notice);
        appendMessage(notice);
      }
      return true;
    },
    [appendMessage, setStreaming, setActiveAgent, setActiveSkills, connect],
  );

  const abort = useCallback(() => {
    // 아직 서버에 보내지 않은 채팅(소켓이 열리기를 기다리는 중)이면 보내지 않고 끝낸다 — 서버에 멈출 생성이 없다.
    // 시간 초과와 같게 말풍선을 걷고 입력을 입력창에 되돌린다(사용자가 멈춘 것이라 끊김 안내는 붙이지 않는다).
    if (withdrawUnsent(takePendingSend(), true)) {
      runDeferredReconnect();
      return;
    }
    // 생성 중이면 기억해 둔다 — 소켓이 죽어 있었다면 재연결 뒤 resume 다음에 다시 보낸다(ws-pending-abort).
    if (useAppStore.getState().isGenerating) pendingAbortRef.current = true;
    const ws = wsRef.current;
    if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ type: "abort" }));
    socketCtlRef.current?.probe(); // 죽은 소켓이면 제한시간 안에 알아채고 재연결 → 위 중단을 다시 보낸다
  }, []);

  // 입력창 밖의 "중단"(좁은 화면 아티팩트 시트 머리 등) — 같은 abort 를 부른다(lib/generation-stop)
  useEffect(() => onGenerationStopRequest(abort), [abort]);

  // 답변이 흐르는 도중 대화를 지우면(새 대화 등) 서버 생성을 멈추고, 이미 오고 있는 그 답변의 이벤트는 버린다.
  // 다른 기존 대화로 전환할 때도 같다 — 전환은 세션 id 만 바꾸고 chatEpoch 는 그대로라, 이전 대화의 답변이
  // 전환한 대화 화면에 이어서 그려졌다(2026-10-03 재현). 스트림이 자기 대화의 id 를 받아 적는 것(adoptStreamSessionId)은 전환이 아니다.
  useEffect(() => useAppStore.subscribe((state, prev) => {
    const cleared = state.chatEpoch !== prev.chatEpoch;
    const switched = prev.isGenerating && state.currentSessionId !== null
      && state.currentSessionId !== prev.currentSessionId && !adoptingSessionIdRef.current;
    if (!cleared && !switched) return;
    // 열리기를 기다리던 채팅은 보내지 않는다 — 서버에 가지 않았으니 걸러낼 스트림도 없다.
    //  - 다른 대화로 전환: 보내지 않은 말풍선을 이전 대화에서 걷고(새로 연 대화에 섞이지 않게) 본문·첨부를 입력창에 되돌린다(중단과 같다).
    //    전환은 입력창을 비우지 않는다(컴포저는 새 대화에서만 비운다) — 그대로 두면 쓴 메시지가 말없이 사라진다.
    //  - 새 대화(지우기): 되돌리지 않는다 — 새 대화는 빈 입력창에서 시작한다(컴포저가 이전 입력·첨부를 비우는 규칙).
    const unsent = takePendingSend();
    if (unsent) {
      withdrawUnsent(unsent, switched);
      runDeferredReconnect();
    } else discardRef.current = discardOnReset(discardRef.current, prev.isGenerating, activeStreamIdRef.current);
    if (prev.isGenerating && wsRef.current?.readyState === WebSocket.OPEN) wsRef.current.send(JSON.stringify({ type: "abort" }));
    if (switched) useAppStore.getState().setStreaming(false); // 지우기는 clearChat 이 이미 끈다
    if (switched) useAppStore.setState({ pendingChatApprovals: [] }); // 이전 대화의 승인 카드를 남기지 않는다(지우기는 clearChat 이 비운다)
  }), []);

  // 에이전트 토글 ON: 메시지를 목표(goal)로 자율 에이전트 작업을 생성·실행한다.
  // (채팅 WS 가 아니라 REST POST /api/agent-tasks + /execute — 진행상황은 '에이전트 작업' 페이지)
  // 첨부 files 는 백엔드가 텍스트 추출 후 작업 샌드박스 workspace 에 주입,
  // images(dataURL)는 goal 메시지의 vision 채널로 전달된다.
  const startAgentTask = useCallback(
    async (
      message: string,
      files?: AttachedFileUI[],
      images?: string[],
      approvalPolicy?: "all" | "high-risk" | "none",
      /** Cowork D2: true 면 데스크톱 브리지가 연결한 로컬 폴더에서 실행 (승인 정책은 그대로 적용) */
      localExecutor?: boolean,
      /** 다중 디바이스(101): 로컬 실행 대상 디바이스 id — 미지정은 최근 접속 디바이스 */
      localDeviceId?: string | null,
      /** 폴더 선택(102): 연결 루트 기준 상대경로 — deviceId 와 함께일 때만 유효. null/미지정=루트 */
      localFolderRel?: string | null,
      /** 추론 수준(184) — off/미지정은 보내지 않는다(종전 동작·구버전 서버 호환). */
      thinkingLevel?: "off" | "low" | "medium" | "high",
      /** 토글이 아니라 문구를 보고 자동 위임했으면 그 까닭 — 카드에 위임 안내·"채팅으로 다시 보내기" 를 그린다(delegateAgentTask). */
      autoDelegated?: AgentTaskAutoDelegation,
      /** 장기 실행(작성창 "장시간 실행" 토글) — true 면 longRunning: {}(서버 기본 예산)을 싣는다. 미지정은 종전과 같다. */
      longRunning?: boolean,
    ) => {
      const goal = message.trim();
      const s = useAppStore.getState();
      if (!goal || s.isGenerating) return;
      appendMessage({ role: "user", content: goal });
      try {
        // 바이너리 원본(rawFile)이 있으면 multipart 로 스트리밍 업로드 — base64-in-JSON 의
        // 크기/메모리 한계를 피하는 근본 경로. 텍스트 첨부·이미지는 payload JSON 에 동승.
        // 단, 합계가 Cloudflare 요청당 상한(100MB)을 넘보면 청크 업로드로 전환 —
        // 파일별로 조각 업로드 후 uploadId 참조만 담은 JSON 으로 작업을 생성한다.
        // 장기 실행 필드는 goal 과 함께 세 경로(청크·multipart·일반 JSON) 모두에 실린다.
        const taskInput = { ...(autoDelegated ? { goal: autoTaskGoal(goal), ...autoTaskLimit(goal) } : { goal }), ...longRunningCreateField(longRunning) };
        const binaryParts = (files ?? []).filter((f) => f.rawFile);
        const totalBinaryBytes = binaryParts.reduce((sum, f) => sum + (f.rawFile?.size ?? 0), 0);
        let created: { data?: { task?: { id?: string; status?: string }; deduplicated?: boolean } } | null;
        // 중복 생성 방지 — 이 제출의 키. 재전송(401 갱신 후 재시도 등)되어도 서버는 작업을 한 번만 만든다.
        const idempotencyHeaders: Record<string, string> =
          { "Idempotency-Key": uuid() };
        if (totalBinaryBytes > CHUNKED_UPLOAD_THRESHOLD_BYTES) {
          const uploadRefs = [];
          for (const f of binaryParts) {
            const uploadId = await uploadFileInChunks(f.rawFile!);
            uploadRefs.push({ name: f.name, type: f.type, size: f.rawFile!.size, uploadId });
          }
          const payloadFiles = (files ?? []).filter((f) => !f.rawFile).map(toWireFile);
          created = await ApiClient.post<{ data: { task: { id: string } } }>(
            "/api/agent-tasks",
            {
              ...taskInput,
              files: [...payloadFiles, ...uploadRefs],
              ...(images && images.length > 0 ? { images } : {}),
              ...(localExecutor ? { executor: "local", ...(localDeviceId ? { deviceId: localDeviceId } : {}), ...(localDeviceId && localFolderRel ? { folderRel: localFolderRel } : {}) } : {}),
            },
            { headers: idempotencyHeaders },
          );
        } else if (binaryParts.length > 0) {
          const payloadFiles = (files ?? [])
            .filter((f) => !f.rawFile)
            .map(toWireFile);
          const fd = new FormData();
          fd.append("payload", JSON.stringify({
            ...taskInput,
            ...(payloadFiles.length > 0 ? { files: payloadFiles } : {}),
            ...(images && images.length > 0 ? { images } : {}),
            ...(localExecutor ? { executor: "local", ...(localDeviceId ? { deviceId: localDeviceId } : {}), ...(localDeviceId && localFolderRel ? { folderRel: localFolderRel } : {}) } : {}),
          }));
          for (const f of binaryParts) fd.append("files", f.rawFile!, f.name);
          const resp = await fetch("/api/agent-tasks", {
            method: "POST",
            credentials: "include",
            headers: { ...(await csrfHeaders()), ...idempotencyHeaders },
            body: fd,
          });
          const body = await resp.json().catch(() => null);
          if (!resp.ok) {
            const detail = (body as { error?: { message?: string } } | null)?.error?.message;
            throw new Error(detail || `HTTP ${resp.status}`);
          }
          created = body as { data?: { task?: { id?: string; status?: string }; deduplicated?: boolean } };
        } else {
          created = await ApiClient.post<{ data: { task: { id: string } } }>(
            "/api/agent-tasks",
            {
              ...taskInput,
              ...(files && files.length > 0
                ? { files: files.map(toWireFile) }
                : {}),
              ...(images && images.length > 0 ? { images } : {}),
              ...(localExecutor ? { executor: "local", ...(localDeviceId ? { deviceId: localDeviceId } : {}), ...(localDeviceId && localFolderRel ? { folderRel: localFolderRel } : {}) } : {}),
            },
            { headers: idempotencyHeaders },
          );
        }
        const taskId = created?.data?.task?.id;
        if (!taskId) throw new Error(tRef.current("taskIdMissing"));
        gaEvent(GA_EVENTS.agentTaskCreated, {
          executor: localExecutor ? "local" : "sandbox",
          with_attachment: (files?.length ?? 0) > 0 || (images?.length ?? 0) > 0 ? "yes" : "no",
        });
        // 진행상황 카드 — agent_task_progress 이벤트로 taskId 로 식별해 라이브 업데이트.
        // 자동 위임이면 까닭을 싣고, 파일 위임은 "채팅으로 다시 보내기" 가 다시 보낼 첨부도 둔다(lib/agent-task-chat-reroute).
        appendMessage({
          role: "assistant",
          taskId,
          content: "",
          agentTask: { goal, status: "pending", currentTurn: 0, progress: 0, ...(autoDelegated ? { autoDelegated } : {}) },
          ...(autoDelegated === "file" ? { rerouteAttachments: { files, images } } : {}),
        });
        // 서버가 중복 요청으로 판정해 기존 작업을 돌려줬고 이미 시작된 상태면 다시 실행하지 않는다.
        const alreadyStarted = created?.data?.deduplicated === true && created.data.task?.status !== "pending";
        if (alreadyStarted) return;
        // 승인 3모드 — 고른 값을 늘 싣는다("수동" all 포함). 빼면 서버가 설치본 기본값(TASK_SANDBOX_APPROVAL_POLICY)이나
        // 조직 하한으로 돌려 화면의 "수동"과 실제 정책이 어긋날 수 있다(iOS #2704 와 같은 원칙). 서버는 받은 값과 조직 하한 중
        // 더 엄격한 쪽을 쓰고, all 이 가장 엄격하다.
        // 추론 수준은 off(기본)면 미전송, 그 외만 전달.
        const execution = ApiClient.post(
          `/api/agent-tasks/${taskId}/execute`,
          {
            ...(approvalPolicy ? { approvalPolicy } : {}),
            ...(thinkingLevel && thinkingLevel !== "off" ? { thinkingLevel } : {}),
          },
        ).catch((e: unknown) => {
          // 실행 요청이 거절됐다(기기 연결이 막 끊김 등) — 카드를 "대기"로 남기지 않고 실패로 바꾸고, 만들어 둔 작업은 취소한다.
          // 그대로 두면 카드가 끝없이 대기로 보이고 서버에는 시작되지 않을 작업이 남는다.
          const error = errorTextRef.current(e, String(e));
          useAppStore.getState().setChatHistory((prev) => prev.map((m) => (m.taskId === taskId && m.agentTask
            ? { ...m, agentTask: { ...m.agentTask, status: "failed", error } }
            : m)));
          void ApiClient.post(`/api/agent-tasks/${taskId}/cancel`, {}).catch(() => { /* 취소 실패 — 작업 목록에서 정리할 수 있다 */ });
          throw e;
        });
        // "채팅으로 다시 보내기" 는 시작 요청이 끝난 뒤에 취소한다 — 먼저 취소하면 늦게 닿은 execute 가 그 작업을 다시 돌린다
        trackAgentTaskStart(taskId, execution);
        await execution;
      } catch (e) {
        appendMessage({
          role: "assistant",
          content: tRef.current("agentTaskStartFailed", {
            message: errorTextRef.current(e, String(e)),
          }),
        });
      }
    },
    [appendMessage],
  );

  // 문구를 보고 자동 위임(컴포저 submit — 조사형 보고서·첨부 파일 가공) — 토글과 같은 작업에 위임 까닭만 더한다.
  const delegateAgentTask = useCallback(
    (
      reason: AgentTaskAutoDelegation,
      message: string,
      approvalPolicy: "all" | "high-risk" | "none",
      files?: AttachedFileUI[],
      images?: string[],
    ) => startAgentTask(message, files, images, approvalPolicy, undefined, undefined, undefined, undefined, reason),
    [startAgentTask],
  );

  useEffect(() => { sendChatRef.current = sendChat; }, [sendChat]);

  return { connected, sendChat, abort, startAgentTask, delegateAgentTask };
}
