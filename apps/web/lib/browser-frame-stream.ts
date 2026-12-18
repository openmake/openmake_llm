"use client";

/**
 * 공유 브라우저 실시간 화면(SSE) — 넘겨받은 조작 화면과 실시간 작업 화면이 주기 조회 대신 쓴다.
 * 백엔드: routes/agent-task-browser-stream.routes.ts (이벤트 state · frame · end).
 *
 * 흐름을 쓸 수 없으면(EventSource 없음·연결 실패·옛 데몬·한도) phase 가 "idle" 이고, 화면은 그때만 종전 주기 조회를 한다 —
 * 둘을 함께 돌리지 않는다. 끝나는 이유마다 다음 행동이 다르다(nextStreamStep):
 *   expired → 토큰을 갱신하고 바로 다시 연다 · unavailable·busy·error·stalled → 주기 조회로 지내다 BROWSER_STREAM_RETRY_MS 뒤 다시 ·
 *   control·revoked → 대상(작업·화면·세대)이 바뀌거나 다시 켜질 때까지 열지 않는다 · unsupported → 이 화면에서는 다시 열지 않는다.
 * stalled 는 이 화면이 정한다 — 열린 뒤 BROWSER_STREAM_FIRST_FRAME_TIMEOUT_MS 안에 화면이 한 장도 오지 않았다(제어 상태만 오고
 * 화면이 오지 않는 서버 결함에도 화면이 얼지 않게).
 * state 는 제어 상태가 바뀔 때와 데몬의 주기 신호마다 같은 값으로 다시 온다 — 화면이 그대로면 frame 은 오지 않으므로, 실시간 작업
 * 화면은 마지막으로 받은 frame·state 의 시각으로 흐름이 살아 있는지 본다("N초 전 화면" 표시, lib/live-view liveFrameAgeSeconds).
 * EventSource 는 쿠키로 인증한다(ApiClient 로 처리할 수 없는 흐름이라 직접 연다).
 */
import { useEffect, useRef, useState } from "react";
import { refreshOnce } from "@/lib/api-client";
import { BROWSER_STREAM_CONNECT_TIMEOUT_MS, BROWSER_STREAM_FIRST_FRAME_TIMEOUT_MS, BROWSER_STREAM_RETRY_MS } from "@/lib/constants/ui-limits";

export type BrowserStreamView = "takeover" | "live";
export interface BrowserStreamFrame { image: string; url: string; title: string; epoch: number; at: number }
export interface BrowserStreamState { control: string; epoch: number }
/** 서버가 보내는 끝 이유 */
type ServerStreamEnd = "control" | "expired" | "revoked" | "unsupported" | "unavailable" | "busy";
/** error — 연결 실패·모르는 이유, stalled — 열렸는데 화면이 오지 않음(이 화면이 정한다) */
export type BrowserStreamEnd = ServerStreamEnd | "error" | "stalled";
export type BrowserStreamPhase = "idle" | "connecting" | "open";
export type BrowserStreamStep = { kind: "reopen" } | { kind: "retry"; afterMs: number } | { kind: "stop" } | { kind: "disable" };

const END_REASONS: readonly ServerStreamEnd[] = ["control", "expired", "revoked", "unsupported", "unavailable", "busy"];

/** PURE: 흐름 주소 — 넘겨받은 화면은 아는 세대를 싣는다(다르면 서버가 바로 끝낸다) */
export function browserStreamUrl(taskId: string, view: BrowserStreamView, epoch?: number): string {
  const q = new URLSearchParams({ view });
  if (view === "takeover" && typeof epoch === "number") q.set("epoch", String(epoch));
  return `/api/agent-tasks/${encodeURIComponent(taskId)}/browser-session/stream?${q.toString()}`;
}

/** PURE: 끝난 이유에 따른 다음 행동 */
export function nextStreamStep(reason: BrowserStreamEnd): BrowserStreamStep {
  switch (reason) {
    case "expired": return { kind: "reopen" };
    case "control":
    case "revoked": return { kind: "stop" };
    case "unsupported": return { kind: "disable" };
    default: return { kind: "retry", afterMs: BROWSER_STREAM_RETRY_MS };
  }
}

function parse(data: unknown): Record<string, unknown> | null {
  if (typeof data !== "string") return null;
  try {
    const v = JSON.parse(data) as unknown;
    return v && typeof v === "object" ? (v as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** PURE: frame 이벤트 — 형식이 틀리면 null */
export function parseStreamFrame(data: unknown): BrowserStreamFrame | null {
  const v = parse(data);
  if (!v || typeof v.image !== "string" || !v.image || typeof v.epoch !== "number" || typeof v.at !== "number") return null;
  return { image: v.image, url: typeof v.url === "string" ? v.url : "", title: typeof v.title === "string" ? v.title : "", epoch: v.epoch, at: v.at };
}

/** PURE: state 이벤트 — 형식이 틀리면 null */
export function parseStreamState(data: unknown): BrowserStreamState | null {
  const v = parse(data);
  if (!v || typeof v.control !== "string" || typeof v.epoch !== "number") return null;
  return { control: v.control, epoch: v.epoch };
}

/** PURE: end 이벤트 — 모르는 이유는 error 로 본다 */
export function parseStreamEnd(data: unknown): BrowserStreamEnd {
  const reason = parse(data)?.reason;
  return END_REASONS.includes(reason as ServerStreamEnd) ? (reason as ServerStreamEnd) : "error";
}

/**
 * 실시간 화면 흐름을 연다. 반환값이 "open" 인 동안만 흐름이 화면을 맡고, "idle" 이면 화면이 주기 조회를 한다
 * ("connecting" 동안은 둘 다 쉬지 않게 화면이 정한다 — 넘겨받은 화면은 기다리고, 실시간 작업 화면은 조회를 이어 간다).
 */
export function useBrowserFrameStream({ taskId, view, epoch, enabled, onFrame, onState, onEnd }: {
  taskId: string;
  view: BrowserStreamView;
  epoch?: number;
  enabled: boolean;
  onFrame: (frame: BrowserStreamFrame) => void;
  onState?: (state: BrowserStreamState) => void;
  onEnd?: (reason: BrowserStreamEnd) => void;
}): BrowserStreamPhase {
  const [phase, setPhase] = useState<BrowserStreamPhase>("idle");
  const [attempt, setAttempt] = useState(0);
  const disabled = useRef(false);
  const stoppedKey = useRef<string | null>(null);
  const handlers = useRef({ onFrame, onState, onEnd });
  useEffect(() => { handlers.current = { onFrame, onState, onEnd }; }, [onFrame, onState, onEnd]);
  const key = `${taskId}|${view}|${epoch ?? ""}`;
  // 꺼졌다 다시 켜지면(제어권이 돌아옴 등) 멈춤을 푼다
  useEffect(() => { if (!enabled) stoppedKey.current = null; }, [enabled]);

  useEffect(() => {
    if (!enabled || disabled.current || stoppedKey.current === key || typeof EventSource === "undefined") {
      setPhase("idle");
      return;
    }
    let done = false;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let firstFrameTimer: ReturnType<typeof setTimeout> | null = null;
    let gotFrame = false;
    const es = new EventSource(browserStreamUrl(taskId, view, epoch), { withCredentials: true });
    setPhase("connecting");
    const connectTimer = setTimeout(() => finish("error"), BROWSER_STREAM_CONNECT_TIMEOUT_MS);
    function finish(reason: BrowserStreamEnd): void {
      if (done) return;
      done = true;
      clearTimeout(connectTimer);
      if (firstFrameTimer) clearTimeout(firstFrameTimer);
      es.close();
      setPhase("idle");
      handlers.current.onEnd?.(reason);
      const step = nextStreamStep(reason);
      if (step.kind === "reopen") void refreshOnce().catch(() => false).then(() => setAttempt((n) => n + 1));
      else if (step.kind === "retry") retryTimer = setTimeout(() => setAttempt((n) => n + 1), step.afterMs);
      else if (step.kind === "stop") stoppedKey.current = key;
      else disabled.current = true;
    }
    es.onopen = () => {
      if (done) return;
      clearTimeout(connectTimer);
      setPhase("open");
      // 열렸는데 화면이 한 장도 오지 않으면 흐름을 믿지 않는다 — 닫고 조회로 돌아간다(첫 화면 뒤의 공백은 정상이라 보지 않는다)
      if (!gotFrame && !firstFrameTimer) firstFrameTimer = setTimeout(() => finish("stalled"), BROWSER_STREAM_FIRST_FRAME_TIMEOUT_MS);
    };
    es.onerror = () => finish("error");
    es.addEventListener("frame", (e) => {
      const frame = parseStreamFrame((e as MessageEvent).data);
      if (done || !frame) return;
      gotFrame = true;
      if (firstFrameTimer) { clearTimeout(firstFrameTimer); firstFrameTimer = null; }
      handlers.current.onFrame(frame);
    });
    es.addEventListener("state", (e) => {
      const state = parseStreamState((e as MessageEvent).data);
      if (!done && state) handlers.current.onState?.(state);
    });
    es.addEventListener("end", (e) => finish(parseStreamEnd((e as MessageEvent).data)));
    return () => {
      done = true;
      clearTimeout(connectTimer);
      if (firstFrameTimer) clearTimeout(firstFrameTimer);
      if (retryTimer) clearTimeout(retryTimer);
      es.close();
    };
  }, [enabled, key, attempt, taskId, view, epoch]);

  return phase;
}
