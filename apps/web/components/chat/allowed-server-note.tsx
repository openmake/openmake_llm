"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { ApiClient, ApiError } from "@/lib/api-client";
import { useAppStore } from "@/lib/store";
import { useErrorText } from "@/lib/error-text";
import type { ToolCallView } from "@/lib/tool-calls";

/** 이미 거둔 허용 — 다른 줄이나 다른 탭에서 먼저 취소했다. 결과가 같으니 취소된 것으로 보인다. */
const ALREADY_REVOKED_STATUS = 404;

/**
 * "이 대화에서 이 서버 계속 허용" 으로 묻지 않고 실행한 도구 줄의 안내와 취소. 취소하면 이 대화의 그 서버 다음 호출부터 다시 묻는다.
 * 기록은 서버가 대화별로 쥔다(DELETE /api/chat/approvals/allowed/:sessionId/:serverKey) — 여기 상태는 방금 누른 결과만 보인다.
 */
export function AllowedServerNote({ server }: { server: NonNullable<ToolCallView["allowedServer"]> }) {
  const t = useTranslations("chat.toolCards");
  const tApprovals = useTranslations("chat.approvals");
  const errorText = useErrorText();
  const sessionId = useAppStore((s) => s.currentSessionId);
  const [state, setState] = useState<"allowed" | "sending" | "undone">("allowed");
  const [error, setError] = useState("");
  if (state === "undone") return <p className="text-[11px] text-muted" role="status">{t("serverAllowUndone", { server: server.name })}</p>;

  async function undo() {
    if (!sessionId) return;
    setState("sending");
    setError("");
    try {
      await ApiClient.del(`/api/chat/approvals/allowed/${encodeURIComponent(sessionId)}/${encodeURIComponent(server.key)}`);
      setState("undone");
    } catch (e) {
      if (e instanceof ApiError && e.status === ALREADY_REVOKED_STATUS) return setState("undone");
      setState("allowed");
      setError(t("serverAllowUndoFailed", { error: errorText(e, tApprovals("errorFallback")) }));
    }
  }

  return (
    <div className="space-y-1">
      <p className="flex flex-wrap items-center gap-2 text-[11px] text-muted">
        <span>{t("serverAllowedNote", { server: server.name })}</span>
        {sessionId && (
          <button
            type="button"
            disabled={state === "sending"}
            onClick={() => void undo()}
            className="rounded-md border border-border px-2 py-0.5 text-[11px] text-fg-2 hover:bg-surface-2 disabled:opacity-50"
          >{t("serverAllowUndo")}</button>
        )}
      </p>
      {error && <p className="break-words text-[11px] text-danger" role="alert">{error}</p>}
    </div>
  );
}
