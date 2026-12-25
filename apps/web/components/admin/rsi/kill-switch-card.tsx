"use client";

/**
 * RSI 상태와 kill-switch — 어느 보기에서나 맨 위에 있다. 전환은 사유를 받고 감사 기록에 남는다.
 * 환경변수로 켜 둔 스위치는 화면에서 풀 수 없다(서버도 409).
 */
import { useState } from "react";
import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { OctagonX, ShieldCheck } from "lucide-react";
import { Button, Card, StatusBadge } from "@/components/ui/primitives";
import { RsiAdminApi, rsiKeys, type RsiConfig, type RsiKillSwitch } from "@/lib/rsi-admin";
import { notify } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { useRereadWhileDeciding } from "./deciding";
import { ReasonDialog, RsiQuery, useRsiFormat } from "./rsi-ui";

export function KillSwitchCard({ query, config }: { query: UseQueryResult<RsiKillSwitch | null>; config: RsiConfig | null | undefined }) {
  const { t } = useRsiFormat();
  return (
    <RsiQuery query={query} missing={<Card className="px-5 py-4 text-sm text-muted">{t("kill.unavailable")}</Card>}>
      {(state) => <KillSwitch state={state} config={config} />}
    </RsiQuery>
  );
}

function KillSwitch({ state, config }: { state: RsiKillSwitch; config: RsiConfig | null | undefined }) {
  const { t, date } = useRsiFormat();
  const client = useQueryClient();
  /** 대화상자를 연 순간의 방향 — 그사이 상태가 바뀌어도 확인한 것과 다른 일을 하지 않는다 */
  const [asking, setAsking] = useState<"engage" | "release" | null>(null);
  // 단추는 막지 않는다 — 급할 때 쓰는 것이라, 앞서 보낸 요청이 멎었으면 다시 보낼 수 있어야 한다(같은 값을 두 번 넣어도 결과가 같다)
  useRereadWhileDeciding(asking !== null);
  const forced = state.engaged && state.source === "env";
  const Icon = state.engaged ? OctagonX : ShieldCheck;
  const onOff = (on: boolean) => <StatusBadge tone={on ? "success" : "neutral"} label={t(on ? "on" : "off")} />;

  const change = async (reason: string) => {
    const engage = asking === "engage";
    await RsiAdminApi.setKillSwitch(engage, reason);
    setAsking((now) => (now === asking ? null : now));
    notify({ tone: "success", message: t(engage ? "kill.engaged" : "kill.released") });
    await client.invalidateQueries({ queryKey: rsiKeys.all });
  };

  return (
    <Card data-testid="rsi-kill-switch" className={cn("px-5 py-4", state.engaged && "border-danger")}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="min-w-0 flex-[1_1_18rem]">
          <h2 className="flex flex-wrap items-center gap-2 text-sm font-semibold text-fg">
            <Icon className={cn("h-4 w-4", state.engaged ? "text-danger" : "text-success")} aria-hidden />
            {t("kill.title")}
            <StatusBadge tone={state.engaged ? "danger" : "success"} label={t(state.engaged ? "kill.stateEngaged" : "kill.stateReleased")} />
          </h2>
          <p className="mt-1 text-[13px] leading-[1.45] text-muted">{t(state.engaged ? "kill.engagedHelp" : "kill.releasedHelp")}</p>
          {forced && <p className="mt-1 text-xs text-warn">{t("kill.forcedByEnv")}</p>}
          {state.source === "unavailable" && <p className="mt-1 text-xs text-warn">{t("kill.unreadable")}</p>}
          <div className="mt-3 flex flex-wrap items-center gap-x-5 gap-y-2 text-xs text-muted">
            {config && <span className="flex items-center gap-1.5">{t("kill.collection")} {onOff(config.enabled)}</span>}
            {config && <span className="flex items-center gap-1.5">{t("kill.injection")} {onOff(config.injection_enabled)}</span>}
            {state.updatedAt && <span>{t("kill.updatedAt", { time: date(state.updatedAt) })}</span>}
          </div>
        </div>
        <Button variant={state.engaged ? "outline" : "danger"} disabled={forced} onClick={() => setAsking(state.engaged ? "release" : "engage")} className="pointer-coarse:h-11">
          {t(state.engaged ? "kill.release" : "kill.engage")}
        </Button>
      </div>
      {asking && (
        <ReasonDialog
          target="kill-switch"
          title={t(`kill.${asking}Title`)}
          description={<p>{t(`kill.${asking}Confirm`)}</p>}
          confirmLabel={t(`kill.${asking}`)}
          danger={asking === "engage"}
          onClose={() => setAsking(null)}
          onConfirm={change}
        />
      )}
    </Card>
  );
}
