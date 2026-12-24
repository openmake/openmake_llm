"use client";

/** 계보 그래프의 자리 — 버전 사이의 간선을 주는 서버 경로가 아직 없다. 후보 하나의 출처는 후보 상세에 있다. */
import { RsiEmpty, useRsiFormat } from "./rsi-ui";

export function LineageView() {
  const { t } = useRsiFormat();
  return <RsiEmpty title={t("lineage.empty")} hint={t("lineage.hint")} />;
}
