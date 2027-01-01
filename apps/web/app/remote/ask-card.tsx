"use client";

/** 물음 — 폰에서 답하는 것 하나, PC 에서만 답하는 것, 끝난 것의 결과 */
import { useTranslations } from "next-intl";
import { useEffect } from "react";
import type { Card, Link, Note, State } from "./link";

/** 글 앞의 `+`·`-` 는 PC 가 이미 적었다. 색만 입힌다 */
const MARKS = new Set(["add", "remove", "skip"]);

/**
 * 허락할 것. 칸을 하나도 접거나 자르지 않고 모두 그리고, 단추는 맨 아래에 둔다.
 * 그린 것이 화면에 나간 뒤(두 번째 그리기 차례)에야 그렸다고 알린다. 보이지 않는 창에서는 그 차례가 오지 않는다.
 */
export function AskCard({ card, more, link }: { card: Card; more: number; link: Link }) {
  const t = useTranslations("remote");
  const { ask, shown, step } = card;
  useEffect(() => {
    let at = requestAnimationFrame(() => {
      at = requestAnimationFrame(() => void link.drawn(ask));
    });
    return () => cancelAnimationFrame(at);
  }, [ask, link]);

  const { command, detail } = shown;
  const hint = {
    drawing: t("lockWait"), armed: t("lockWait"), open: card.isMissed ? t("missed") : t("lockNote"), checking: t("checking"),
    sent: t("sent"), refused: t("refusedAsk"), unsure: t("unsureAsk"),
  }[step];
  return (
    <section className="ask" aria-label={t("askCap")}>
      <div className="cap">{t("askCap")}</div>
      <h2>{shown.title}</h2>
      {shown.body && <p>{shown.body}</p>}
      {command && (
        <>
          {command.notes.map((n, i) => <p key={i} className="warn">{n}</p>)}
          <pre>{command.text}</pre>
          <dl>
            {command.skill !== null && <><dt>{t("skill")}</dt><dd>{command.skill}</dd></>}
            <dt>{t("folder")}</dt><dd className="mono">{command.folder}</dd>
            <dt>{command.sandbox ? t("sandboxOn") : t("sandboxOff")}</dt><dd>{command.sandboxNote}</dd>
          </dl>
        </>
      )}
      {detail && (
        <>
          {detail.notes.map((n, i) => <p key={i} className="warn">{n}</p>)}
          {detail.lines.map((l, i) => <p key={i} className="mono">{l}</p>)}
          {detail.blocks.length > 0 && (
            <div className="diff">
              {detail.blocks.map((b, i) => <div key={i} className={MARKS.has(b.mark) ? b.mark : undefined}>{b.text}</div>)}
            </div>
          )}
        </>
      )}
      {step !== "refused" && step !== "unsure" && (
        <div className="btns">
          <button type="button" className="btn danger disabled:opacity-45" disabled={step !== "open"} onClick={() => void link.deny()}>{t("reject")}</button>
          <button type="button" className="btn pri disabled:opacity-45" disabled={step !== "open"} onClick={() => void link.approve()}>{t("allow")}</button>
        </div>
      )}
      <p className="hint" role="status">{hint}</p>
      {more > 0 && <p className="hint">{t("more", { n: more })}</p>}
    </section>
  );
}

export function NoteCard({ note }: { note: Note }) {
  const t = useTranslations("remote");
  return (
    <section className="ask" role="status">
      <h2>{t(note.how === "allowed" && note.isCommand ? "note.allowedCommand" : `note.${note.how}`)}</h2>
      <p>{note.title}</p>
    </section>
  );
}

export function DeskOnly({ state }: { state: Extract<State, { at: "open" }> }) {
  const t = useTranslations("remote");
  const asks = state.now?.deskOnly ?? [];
  const untold = state.now?.untold ?? 0;
  if (asks.length + untold + state.unreadable === 0) return null;
  return (
    <section className="pconly">
      <h2>{t("pcOnlyT")}</h2>
      <p>{t("pcOnlyP")}</p>
      {asks.map((a) => <pre key={a.id}>{a.title}</pre>)}
      {untold > 0 && <p>{t("untold", { n: untold })}</p>}
      {state.unreadable > 0 && <p>{t("unreadable", { n: state.unreadable })}</p>}
    </section>
  );
}
