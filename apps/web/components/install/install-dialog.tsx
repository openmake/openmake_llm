"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Dialog } from "@/components/ui/primitives";
import { InstallFlow, type InstallFlowProps } from "./install-flow";

type FlowProps = Pick<InstallFlowProps, "target" | "planId" | "plan" | "initialAddress" | "onPlan" | "onApplied">;

const flowKey = ({ plan, planId, target }: FlowProps) => plan?.id ?? planId ?? (target ? JSON.stringify(target) : "address");

/** 설치 대화상자 — 닫으면 처음부터 다시 시작한다. 적용하는 동안에는 닫히지 않는다 */
export function InstallDialog({ open, onClose, ...flow }: FlowProps & { open: boolean; onClose: () => void }) {
  const t = useTranslations("install");
  const [busy, setBusy] = useState(false);
  return (
    <Dialog
      open={open}
      onClose={() => {
        if (!busy) onClose();
      }}
      title={t("title")}
      className="max-h-[90dvh] max-w-2xl overflow-y-auto [--install-inset:1.25rem]"
    >
      {/* 열린 채 다른 항목으로 바뀌면 앞 항목에서 고른 것이 남지 않게 새로 시작한다 */}
      <InstallFlow key={flowKey(flow)} {...flow} onBusy={setBusy} onClose={onClose} />
    </Dialog>
  );
}
