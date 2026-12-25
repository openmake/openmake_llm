"use client";

/**
 * RSI 화면의 키보드·낭독기 자리 — 결정하거나 거르면 초점이 있던 것이 사라지고, 목록이 바뀐 것은 보이기만 한다.
 */
import { Component, createElement, createRef, useState, type HTMLAttributes, type ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { useTranslations } from "next-intl";

/** 초점이 있던 것이 사라지거나 꺼졌는가 — 처음부터 초점이 없었으면(body) 아니다 */
const lost = (at: Element): boolean => !at.isConnected || at.matches(":disabled");

/** 지금 초점을 가진 것이 없는가 */
export const focusIsNowhere = (): boolean => {
  const now = document.activeElement;
  return !now || now === document.body || lost(now);
};

interface FocusKeeperProps { as: "h2" | "section"; label?: string; className?: string; /** 나타날 때 초점이 아무 데도 없으면 받는다 */ onMount?: boolean; children: ReactNode }

/**
 * 초점이 있던 것이 사라지거나 꺼지면 대신 받는 자리 — 상세의 제목과 목록. 없으면 초점이 문서 맨 앞으로 떨어진다.
 * 초점 없이 읽던 화면에서는 옮기지 않는다: 낭독기의 자리가 끌려간다.
 * 사라지기 직전의 초점은 getSnapshotBeforeUpdate 로만 읽을 수 있어 클래스다(focus·blur 는 창이 뒤에 있으면 오지 않는다).
 */
export class FocusKeeper extends Component<FocusKeeperProps> {
  private readonly self = createRef<HTMLElement>();
  private readonly take = () => { this.self.current?.focus({ preventScroll: true }); };
  /** 창이 닫히면 창이 누른 단추로 초점을 돌려준다 — 그 단추도 그사이 사라졌거나 꺼졌을 때만 받는다 */
  private readonly takeIfNowhere = () => { if (focusIsNowhere()) this.take(); };
  componentDidMount() { if (this.props.onMount) this.takeIfNowhere(); }
  getSnapshotBeforeUpdate(): Element | null { return document.activeElement; }
  componentDidUpdate(_: unknown, __: unknown, at: Element | null) {
    if (!at || !lost(at)) return;
    if (at.closest('[role="dialog"]')) setTimeout(this.takeIfNowhere, 0); else this.take();
  }
  render() {
    const { as, label, className, children } = this.props;
    return createElement<HTMLAttributes<HTMLElement>, HTMLElement>(as, { ref: this.self, tabIndex: -1, "aria-label": label, className }, children);
  }
}

/**
 * 거르기를 바꾼 뒤 몇 개가 남았는지 낭독기에 알린다. 처음 열 때는 알리지 않는다. 읽지 못했으면 오류가 대신 알린다.
 * 바꾼 뒤 처음 읽는 동안만 비운다 — 그래야 수가 앞과 같아도 읽고, 뒤에서 되풀이해 읽는 동안에는 되풀이해 알리지 않는다.
 */
export function FilteredCount<T>({ filter, query, count }: { filter: string; query: UseQueryResult<T | null>; count: (data: T) => number }) {
  const t = useTranslations("commandPalette");
  const { data, isFetching, isError } = query;
  const [seen, setSeen] = useState<{ filter: string; stage: "opened" | "reading" | "read" }>({ filter, stage: "opened" });
  if (seen.filter !== filter) setSeen({ filter, stage: "reading" });
  else if (seen.stage === "reading" && !isFetching) setSeen({ filter, stage: "read" });
  return <p role="status" className="sr-only">{seen.stage === "read" && data && !isError ? t("resultCount", { count: count(data) }) : ""}</p>;
}
