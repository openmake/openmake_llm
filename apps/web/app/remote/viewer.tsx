"use client";

/**
 * 폰 화면 — 승인된 시안 114 를 따른다. 상태는 link.ts 가 갖고, 여기는 그리기만 한다.
 * PC 에서 온 글은 모두 글자로만 넣는다(HTML 로 읽지 않는다).
 */
import { useTranslations } from "next-intl";
import { type ReactNode, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { REMOTE_ROUTE } from "@/lib/remote-route";
import { AskCard, DeskOnly, NoteCard } from "./ask-card";
import { type Deps, Link, type State } from "./link";
import { missing, passkey } from "./passkey";
import { dial } from "./relay";
import { store } from "./store";
import { NowCard, Turns } from "./talk-view";

const DEPS: Deps = { dial, store, passkey, missing, host: () => location.hostname };

/**
 * QR 의 글을 집는다. `<head>` 에서 이미 주소에서 떼어 두었고(lib/remote-route TAKE_QR), 그 뒤에 바뀐 주소면 여기서 읽고 지운다.
 * 주소는 기록에도 남지 않게 바꿔치기한다.
 */
function takeFragment(): string {
  const held = window as unknown as Record<string, string | undefined>;
  const said = location.hash.slice(1) || held[REMOTE_ROUTE.TAKEN] || "";
  delete held[REMOTE_ROUTE.TAKEN];
  if (location.hash) history.replaceState(null, "", location.pathname + location.search);
  return said;
}

export function RemoteViewer({ deps = DEPS }: { deps?: Deps }) {
  const [link] = useState(() => new Link(deps));
  const state = useSyncExternalStore(link.subscribe, link.get, link.get);
  const fragment = useRef("");

  useEffect(() => {
    const open = () => {
      const said = fragment.current;
      fragment.current = "";
      void link.open(said);
    };
    // 주소는 바로 지우고, 여는 것은 한 박자 늦춘다 — 개발 모드의 React 는 이 효과를 두 번 돌리는데, QR 은 한 번만 쓸 수 있다
    fragment.current = takeFragment() || fragment.current;
    const later = setTimeout(open, 0);
    const onHash = () => {
      fragment.current = takeFragment() || fragment.current;
      if (!fragment.current) return;
      clearTimeout(later); // 아직 열지 않았으면 이것이 여는 것이다. 뒤에 한 번 더 열면 이 짝짓기가 끊긴다
      open();
    };
    const onShow = () => {
      if (document.visibilityState === "visible") link.wake();
      else link.hide();
    };
    window.addEventListener("hashchange", onHash);
    document.addEventListener("visibilitychange", onShow);
    return () => {
      clearTimeout(later);
      window.removeEventListener("hashchange", onHash);
      document.removeEventListener("visibilitychange", onShow);
      link.close();
    };
  }, [link]);

  return (
    <>
      <Head state={state} />
      <main className="body">
        <Screen state={state} link={link} />
      </main>
    </>
  );
}

function Head({ state }: { state: State }) {
  const t = useTranslations("remote");
  const isOpen = state.at === "open";
  const [dot, said] = isOpen ? ["", t("linked")]
    : state.at === "locked" ? ["wait", t("locked")]
    : state.at === "joining" || state.at === "loading" || state.at === "pairing" ? ["wait", t("linking")]
    : ["off", t("unlinked")];
  return (
    <header className="head">
      <b>{(isOpen && state.talk?.title) || t("brand")}</b>
      <div className="pc" role="status">
        <span className={`dot ${dot}`} />
        <span>{said}</span>
      </div>
    </header>
  );
}

function Screen({ state, link }: { state: State; link: Link }) {
  const t = useTranslations("remote");
  switch (state.at) {
    case "loading":
      return <Big glyph="◌" title={t("loading")} />;
    case "joining":
      return <Big glyph="◌" title={t("joiningT")} text={t("joiningP")} />;
    case "unsupported":
      return <Big glyph="⊘" title={t(`${state.why}T`)} text={t(`${state.why}P`)} />;
    case "failed":
      return <Big glyph="⊘" title={t("failedT")} text={t(`failed.${state.why}`)} />;
    case "repair":
      return <Big glyph="⊘" title={t("repairT")} text={t(`repair.${state.why}`)} />;
    case "pairing":
      return <Pairing state={state} link={link} />;
    case "off":
      return (
        <>
          <Big glyph="⌀" title={t("offT")} text={t(`off.${state.why}`)}>
            <button type="button" className="btn pri" onClick={() => link.retry()}>{t("reconnect")}</button>
          </Big>
          {state.note && <NoteCard note={state.note} />}
        </>
      );
    case "locked":
      return (
        <>
          <Big glyph="◉" title={t("relockT")} text={t("relockP")}>
            <button type="button" className="btn pri disabled:bg-(--panel3)! disabled:text-(--tx3)!" disabled={state.step !== "ask"} onClick={() => void link.unlock()}>{t("relockOk")}</button>
            <p className="hint" role="status">
              {state.step === "checking" ? t("checking") : state.step === "sent" ? t("relockWait") : state.isMissed ? t("missed") : ""}
            </p>
          </Big>
        </>
      );
    case "open":
      if (state.isNew) {
        return (
          <Big glyph="✓" title={t("pairedT")} text={t("pairedP")}>
            <button type="button" className="btn pri" onClick={() => link.seen()}>{t("goNow")}</button>
          </Big>
        );
      }
      return (
        <>
          <NowCard state={state} onStop={() => link.stopWork()} />
          {state.card && <AskCard card={state.card} more={state.more} link={link} />}
          {state.note && <NoteCard note={state.note} />}
          <DeskOnly state={state} />
          {state.talk && <Turns talk={state.talk} />}
        </>
      );
  }
}

function Pairing({ state, link }: { state: Extract<State, { at: "pairing" }>; link: Link }) {
  const t = useTranslations("remote");
  return (
    <>
      <PairingStep state={state} link={link} />
      <p className="hint trust">{t("trust")}</p>
    </>
  );
}

function PairingStep({ state, link }: { state: Extract<State, { at: "pairing" }>; link: Link }) {
  const t = useTranslations("remote");
  switch (state.step) {
    case "joining":
      return <Big glyph="◌" title={t("pairingT")} text={t("pairingP")} />;
    case "digits":
      return (
        <Big glyph={null} title={t("digitsT")} text={t("digitsP")}>
          <p className="digits">{state.digits}</p>
        </Big>
      );
    case "enroll":
    case "enrolling":
      return (
        <Big glyph="◉" title={t("enrollT")} text={t("enrollP")}>
          <button type="button" className="btn pri disabled:bg-(--panel3)! disabled:text-(--tx3)!" disabled={state.step === "enrolling"} onClick={() => void link.enroll()}>{t("enrollOk")}</button>
          <p className="hint" role="status">{state.step === "enrolling" ? t("checking") : state.isMissed ? t("missed") : ""}</p>
        </Big>
      );
    case "saving":
      return <Big glyph="◌" title={t("savingT")} text={t("savingP")} />;
  }
}

function Big({ glyph, title, text, children }: { glyph: string | null; title: string; text?: string; children?: ReactNode }) {
  return (
    <section className="big">
      {glyph && <div className="glyph" aria-hidden="true">{glyph}</div>}
      <h1>{title}</h1>
      {text && <p>{text}</p>}
      {children}
    </section>
  );
}
