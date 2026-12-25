"use client";

/** 예약(반복 트리거) 패널 (Phase 3-A) — 목록 화면의 "예약" 탭. */
import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { CalendarClock, Play, Plus, Trash2 } from "lucide-react";
import type { ApiSuccess } from "@openmake/shared-types";
import { Button, Card } from "@/components/ui/primitives";
import { ApiClient } from "@/lib/api-client";
import { useErrorText } from "@/lib/error-text";
import { notify } from "@/lib/toast";

interface ApiSchedule {
  id: string;
  goal: string;
  cron?: string | null;
  interval_seconds?: number | null;
  max_turns: number;
  enabled: boolean;
  next_run_at: string;
  last_run_at?: string | null;
  consecutive_failures: number;
  /** 연속 실패로 자동으로 꺼졌을 때의 사유(181) — 다시 켜면 서버가 지운다 */
  disabled_reason?: string | null;
}
type SchedulesResponse = ApiSuccess<{ schedules: ApiSchedule[]; total: number }>;

/** 간격 예약의 최소 간격(분) — 서버 최소 300초와 같다 */
const MIN_INTERVAL_MINUTES = 5;
const DEFAULT_CRON = "0 8 * * *";
const DEFAULT_INTERVAL_MINUTES = 60;

export function SchedulesPanel() {
  const t = useTranslations("agentTasks");
  const errorText = useErrorText();
  const [schedules, setSchedules] = useState<ApiSchedule[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [open, setOpen] = useState(false);
  const [goal, setGoal] = useState("");
  const [kind, setKind] = useState<"cron" | "interval">("cron");
  const [cron, setCron] = useState(DEFAULT_CRON);
  const [intervalMin, setIntervalMin] = useState(DEFAULT_INTERVAL_MINUTES);

  const load = useCallback(async () => {
    try {
      const r = await ApiClient.get<SchedulesResponse>("/api/agent-task-schedules");
      setSchedules(r?.data?.schedules ?? []);
    } catch {
      // 401·네트워크·플래그 OFF(404): 빈 목록 유지
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  async function run(id: string, fn: () => Promise<unknown>) {
    setBusy(id);
    try {
      await fn();
      await load();
    } catch (err) {
      notify({ tone: "error", message: t("processFailed", { message: errorText(err, t("error"))}) });
    } finally {
      setBusy(null);
    }
  }

  const create = () =>
    run("new", async () => {
      const body = kind === "cron" ? { goal, cron } : { goal, intervalSeconds: Math.max(MIN_INTERVAL_MINUTES, intervalMin) * 60 };
      await ApiClient.post("/api/agent-task-schedules", body);
      setGoal("");
      setOpen(false);
    });
  const toggle = (s: ApiSchedule) => run(s.id, () => ApiClient.patch(`/api/agent-task-schedules/${s.id}`, { enabled: !s.enabled }));
  const runNow = (s: ApiSchedule) => run(s.id, () => ApiClient.post(`/api/agent-task-schedules/${s.id}/run`, {}));
  const remove = (s: ApiSchedule) => run(s.id, () => ApiClient.del(`/api/agent-task-schedules/${s.id}`));

  const timingLabel = (s: ApiSchedule) =>
    s.cron ? s.cron : s.interval_seconds ? t("schedules.everyMinutes", { min: Math.round(s.interval_seconds / 60) }) : "—";

  return (
    <Card className="p-4">
      <div className="mb-3 flex items-center justify-between gap-2">
        <h2 className="flex items-center gap-1.5 text-sm font-semibold text-fg">
          <CalendarClock className="h-4 w-4 text-accent" aria-hidden /> {t("schedules.title")}
        </h2>
        <Button size="sm" variant="outline" onClick={() => setOpen((v) => !v)} aria-expanded={open}>
          <Plus className="h-3.5 w-3.5" /> {t("schedules.create")}
        </Button>
      </div>

      {open && (
        <div className="mb-3 space-y-2 rounded-md border border-border bg-surface-2 p-3">
          <textarea
            value={goal}
            onChange={(e) => setGoal(e.target.value)}
            placeholder={t("schedules.goalPlaceholder")}
            aria-label={t("schedules.goalPlaceholder")}
            rows={2}
            className="w-full resize-y rounded-md border border-border-strong bg-surface p-2 text-sm text-fg"
          />
          <div className="flex flex-wrap items-center gap-2">
            <select
              value={kind}
              onChange={(e) => setKind(e.target.value as "cron" | "interval")}
              className="h-8 rounded-md border border-border-strong bg-surface px-2 text-xs text-fg"
            >
              <option value="cron">{t("schedules.cron")}</option>
              <option value="interval">{t("schedules.interval")}</option>
            </select>
            {kind === "cron" ? (
              <input
                value={cron}
                onChange={(e) => setCron(e.target.value)}
                placeholder={DEFAULT_CRON}
                aria-label={t("schedules.cron")}
                className="h-8 min-w-40 flex-1 rounded-md border border-border-strong bg-surface px-2 font-mono text-xs text-fg"
              />
            ) : (
              <label className="flex items-center gap-1.5 text-xs text-muted">
                <input
                  type="number"
                  min={MIN_INTERVAL_MINUTES}
                  value={intervalMin}
                  onChange={(e) => setIntervalMin(Math.max(MIN_INTERVAL_MINUTES, Number(e.target.value) || MIN_INTERVAL_MINUTES))}
                  className="h-8 w-20 rounded-md border border-border-strong bg-surface px-2 text-xs text-fg"
                />
                {t("schedules.minutes")}
              </label>
            )}
            <Button size="sm" disabled={busy === "new" || !goal.trim()} onClick={create}>
              {t("schedules.add")}
            </Button>
          </div>
          <p className="text-xs text-muted">{t("schedules.cronHint")}</p>
        </div>
      )}

      {schedules.length === 0 ? (
        <p className="text-xs text-muted">{t("schedules.empty")}</p>
      ) : (
        <ul className="space-y-2">
          {schedules.map((s) => (
            <li key={s.id} className="flex items-center justify-between gap-3 rounded-md border border-border bg-surface-2 p-2">
              <div className="min-w-0">
                <p className="line-clamp-2 whitespace-pre-line text-xs font-medium text-fg" title={s.goal}>{s.goal}</p>
                <p className="text-xs text-muted">
                  <span className="font-mono">{timingLabel(s)}</span>
                  {" · "}
                  {t("schedules.nextRun", { time: new Date(s.next_run_at).toLocaleString() })}
                  {!s.enabled && ` · ${t("schedules.disabled")}`}
                </p>
                {!s.enabled && s.disabled_reason && (
                  <p className="text-xs text-warn" role="status">
                    {t("schedules.autoDisabled", { reason: s.disabled_reason })}
                  </p>
                )}
              </div>
              <div className="flex shrink-0 gap-1">
                <Button size="sm" variant="outline" disabled={busy === s.id || !s.enabled} onClick={() => runNow(s)} title={t("schedules.runNow")} aria-label={t("schedules.runNow")}>
                  <Play className="h-3.5 w-3.5" />
                </Button>
                <Button size="sm" variant="outline" disabled={busy === s.id} onClick={() => toggle(s)}>
                  {s.enabled ? t("schedules.disable") : t("schedules.enable")}
                </Button>
                <Button size="sm" variant="outline" disabled={busy === s.id} onClick={() => remove(s)} title={t("schedules.delete")} aria-label={t("schedules.delete")}>
                  <Trash2 className="h-3.5 w-3.5" />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
