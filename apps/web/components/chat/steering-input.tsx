"use client";

/**
 * 실행 중 중간 지시(steering) 입력 — 실행 중/일시정지 task 에 방향 지시를 보낸다.
 * 백엔드 POST /api/agent-tasks/:taskId/steer 로 전송, 다음 턴 경계에서 반영된다.
 * 채팅 인라인 카드와 agent-tasks 상세 양쪽에서 공유한다.
 *
 * - `inline`(기본) — 채팅 안 작업 카드: 작은 라벨 + 두 줄 입력.
 * - `card` — 작업 상세 오른쪽 칸(시안 v2 "작업 방향 지시" 카드): 카드 제목(14/600) + 한 줄 높이 36 · 13px 입력.
 *   여러 줄 지시는 그대로다 — Shift+Enter 로 줄을 바꾸면 입력이 글 높이만큼 늘어나고(최대 160, 넘으면 스크롤) 보내면 다시 한 줄이 된다.
 */
import { useEffect, useId, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { Send } from "lucide-react";
import { ApiClient } from "@/lib/api-client";
import { useErrorText } from "@/lib/error-text";
import { notify } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { STEERING_SENT_RESET_MS } from "@/lib/constants/ui-limits";
import { shouldSubmitOnEnter } from "@/lib/approval-input";

/** `card` 입력이 늘어나는 최대 높이(px) — 넘으면 입력 안에서 스크롤 */
export const STEERING_CARD_MAX_HEIGHT_PX = 160;

export function SteeringInput({ taskId, variant = "inline" }: { taskId?: string; variant?: "inline" | "card" }) {
  const t = useTranslations("chat");
  const errorText = useErrorText();
  const tComposer = useTranslations("composer");
  const [text, setText] = useState("");
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const labelId = useId();
  const areaRef = useRef<HTMLTextAreaElement>(null);
  const card = variant === "card";

  // card — 글 높이에 맞춰 늘이고 줄인다. 빈 입력은 한 줄 36(rows=1 · min-h-9) — 크롬은 접힌 안내 글도 scrollHeight 에 넣어서
  // 비었을 때는 재지 않는다(안내 글은 placeholder:truncate 로 한 줄).
  useEffect(() => {
    const el = areaRef.current;
    if (!card || !el) return;
    if (!text) { el.style.height = ""; return; }
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, STEERING_CARD_MAX_HEIGHT_PX)}px`;
  }, [card, text]);

  async function send() {
    const message = text.trim();
    if (!message || !taskId || busy) return;
    setBusy(true);
    try {
      await ApiClient.post(`/api/agent-tasks/${taskId}/steer`, { message });
      setText("");
      setSent(true);
      setTimeout(() => setSent(false), STEERING_SENT_RESET_MS);
    } catch (e) {
      notify({ tone: "error", message: t("steering.failed", { error: errorText(e, "error")}) });
    } finally {
      setBusy(false);
    }
  }

  const onKeyDown = (e: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // Enter 로 전송, Shift+Enter 는 줄바꿈(채팅 입력창·질문 카드와 같은 규칙). 한글 조합 중의 Enter 는 제외.
    if (shouldSubmitOnEnter({ key: e.key, shiftKey: e.shiftKey, isComposing: e.nativeEvent.isComposing, keyCode: e.keyCode }, { multiline: true })) { e.preventDefault(); void send(); }
  };

  if (card) {
    return (
      <div className="grid gap-2" data-steering="card">
        <h2 id={labelId} className="text-sm font-semibold text-fg">{t("steering.label")}</h2>
        <div className="flex items-end gap-1.5">
          <textarea
            ref={areaRef}
            value={text}
            onChange={(e) => setText(e.target.value)}
            onKeyDown={onKeyDown}
            aria-labelledby={labelId}
            // 한 줄 입력의 안내 — 시안처럼 짧은 예시(채팅 안 입력의 키 안내 문구는 두 줄 칸이라 그대로 쓴다)
            placeholder={t("steering.cardPlaceholder")}
            rows={1}
            disabled={busy}
            maxLength={2000}
            // 시안 .x-input — 36 · 여백 0 10 · 모서리 element · 안쪽 1px 컨트롤 테두리(3:1) · 다크 surface-2
            className="block max-h-40 min-h-9 min-w-0 grow basis-0 resize-none overflow-y-auto rounded-[var(--radius-element)] bg-surface px-2.5 py-2 text-[13px] leading-5 text-fg ring-1 ring-inset ring-[var(--color-border-control)] placeholder:truncate placeholder:text-muted focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent disabled:opacity-50 [[data-theme=dark]_&]:bg-surface-2"
          />
          <button
            type="button"
            disabled={busy || !text.trim()}
            onClick={() => void send()}
            aria-label={sent ? t("steering.sent") : tComposer("send")}
            className={cn(
              "grid h-9 min-w-9 shrink-0 place-items-center rounded-[var(--radius-element)] px-2.5 text-xs font-medium disabled:opacity-50 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent pointer-coarse:h-11 pointer-coarse:min-w-11",
              sent ? "bg-success-soft text-success" : "bg-accent text-accent-fg hover:opacity-90",
            )}
          >
            {sent ? t("steering.sent") : <Send className="h-3.5 w-3.5" aria-hidden />}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="mt-1 rounded-md border border-border bg-surface-2/50 p-2">
      <p id={labelId} className="mb-1 text-[11px] font-medium text-muted">{t("steering.label")}</p>
      <div className="flex items-end gap-1.5">
        <textarea
          value={text}
          onChange={(e) => setText(e.target.value)}
          onKeyDown={onKeyDown}
          aria-labelledby={labelId}
          placeholder={t("steering.placeholder")}
          rows={2}
          disabled={busy}
          maxLength={2000}
          className="min-w-0 flex-1 resize-y rounded-md border border-border bg-surface-1 p-1.5 text-xs text-fg-1 disabled:opacity-50"
        />
        <button
          type="button"
          disabled={busy || !text.trim()}
          onClick={() => void send()}
          aria-label={sent ? t("steering.sent") : tComposer("send")}
          className={cn(
            "shrink-0 rounded-md px-2.5 py-1.5 text-xs font-medium disabled:opacity-50",
            sent ? "bg-success-soft text-success" : "bg-accent text-accent-fg hover:opacity-90",
          )}
        >
          {sent ? t("steering.sent") : <Send className="h-3.5 w-3.5" />}
        </button>
      </div>
    </div>
  );
}
