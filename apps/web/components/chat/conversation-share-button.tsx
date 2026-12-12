"use client";

/**
 * 채팅 헤더의 대화 공유 버튼 — 저장된 세션이 열려 있을 때만 활성. 세션이 바뀌면(계정 전환 포함) 모달은 닫힌다.
 * 빈 화면(세션도 메시지도 없음)에서는 그리지 않는다 — 시안의 빈 화면 머리줄에는 "모델 비교"만 있다.
 * 첫 답을 받는 중(메시지는 있고 세션은 아직 없음)에는 꺼진 채로 보인다(종전 그대로).
 * 모양은 시안 ghost sm — 높이 28 · 13px · 모서리 8, 테두리 · 바탕 없음(터치 44).
 */
import { useState } from "react";
import { Share2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { useAppStore } from "@/lib/store";
import { ConversationShareModal } from "./conversation-share-modal";

export function ConversationShareButton() {
  const t = useTranslations("conversationShare");
  const sessionId = useAppStore((s) => s.currentSessionId);
  const empty = useAppStore((s) => s.chatHistory.length === 0);
  const [openFor, setOpenFor] = useState<string | null>(null);
  const open = sessionId !== null && openFor === sessionId;

  if (!sessionId && empty) return null;
  return (
    <>
      <button
        type="button"
        disabled={!sessionId}
        title={sessionId ? undefined : t("noSession")}
        aria-haspopup="dialog"
        onClick={() => setOpenFor(sessionId)}
        className="inline-flex min-h-7 shrink-0 items-center gap-1.5 rounded-[var(--radius-element)] px-2.5 text-[13px] font-medium text-fg-2 transition hover:bg-[var(--color-overlay-hover)] hover:text-fg disabled:pointer-events-none disabled:opacity-40 pointer-coarse:min-h-11"
      >
        <Share2 className="h-[15px] w-[15px]" aria-hidden />
        {t("button")}
      </button>
      {open && <ConversationShareModal key={sessionId} sessionId={sessionId} onCloseAction={() => setOpenFor(null)} />}
    </>
  );
}
