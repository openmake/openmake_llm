"use client";

/**
 * 신호 수집의 고지 — 로그인한 사용자에게 한 번 띄우고(`RsiNotice`), 설정 → 일반에서 전문을 다시 본다(`RsiNoticeDialog`).
 * "알겠습니다"나 "수집 끄기"를 눌러야 본 것으로 적는다. Esc·바깥 누르기로 닫으면 적지 않아 다음 방문에 다시 뜬다.
 * 글의 뜻을 고치면 `RSI_NOTICE_VERSION` 을 서버와 함께 올린다(docs/rsi/user-notice.md).
 */
import { useEffect, useState, type ReactNode } from "react";
import { useFormatter, useTranslations } from "next-intl";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { anotherModalOpen, Button, Dialog } from "@/components/ui/primitives";
import { CLIENT_TIMING } from "@/lib/config";
import { useRequestErrorText } from "@/lib/error-text";
import { RSI_NOTICE_VERSION, RsiCollectionApi, rsiRefusalCode, rsiKeys, type RsiCollection } from "@/lib/rsi-admin";
import { useAppStore } from "@/lib/store";
import { notify } from "@/lib/toast";

/** 절마다 전문에서 요약 아래에 더 보이는 글 — [절, 더 보일 문구 키] */
const SECTIONS = [
  ["collects", ["outcome", "tools", "feedback", "context", "coding"]],
  ["excludes", ["content", "names"]],
  ["use", []],
  ["keep", ["own", "shared"]],
  ["off", ["effect"]],
] as const;

/** 띄워도 되는지 다시 보는 간격 */
const RECHECK_MS = 1000;

/** 글을 쓰고 있는가 — 빈 입력란에 초점만 있는 것은 아니다(채팅은 열리면 입력란에 초점이 간다) */
function isTyping(): boolean {
  const el = document.activeElement;
  if (el instanceof HTMLTextAreaElement || el instanceof HTMLInputElement) return el.value !== "";
  return el instanceof HTMLElement && el.isContentEditable && el.textContent !== "";
}

/** 이 사용자의 수집 상태 — 계정을 바꾸면 따로 읽는다. 경로가 없는 서버에서는 data 가 null 이다 */
export function useRsiCollection() {
  const userId = useAppStore((s) => s.auth.currentUser?.id ?? null);
  const client = useQueryClient();
  const queryKey = [...rsiKeys.collection, userId];
  const { data } = useQuery({ queryKey, queryFn: RsiCollectionApi.get });
  const save = (next: RsiCollection) => {
    // 앞서 시작한 다시 읽기가 늦게 와서 방금 저장한 값을 덮지 않게 한다
    void client.cancelQueries({ queryKey });
    client.setQueryData(queryKey, next);
    // 수집을 끄거나 고지를 보면 카나리에 참여할 수 있는지가 달라진다. 다시 읽기를 기다리지 않는다 — 읽기가 멎으면 저장을 마친 창도 닫히지 않는다
    void client.invalidateQueries({ queryKey: rsiKeys.canary });
  };
  /** 답을 못 받은 저장도 서버에서는 끝났을 수 있다 — 화면의 값을 서버에 맞춘다. 지금 읽은 뒤에 끝낼 수도 있어 잠시 뒤 한 번 더 읽는다 */
  const reread = () => {
    const read = () => void client.invalidateQueries({ queryKey });
    read();
    setTimeout(read, CLIENT_TIMING.RSI_RECHECK_MS);
  };
  return { data, save, reread };
}

/** 워크스페이스의 고지 자리 — 서버가 띄우라고 할 때만, 이 화면이 가진 글이 지금 판일 때만 띄운다 */
export function RsiNotice() {
  const userId = useAppStore((s) => s.auth.currentUser?.id);
  return userId ? <DueNotice key={userId} /> : null;
}

function DueNotice() {
  const { data } = useRsiCollection();
  const [closed, setClosed] = useState(false);
  if (closed || !data?.notice_due || data.current_notice_version !== RSI_NOTICE_VERSION) return null;
  return <WhenIdle><RsiNoticeDialog onClose={() => setClosed(true)} /></WhenIdle>;
}

/** 글을 쓰는 중이거나 다른 대화상자가 떠 있으면 끝날 때까지 미룬다 — 초점을 빼앗지 않는다. 한 번 띄우면 그대로 둔다 */
function WhenIdle({ children }: { children: ReactNode }) {
  const [idle, setIdle] = useState(false);
  useEffect(() => {
    if (idle) return;
    const check = () => { if (!isTyping() && !anotherModalOpen()) setIdle(true); };
    const timers = [setTimeout(check, 0), setInterval(check, RECHECK_MS)];
    return () => timers.forEach(clearInterval);
  }, [idle]);
  return idle ? children : null;
}

export function RsiNoticeDialog({ onClose, startFull = false }: { onClose: () => void; startFull?: boolean }) {
  const t = useTranslations("rsiNotice");
  const settings = useTranslations("settings");
  const format = useFormatter();
  const errorText = useRequestErrorText();
  const isAdmin = useAppStore((s) => s.auth.currentUser?.role) === "admin";
  const { data, save, reread } = useRsiCollection();
  const [full, setFull] = useState(startFull);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  if (!data) return null;

  const seen = (data.notice?.version ?? 0) >= RSI_NOTICE_VERSION;
  // 서버가 고지를 띄우고 있지 않으면 보았다고 적을 수 없다 — 읽기만 한다
  const readOnly = seen || !data.notice_enabled;
  const canTurnOff = !readOnly && data.collecting;
  const values = {
    days: data.retention_days ?? 0,
    path: `${settings("pageTitle")} → ${settings("tabs.general")}`,
    collection: settings("rsiCollection.title"),
    early: settings("rsiCanary.title"),
  };

  // 보내는 동안 단추를 끄지 않는다 — 초점이 있던 단추를 끄면 초점이 창 밖으로 떨어진다
  const answer = async (turnOff: boolean) => {
    if (saving) return;
    setSaving(true);
    setError(null);
    let latest = data;
    try {
      // 끄는 것이 먼저다 — 본 것만 적히고 끄지 못하면 끄려던 사용자의 신호를 모으게 된다
      if (turnOff) {
        const off = await RsiCollectionApi.set(false);
        latest = off;
        save(off);
        notify({ tone: "success", message: settings("rsiCollection.turnedOff", { count: format.number(off.deleted ?? 0) }) });
      }
      save(await RsiCollectionApi.markNoticeSeen());
      onClose();
    } catch (e) {
      const code = rsiRefusalCode(e);
      if (code === "notice_off") {
        // 읽는 사이에 관리자가 고지를 껐다 — 적을 것이 없으니 닫는다
        save({ ...latest, notice_enabled: false, notice_due: false });
        onClose();
        return;
      }
      // 판이 바뀌었으면 다시 읽지 않는다 — 이 화면의 글은 띄울 것이 아니게 되어, 새로 고치라는 안내까지 창과 함께 사라진다
      if (code !== "notice_outdated") reread();
      setError(code === "notice_outdated" ? t("outdated") : errorText(e, t("failed")) || t("failed"));
      setSaving(false);
    }
  };

  /** 보내는 동안에는 닫지 않는다 — 실패하면 그 까닭을 볼 창이 없어진다. 답이 없으면 요청이 끊기며 풀린다 */
  const dismiss = () => { if (!saving) onClose(); };

  return (
    <Dialog open onClose={dismiss} title={t("title")} className="max-w-lg">
      {/* 첫 초점은 단추가 아니라 글이 받는다 — 입력하던 Enter 가 동의가 되지 않게 */}
      <div tabIndex={0} role="region" aria-label={t("title")} className="max-h-[60dvh] space-y-3 overflow-y-auto text-sm text-fg-2 outline-offset-2">
        <p>{t("intro")}</p>
        {SECTIONS.map(([section, more]) => (
          <section key={section}>
            <h3 className="font-medium text-fg">{t(`${section}.title`)}</h3>
            <p className="mt-0.5">{t(section === "off" && !canTurnOff ? "off.anytime" : `${section}.summary`, values)}</p>
            {full && more.length > 0 && (
              <ul className="mt-1 list-disc space-y-1 pl-5">
                {more.map((key) => <li key={key}>{t(`${section}.${key}`)}</li>)}
              </ul>
            )}
          </section>
        ))}
        <section>
          <h3 className="font-medium text-fg">{t("early.title")}</h3>
          <p className="mt-0.5">{t(full ? "early.summary" : "early.brief", values)}</p>
          {full && <p className="mt-1">{t("early.everyone", values)}</p>}
        </section>
        {isAdmin && <p>{t("admin")}</p>}
        <p className="font-medium text-fg">{!data.collecting ? t("alreadyOff", values) : readOnly ? null : t("start")}</p>
      </div>
      {/* 답만 잃고 서버는 적었으면 못 저장했다는 말을 남기지 않는다 */}
      {error && !seen && <p role="alert" className="mt-3 text-xs text-danger">{error}</p>}
      <div className="mt-4 flex flex-wrap items-center justify-end gap-2">
        <Button variant="ghost" className="mr-auto" aria-expanded={full} onClick={() => setFull(!full)}>{t(full ? "showSummary" : "showFull")}</Button>
        {readOnly ? (
          <Button variant="outline" onClick={onClose}>{t("close")}</Button>
        ) : (
          <>
            {canTurnOff && <Button variant="outline" aria-disabled={saving || undefined} onClick={() => void answer(true)}>{t("turnOff")}</Button>}
            <Button aria-disabled={saving || undefined} onClick={() => void answer(false)}>{t("ok")}</Button>
          </>
        )}
      </div>
    </Dialog>
  );
}
