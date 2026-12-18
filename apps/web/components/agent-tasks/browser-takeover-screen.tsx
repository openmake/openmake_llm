"use client";

/**
 * 넘겨받은 브라우저의 조작 화면 — 주기적 스크린샷 위의 클릭·키·스크롤·주소 이동을 세션 명령으로 보낸다.
 * 제어가 사용자(`control:'user'`)일 때만 그린다. 모든 입력에 지금 세대(`epoch`)를 싣고,
 * 서버가 409(세대가 다르거나 제어 중이 아님)로 답하거나 스크린샷의 제어·세대가 어긋나면 `onLost` 로 알려
 * 창이 상태를 다시 묻게 한다. 백엔드: routes/agent-task-browser-session.routes.ts
 *
 * 입력은 한 줄로 세워 앞 요청이 끝난 뒤 다음을 보낸다(lib/browser-input-queue) — 키마다 동시에 보내면 서버에 닿는
 * 순서가 바뀔 수 있다. 실패·409 면 줄에 남은 입력을 버리고, 세대가 바뀌거나 화면이 닫혀도 버린다.
 * 창은 돌려주기 전에 `handle.flush()` 로 남은 입력이 끝나기를 기다린다.
 *
 * 화면은 실시간 흐름(lib/browser-frame-stream, SSE)으로 받는다 — 흐름이 열려 있거나 여는 중이면 스크린샷 조회를 쉬고,
 * 흐름을 못 쓰면(옛 데몬·한도·끊김) 종전 주기 조회로 돌아간다. 흐름의 state 가 제어·세대 어긋남을 알리면 `onLost`.
 */
import { useCallback, useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import { useTranslations } from "next-intl";
import { ArrowLeft, Loader2 } from "lucide-react";
import { ApiClient, ApiError } from "@/lib/api-client";
import { useBrowserFrameStream, type BrowserStreamFrame, type BrowserStreamPhase, type BrowserStreamState } from "@/lib/browser-frame-stream";
import { SerialInputQueue, type InputFlushResult, type InputSendResult } from "@/lib/browser-input-queue";
import {
  browserSessionPath, classifyInputError, keyToInput, mergeTakeoverInputs, sessionControl, toViewportPoint,
  type TakeoverSessionInput,
} from "@/lib/browser-takeover";
import {
  BROWSER_TAKEOVER_INPUT_SETTLE_MS, BROWSER_TAKEOVER_POLL_MS, BROWSER_TAKEOVER_SCROLL_FLUSH_MS,
  BROWSER_TAKEOVER_SCROLL_STEP_MAX_PX, BROWSER_TAKEOVER_TYPE_MAX_CHARS,
} from "@/lib/constants/ui-limits";
import { useErrorText } from "@/lib/error-text";

interface Frame { image: string | null; url: string; title: string }
type ScreenshotData = Frame & { control?: unknown; epoch?: number };
const MERGE_LIMITS = { typeMaxChars: BROWSER_TAKEOVER_TYPE_MAX_CHARS, scrollMaxPx: BROWSER_TAKEOVER_SCROLL_STEP_MAX_PX };
/** 화면을 보고 하는 입력인가 — 주소 이동·뒤로는 화면이 없어도 보낸다(멈춘 페이지에서 벗어날 수 있게) */
const needsScreen = (input: TakeoverSessionInput) => input.op !== "goto" && input.op !== "back";

export interface TakeoverScreenHandle {
  /** 줄에 남은 입력(모아 둔 스크롤 포함)이 모두 끝날 때까지 기다린다 — 돌려주기 전에 부른다 */
  flush: () => Promise<InputFlushResult>;
}

export const takeoverFieldClass = "min-w-0 flex-1 rounded-md border border-border bg-surface-1 px-2 py-1.5 text-xs text-fg outline-none";
export const takeoverButtonClass = "shrink-0 rounded-md border border-border bg-surface-1 px-2.5 py-1.5 text-xs font-medium text-fg-2 transition hover:bg-surface-3 hover:text-fg disabled:opacity-50";

export function TakeoverScreen({ taskId, epoch, paused, onLost, handle }: {
  taskId: string;
  epoch: number;
  /** 돌려주기 요청 중 — 끝나 가는 세션을 조회해 잘못된 안내를 띄우지 않게 폴링을 멈추고 새 입력을 받지 않는다 */
  paused: boolean;
  /** 제어를 잃었을 수 있다(409·제어/세대 어긋남) — 창이 상태를 다시 묻는다 */
  onLost: () => void;
  handle?: Ref<TakeoverScreenHandle>;
}) {
  const t = useTranslations("agentTasks.takeover");
  const errorText = useErrorText();
  const [frame, setFrame] = useState<Frame | null>(null);
  const [address, setAddress] = useState("");
  const [text, setText] = useState("");
  const [error, setError] = useState<string | null>(null);
  const imgRef = useRef<HTMLImageElement>(null);
  const screenRef = useRef<HTMLDivElement>(null);
  const addressDirty = useRef(false);
  // 스크린샷 요청이 겹치지 않게 — 진행 중이면 건너뛴다(다음 폴링이 받는다)
  const loading = useRef(false);
  const alive = useRef(true);
  const pausedRef = useRef(paused);
  const epochRef = useRef(epoch);
  const pendingScroll = useRef(0);
  const scrollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // 화면을 받은 세대 — 지금 세대의 화면이 오기 전에는 화면을 보고 하는 입력(클릭·키·글자·스크롤)을 받지 않는다
  const frameEpoch = useRef<number | null>(null);
  useEffect(() => { pausedRef.current = paused; }, [paused]);
  // 입력 줄 — 처음 쓸 때 한 번 만든다(렌더 밖). 보내기·결과 처리 함수는 아래 effect 가 그릴 때마다 새것으로 바꿔 끼운다
  const queueRef = useRef<SerialInputQueue<TakeoverSessionInput> | null>(null);
  const postInputRef = useRef<(input: TakeoverSessionInput) => Promise<InputSendResult>>(async () => ({ kind: "ok" }));
  const inputsSettledRef = useRef<(result: InputSendResult, dropped: number) => void>(() => {});
  const inputQueue = useCallback(() => {
    queueRef.current ??= new SerialInputQueue<TakeoverSessionInput>(
      (input) => postInputRef.current(input),
      (last, next) => mergeTakeoverInputs(last, next, MERGE_LIMITS),
      (result, dropped) => inputsSettledRef.current(result, dropped),
    );
    return queueRef.current;
  }, []);
  // 세대가 바뀌었다 — 이전 세대에 친 입력(모아 두던 스크롤 포함)은 보내지 않고, 이전 화면을 지운다.
  // 새 세대의 화면이 올 때까지 이전 화면의 좌표로 클릭하지 않게 한다
  useEffect(() => {
    if (epochRef.current !== epoch) {
      inputQueue().drop();
      pendingScroll.current = 0;
      if (scrollTimer.current) { clearTimeout(scrollTimer.current); scrollTimer.current = null; }
      frameEpoch.current = null;
      setFrame(null);
      addressDirty.current = false;
      setAddress("");
    }
    epochRef.current = epoch;
  }, [epoch, inputQueue]);
  // 화면이 닫힌다 — 남은 입력을 버리고, 보내는 중이던 요청의 결과도 무시한다
  useEffect(() => {
    const queue = inputQueue();
    return () => queue.drop();
  }, [inputQueue]);

  // 실시간 흐름 — 열려 있거나 여는 중이면 아래 조회는 쉰다(둘을 함께 돌리지 않는다)
  const streamPhaseRef = useRef<BrowserStreamPhase>("idle");
  const onStreamFrame = useCallback((f: BrowserStreamFrame) => {
    if (!alive.current || pausedRef.current || f.epoch !== epochRef.current) return;
    frameEpoch.current = epochRef.current;
    setFrame({ image: f.image, url: f.url, title: f.title });
    if (!addressDirty.current && f.url) setAddress(f.url);
  }, []);
  const onStreamState = useCallback((s: BrowserStreamState) => {
    if (!alive.current || pausedRef.current) return;
    // 제어가 사용자에게 없거나 다른 세대다(유휴 자동 반환·다른 창의 돌려주기) — 창이 상태를 다시 묻는다
    if (s.control !== "user" || s.epoch !== epochRef.current) onLost();
  }, [onLost]);
  const streamPhase = useBrowserFrameStream({
    taskId, view: "takeover", epoch, enabled: !paused, onFrame: onStreamFrame, onState: onStreamState,
  });

  const refresh = useCallback(async () => {
    if (!alive.current || pausedRef.current || loading.current || streamPhaseRef.current !== "idle") return;
    loading.current = true;
    try {
      const r = await ApiClient.get<{ data: ScreenshotData }>(`${browserSessionPath(taskId)}/screenshot`, { redirectOnUnauthorized: false });
      if (!alive.current || pausedRef.current) return;
      const next = r?.data;
      if (!next) return;
      // 제어가 사용자에게 없거나 다른 세대다(유휴 자동 반환·다른 창의 돌려주기) — 창이 상태를 다시 묻는다
      if (sessionControl(next) !== "user" || (typeof next.epoch === "number" && next.epoch !== epochRef.current)) { onLost(); return; }
      // 이동 중이라 캡처가 없으면 직전 화면을 유지한다(세대가 바뀌면 직전 화면은 이미 지웠다)
      if (next.image) frameEpoch.current = epochRef.current;
      setFrame((prev) => (next.image ? next : prev ? { ...prev, url: next.url || prev.url } : next));
      if (!addressDirty.current && next.url) setAddress(next.url);
    } catch (e) {
      if (alive.current && e instanceof ApiError && e.status === 409) onLost();
    } finally {
      loading.current = false;
    }
  }, [taskId, onLost]);

  // 흐름이 닫혀 조회로 돌아오면 다음 주기를 기다리지 않고 바로 화면을 받는다
  useEffect(() => {
    const was = streamPhaseRef.current;
    streamPhaseRef.current = streamPhase;
    if (streamPhase === "idle" && was !== "idle") void refresh();
  }, [streamPhase, refresh]);

  // 세대가 바뀌면 새 화면을 바로 받는다 — 받기 전에는 화면을 보고 하는 입력을 받지 않는다
  useEffect(() => { if (frameEpoch.current !== epoch) void refresh(); }, [epoch, refresh]);

  // 조작 화면의 Escape 는 원격 페이지 몫이다 — 창의 포커스 가둠(useFocusTrap)이 창을 숨기지 않도록 먼저 표시한다.
  // 가둠은 창 노드에서 듣고 React 처리기는 그보다 바깥(루트)에서 돌기 때문에 화면 요소에 직접 단다.
  useEffect(() => {
    const el = screenRef.current;
    if (!el) return;
    const keepEscape = (e: KeyboardEvent) => { if (e.key === "Escape") e.preventDefault(); };
    el.addEventListener("keydown", keepEscape);
    return () => el.removeEventListener("keydown", keepEscape);
  }, []);

  useEffect(() => {
    alive.current = true;
    void refresh();
    const timer = setInterval(() => void refresh(), BROWSER_TAKEOVER_POLL_MS);
    screenRef.current?.focus();
    return () => {
      alive.current = false;
      clearInterval(timer);
      if (scrollTimer.current) clearTimeout(scrollTimer.current);
    };
  }, [refresh]);

  // 실패 종류를 알면 Playwright 원문 대신 사용자가 할 일을 보여 준다
  const inputErrorMessage = useCallback((raw: string) => {
    switch (classifyInputError(raw)) {
      case "blocked": return t("inputBlocked");
      case "unresolved": return t("inputUnresolved");
      case "timeout": return t("inputTimeout");
      default: return t("inputFailed", { error: raw });
    }
  }, [t]);

  // 입력 하나를 보낸다 — 세대는 보내는 순간의 것을 싣는다
  const postInput = useCallback(async (input: TakeoverSessionInput): Promise<InputSendResult> => {
    try {
      const r = await ApiClient.post<{ data: { ok: boolean; error?: string } }>(`${browserSessionPath(taskId)}/input`, { ...input, epoch: epochRef.current });
      if (r?.data && !r.data.ok) return { kind: "failed", message: inputErrorMessage(r.data.error ?? "") };
      return { kind: "ok" };
    } catch (e) {
      // 세대가 다르거나 제어 중이 아니다 — 이 입력은 전달되지 않았다
      if (e instanceof ApiError && e.status === 409) return { kind: "conflict" };
      return { kind: "failed", message: t("inputFailed", { error: errorText(e, "") }) };
    }
  }, [taskId, t, inputErrorMessage, errorText]);

  // 줄이 멈췄다 — 409 면 창이 상태를 다시 묻고, 실패면 무엇을 버렸는지 알린다. 화면이 바뀔 틈을 준 뒤 바로 다시 받는다
  const onInputsSettled = useCallback((result: InputSendResult, dropped: number) => {
    if (!alive.current) return;
    if (result.kind === "conflict") { setError(t("stateChanged")); onLost(); return; }
    if (result.kind === "failed") {
      const message = result.message || inputErrorMessage("");
      setError(dropped > 0 ? `${message} ${t("inputDropped", { count: dropped })}` : message);
    }
    setTimeout(() => { if (alive.current) void refresh(); }, BROWSER_TAKEOVER_INPUT_SETTLE_MS);
  }, [t, onLost, refresh, inputErrorMessage]);

  useEffect(() => {
    postInputRef.current = postInput;
    inputsSettledRef.current = onInputsSettled;
  }, [postInput, onInputsSettled]);

  // 모아 두던 스크롤을 바로 줄에 넣는다 — 다른 입력보다 먼저(사용자가 한 순서), 돌려주기 직전에도
  const pushPendingScroll = useCallback(() => {
    if (scrollTimer.current) { clearTimeout(scrollTimer.current); scrollTimer.current = null; }
    const dy = Math.max(-BROWSER_TAKEOVER_SCROLL_STEP_MAX_PX, Math.min(BROWSER_TAKEOVER_SCROLL_STEP_MAX_PX, Math.round(pendingScroll.current)));
    pendingScroll.current = 0;
    if (dy !== 0) inputQueue().push({ op: "scroll", dy });
  }, [inputQueue]);

  const send = useCallback((input: TakeoverSessionInput) => {
    if (pausedRef.current) return;
    // 지금 세대의 화면을 받기 전에는 화면을 기준으로 한 입력을 받지 않는다(주소 이동·뒤로는 화면과 무관하다)
    if (needsScreen(input) && frameEpoch.current !== epochRef.current) return;
    setError(null);
    pushPendingScroll();
    inputQueue().push(input);
  }, [inputQueue, pushPendingScroll]);

  useImperativeHandle(handle, () => ({
    flush: () => { pushPendingScroll(); return inputQueue().flush(); },
  }), [inputQueue, pushPendingScroll]);

  function onScreenClick(e: React.MouseEvent) {
    const img = imgRef.current;
    if (!img) return;
    const p = toViewportPoint(e.clientX, e.clientY, img.getBoundingClientRect(), { width: img.naturalWidth, height: img.naturalHeight });
    screenRef.current?.focus();
    if (p) send({ op: "click", ...p });
  }

  function onScreenKeyDown(e: React.KeyboardEvent) {
    const input = keyToInput({ key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, isComposing: e.nativeEvent.isComposing });
    if (!input) return;
    e.preventDefault();
    send(input);
  }

  function onScreenWheel(e: React.WheelEvent) {
    if (pausedRef.current || frameEpoch.current !== epochRef.current) return;
    // 휠 이벤트는 잘게 쏟아진다 — 모아서 한 번에 보낸다
    pendingScroll.current += e.deltaY;
    if (scrollTimer.current) return;
    scrollTimer.current = setTimeout(() => {
      scrollTimer.current = null;
      if (!pausedRef.current) pushPendingScroll();
    }, BROWSER_TAKEOVER_SCROLL_FLUSH_MS);
  }

  function go() {
    const raw = address.trim();
    if (!raw) return;
    addressDirty.current = false;
    send({ op: "goto", url: /^https?:\/\//i.test(raw) ? raw : `https://${raw}` });
  }

  function sendText() {
    if (!text) return;
    send({ op: "type", text });
    setText("");
  }

  return (
    <>
      <form className="flex items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); go(); }}>
        <button type="button" aria-label={t("back")} title={t("back")} onClick={() => send({ op: "back" })} className={takeoverButtonClass}>
          <ArrowLeft className="h-3.5 w-3.5" />
        </button>
        <input
          value={address}
          onChange={(e) => { addressDirty.current = true; setAddress(e.target.value); }}
          placeholder={t("addressPlaceholder")}
          aria-label={t("addressPlaceholder")}
          className={takeoverFieldClass}
        />
        <button type="submit" className={takeoverButtonClass}>{t("go")}</button>
      </form>

      <div
        ref={screenRef}
        tabIndex={0}
        role="application"
        aria-label={frame?.title || t("screen")}
        onKeyDown={onScreenKeyDown}
        onWheel={onScreenWheel}
        className="grid min-h-0 flex-1 place-items-center overflow-hidden rounded-md border border-border bg-surface-2 outline-none focus:border-accent"
      >
        {frame?.image ? (
          // 스크린샷(data URL) — next/image 최적화 대상이 아니다
          // eslint-disable-next-line @next/next/no-img-element
          <img
            ref={imgRef}
            src={`data:image/jpeg;base64,${frame.image}`}
            alt={frame.title || t("screen")}
            onClick={onScreenClick}
            draggable={false}
            className="max-h-full max-w-full cursor-pointer select-none object-contain"
          />
        ) : (
          <Loader2 className="h-5 w-5 animate-spin text-muted" />
        )}
      </div>

      <form className="flex items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); sendText(); }}>
        <input
          value={text}
          onChange={(e) => setText(e.target.value)}
          placeholder={t("textPlaceholder")}
          aria-label={t("textPlaceholder")}
          maxLength={BROWSER_TAKEOVER_TYPE_MAX_CHARS}
          className={takeoverFieldClass}
        />
        <button type="submit" disabled={!text} className={takeoverButtonClass}>{t("sendText")}</button>
      </form>
      {error && <p role="alert" className="text-[11px] text-danger">{error}</p>}
    </>
  );
}
