"use client";

/**
 * 넘겨받은 브라우저의 조작 화면 — 주기적 스크린샷 위의 클릭·키·스크롤·주소 이동을 세션 명령으로 보낸다.
 * 제어가 사용자(`control:'user'`)일 때만 그린다. 모든 입력에 지금 세대(`epoch`)를 싣고,
 * 서버가 409(세대가 다르거나 제어 중이 아님)로 답하거나 스크린샷의 제어·세대가 어긋나면 `onLost` 로 알려
 * 창이 상태를 다시 묻게 한다. 백엔드: routes/agent-task-browser-session.routes.ts
 */
import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { ArrowLeft, Loader2 } from "lucide-react";
import { ApiClient, ApiError } from "@/lib/api-client";
import { browserSessionPath, classifyInputError, keyToInput, sessionControl, toViewportPoint } from "@/lib/browser-takeover";
import {
  BROWSER_TAKEOVER_INPUT_SETTLE_MS, BROWSER_TAKEOVER_POLL_MS, BROWSER_TAKEOVER_SCROLL_FLUSH_MS,
  BROWSER_TAKEOVER_SCROLL_STEP_MAX_PX, BROWSER_TAKEOVER_TYPE_MAX_CHARS,
} from "@/lib/constants/ui-limits";
import { useErrorText } from "@/lib/error-text";

interface Frame { image: string | null; url: string; title: string }
type ScreenshotData = Frame & { control?: unknown; epoch?: number };
type SessionInput =
  | { op: "click"; x: number; y: number }
  | { op: "type"; text: string }
  | { op: "key"; key: string }
  | { op: "scroll"; dy: number }
  | { op: "goto"; url: string }
  | { op: "back" };

export const takeoverFieldClass = "min-w-0 flex-1 rounded-md border border-border bg-surface-1 px-2 py-1.5 text-xs text-fg outline-none";
export const takeoverButtonClass = "shrink-0 rounded-md border border-border bg-surface-1 px-2.5 py-1.5 text-xs font-medium text-fg-2 transition hover:bg-surface-3 hover:text-fg disabled:opacity-50";

export function TakeoverScreen({ taskId, epoch, paused, onLost }: {
  taskId: string;
  epoch: number;
  /** 돌려주기 요청 중 — 끝나 가는 세션을 조회해 잘못된 안내를 띄우지 않게 폴링을 멈춘다 */
  paused: boolean;
  /** 제어를 잃었을 수 있다(409·제어/세대 어긋남) — 창이 상태를 다시 묻는다 */
  onLost: () => void;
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
  useEffect(() => { pausedRef.current = paused; }, [paused]);
  useEffect(() => { epochRef.current = epoch; }, [epoch]);

  const refresh = useCallback(async () => {
    if (!alive.current || pausedRef.current || loading.current) return;
    loading.current = true;
    try {
      const r = await ApiClient.get<{ data: ScreenshotData }>(`${browserSessionPath(taskId)}/screenshot`, { redirectOnUnauthorized: false });
      if (!alive.current || pausedRef.current) return;
      const next = r?.data;
      if (!next) return;
      // 제어가 사용자에게 없거나 다른 세대다(유휴 자동 반환·다른 창의 돌려주기) — 창이 상태를 다시 묻는다
      if (sessionControl(next) !== "user" || (typeof next.epoch === "number" && next.epoch !== epochRef.current)) { onLost(); return; }
      // 이동 중이라 캡처가 없으면 직전 화면을 유지한다
      setFrame((prev) => (next.image ? next : prev ? { ...prev, url: next.url || prev.url } : next));
      if (!addressDirty.current && next.url) setAddress(next.url);
    } catch (e) {
      if (alive.current && e instanceof ApiError && e.status === 409) onLost();
    } finally {
      loading.current = false;
    }
  }, [taskId, onLost]);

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

  const send = useCallback(async (input: SessionInput) => {
    if (pausedRef.current) return;
    setError(null);
    try {
      const r = await ApiClient.post<{ data: { ok: boolean; error?: string } }>(`${browserSessionPath(taskId)}/input`, { ...input, epoch: epochRef.current });
      if (r?.data && !r.data.ok) setError(inputErrorMessage(r.data.error ?? ""));
    } catch (e) {
      // 세대가 다르거나 제어 중이 아니다 — 이 입력은 전달되지 않았다. 상태를 다시 묻는다
      if (e instanceof ApiError && e.status === 409) { setError(t("stateChanged")); onLost(); return; }
      setError(t("inputFailed", { error: errorText(e, "") }));
    }
    // 화면이 바뀔 틈을 준 뒤 바로 다시 받는다
    setTimeout(() => { if (alive.current) void refresh(); }, BROWSER_TAKEOVER_INPUT_SETTLE_MS);
  }, [taskId, t, onLost, refresh, inputErrorMessage, errorText]);

  function onScreenClick(e: React.MouseEvent) {
    const img = imgRef.current;
    if (!img) return;
    const p = toViewportPoint(e.clientX, e.clientY, img.getBoundingClientRect(), { width: img.naturalWidth, height: img.naturalHeight });
    screenRef.current?.focus();
    if (p) void send({ op: "click", ...p });
  }

  function onScreenKeyDown(e: React.KeyboardEvent) {
    const input = keyToInput({ key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, isComposing: e.nativeEvent.isComposing });
    if (!input) return;
    e.preventDefault();
    void send(input);
  }

  function onScreenWheel(e: React.WheelEvent) {
    // 휠 이벤트는 잘게 쏟아진다 — 모아서 한 번에 보낸다
    pendingScroll.current += e.deltaY;
    if (scrollTimer.current) return;
    scrollTimer.current = setTimeout(() => {
      scrollTimer.current = null;
      const dy = Math.max(-BROWSER_TAKEOVER_SCROLL_STEP_MAX_PX, Math.min(BROWSER_TAKEOVER_SCROLL_STEP_MAX_PX, Math.round(pendingScroll.current)));
      pendingScroll.current = 0;
      if (dy !== 0) void send({ op: "scroll", dy });
    }, BROWSER_TAKEOVER_SCROLL_FLUSH_MS);
  }

  function go() {
    const raw = address.trim();
    if (!raw) return;
    addressDirty.current = false;
    void send({ op: "goto", url: /^https?:\/\//i.test(raw) ? raw : `https://${raw}` });
  }

  function sendText() {
    if (!text) return;
    void send({ op: "type", text });
    setText("");
  }

  return (
    <>
      <form className="flex items-center gap-1.5" onSubmit={(e) => { e.preventDefault(); go(); }}>
        <button type="button" aria-label={t("back")} title={t("back")} onClick={() => void send({ op: "back" })} className={takeoverButtonClass}>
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
