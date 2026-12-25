"use client";

/**
 * 마지막으로 확인한 뒤 자동으로 일어난 일 — 강등·일시 중지·만료일을 미룸·근거를 잃음과, 곧 만료될 지침.
 * 알림 채널이 콘솔뿐인 서버에서는 관리자가 이 일을 아는 자리가 여기다. 확인을 누를 때까지 남는다.
 */
import Link from "next/link";
import { BellRing } from "lucide-react";
import { Button } from "@/components/ui/primitives";
import { useRsiEvents } from "@/lib/rsi-events";
import { candidateHref } from "./candidate-queue";
import { UntrustedText, useRsiFormat } from "./rsi-ui";

export function UnseenEvents() {
  const { t, label, reason, date } = useRsiFormat();
  const { data, confirm } = useRsiEvents();
  if (!data || data.unread === 0) return null;
  const more = data.unread - data.events.length - data.expiring.length;
  const guidance = (id: string) => <Link href={candidateHref(id)} className="font-medium text-accent hover:underline">{t("events.guidance", { id })}</Link>;
  return (
    <section aria-labelledby="rsi-events-title" data-testid="rsi-events" className="rounded-lg border border-warn/40 bg-warn-soft px-4 py-3 text-sm text-fg">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <BellRing className="h-4 w-4 shrink-0 text-warn" aria-hidden />
        <h2 id="rsi-events-title" className="min-w-0 flex-1 font-medium">{t("events.title", { count: data.unread })}</h2>
        <Button variant="outline" size="sm" className="pointer-coarse:h-11" onClick={confirm}>{t("events.confirm")}</Button>
      </div>
      <ul className="mt-2 space-y-1.5 text-xs">
        {data.expiring.map((p) => (
          <li key={`expiring-${p.candidate_id}`} className="flex flex-wrap gap-x-2">
            {guidance(p.candidate_id)}<span className="text-muted">{label("steps", p.step)}</span><span>{t("events.expiring", { date: date(p.expires_at) })}</span>
          </li>
        ))}
        {data.events.map((e, i) => (
          <li key={i} className="flex flex-wrap gap-x-2">
            <span className="whitespace-nowrap text-muted">{date(e.at)}</span>{guidance(e.candidate_id)}
            {e.step && <span className="text-muted">{label("steps", e.step)}</span>}
            <UntrustedText text={label("events.kinds", e.kind)} />{e.reasons.length > 0 && <UntrustedText className="text-muted" text={e.reasons.map(reason).join(", ")} />}
          </li>
        ))}
      </ul>
      {more > 0 && (
        <p className="mt-2 text-xs text-muted">{t("events.more", { count: more })} <Link href="/admin/rsi?view=metrics" className="text-accent hover:underline">{t("events.openMetrics")}</Link></p>
      )}
    </section>
  );
}
