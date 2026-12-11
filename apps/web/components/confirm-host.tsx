"use client";

import { useCallback, useEffect, useId, useRef, useState } from "react";
import { usePathname } from "next/navigation";
import { useTranslations } from "next-intl";
import { Button, useFocusTrap } from "@/components/ui/primitives";
import { connectConfirmHost, type ConfirmRequest } from "@/lib/confirm-dialog";

interface PendingConfirm {
  id: number;
  request: ConfirmRequest;
  resolve: (confirmed: boolean) => void;
}

/**
 * 워크스페이스 확인 대화상자 자리 — `confirmDialog()` 를 받아 차례로 하나씩 묻는다(`lib/confirm-dialog`).
 * 시안에 확인 대화상자가 없어 모습은 기존 `Dialog`(components/ui/primitives)와 같다.
 *
 * 화면을 옮기거나(뒤로 가기 등) 호스트가 사라지면 남은 물음은 모두 취소(false)한다 — 브라우저 확인창은 떠 있는 동안
 * 화면을 막았지만 이 대화상자는 막지 못하는 이동이 있어, 떠난 화면의 지우기가 뒤늦게 실행되지 않게 한다.
 */
export function ConfirmHost() {
  const queue = useRef<PendingConfirm[]>([]);
  const nextId = useRef(0);
  const [current, setCurrent] = useState<PendingConfirm | null>(null);

  const showHead = useCallback(() => setCurrent(queue.current[0] ?? null), []);

  /** 그 물음에 답한다 — 이미 답한 물음(Esc 와 dialog 의 cancel 이벤트가 함께 온 경우 등)은 무시 */
  const answer = useCallback(
    (entry: PendingConfirm, confirmed: boolean) => {
      const at = queue.current.indexOf(entry);
      if (at === -1) return;
      queue.current.splice(at, 1);
      entry.resolve(confirmed);
      showHead();
    },
    [showHead],
  );

  useEffect(() => {
    const pending = queue.current;
    const disconnect = connectConfirmHost(
      (request) =>
        new Promise<boolean>((resolve) => {
          pending.push({ id: ++nextId.current, request, resolve });
          if (pending.length === 1) showHead();
        }),
    );
    return () => {
      disconnect();
      for (const entry of pending.splice(0)) entry.resolve(false);
    };
  }, [showHead]);

  const pathname = usePathname();
  const shownPath = useRef(pathname);
  useEffect(() => {
    if (shownPath.current === pathname) return;
    shownPath.current = pathname;
    const dropped = queue.current.splice(0);
    if (dropped.length === 0) return;
    for (const entry of dropped) entry.resolve(false);
    showHead();
  }, [pathname, showHead]);

  if (!current) return null;
  return <ConfirmPanel key={current.id} request={current.request} onAnswer={(confirmed) => answer(current, confirmed)} />;
}

function ConfirmPanel({ request, onAnswer }: { request: ConfirmRequest; onAnswer: (confirmed: boolean) => void }) {
  const t = useTranslations("confirmDialog");
  const titleId = useId();
  const messageId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const danger = request.tone === "danger";
  const cancel = useCallback(() => onAnswer(false), [onAnswer]);
  // 포커스 가둠·Esc·닫은 뒤 포커스 복귀. 열기 전 포커스(누른 단추)를 이 훅이 먼저 기억하도록 아래 효과보다 앞에 둔다
  const panelRef = useFocusTrap<HTMLDivElement>(true, cancel);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    // 브라우저 최상위 층(top layer)에 연다 — showModal 로 연 Astryx Drawer 안에서 물어도 그 위에 보이고 눌린다
    if (typeof dialog.showModal === "function") {
      if (!dialog.open) dialog.showModal();
    } else {
      dialog.setAttribute("open", ""); // 최상위 층이 없는 환경(JSDOM)
    }
    // 처음 포커스 — 파괴적 동작은 취소(Enter 를 그대로 눌러도 지우지 않게), 아니면 확인(브라우저 확인창처럼)
    panelRef.current
      ?.querySelector<HTMLButtonElement>(`[data-confirm-answer="${danger ? "cancel" : "confirm"}"]`)
      ?.focus({ preventScroll: true });
  }, [danger, panelRef]);

  return (
    <dialog
      ref={dialogRef}
      role="alertdialog"
      aria-modal="true"
      aria-labelledby={request.title ? titleId : messageId}
      aria-describedby={request.title ? messageId : undefined}
      data-confirm-tone={danger ? "danger" : "default"}
      // 브라우저가 보내는 닫기 요청(Esc·안드로이드 뒤로)은 취소로 — 닫는 것은 답한 뒤 React 가 한다
      onCancel={(e) => {
        e.preventDefault();
        cancel();
      }}
      onClose={cancel}
      // 떠 있는 동안 워크스페이스 단축키(⌘K 등)가 뒤에서 돌지 않게
      onKeyDown={(e) => e.stopPropagation()}
      className="m-0 h-full max-h-none w-full max-w-none overflow-hidden border-0 bg-transparent p-0 text-fg backdrop:bg-transparent"
    >
      <div role="presentation" onClick={cancel} className="fixed inset-0 flex items-center justify-center bg-black/40 p-4">
        <div
          ref={panelRef}
          tabIndex={-1}
          onClick={(e) => e.stopPropagation()}
          className="w-full max-w-md rounded-xl border border-border bg-surface p-5 shadow-xl outline-none"
        >
          {request.title && (
            <h2 id={titleId} className="mb-2 text-base font-semibold text-fg">
              {request.title}
            </h2>
          )}
          <p id={messageId} className="whitespace-pre-line break-words text-sm leading-relaxed text-fg">
            {request.message}
          </p>
          <div className="mt-5 flex flex-wrap justify-end gap-2">
            <Button type="button" variant="outline" data-confirm-answer="cancel" onClick={cancel} className="pointer-coarse:h-11">
              {t("cancel")}
            </Button>
            <Button
              type="button"
              variant={danger ? "danger" : "default"}
              data-confirm-answer="confirm"
              onClick={() => onAnswer(true)}
              className="pointer-coarse:h-11"
            >
              {request.confirmLabel ?? t("confirm")}
            </Button>
          </div>
        </div>
      </div>
    </dialog>
  );
}
