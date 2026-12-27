"use client";

/**
 * RSI 관리자 화면의 공용 조각 — 신뢰할 수 없는 글, 조회 상태(로딩·오류·없음), 이름표와 숫자 형식, 사유 대화상자.
 */
import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { useLocale, useTranslations } from "next-intl";
import { useQueryClient, type UseQueryResult } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import { Button, Dialog, StatusBadge, Textarea, type StatusTone } from "@/components/ui/primitives";
import { RetryButton } from "@/components/ui/retry-button";
import { toBcp47 } from "@/i18n/config";
import { CLIENT_TIMING } from "@/lib/config";
import { formatFull } from "@/lib/date-format";
import { DeadlineError } from "@/lib/deadline";
import { useErrorText } from "@/lib/error-text";
import { notify } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { reread, useDecide, useRereadOnOpen, type DecisionTarget } from "./deciding";
import { RSI_GATE_CONDITIONS, RSI_REASON_MAX, rsiRefusalCode, type RsiConfig, type RsiObserved, type RsiScope } from "@/lib/rsi-admin";

/* ── 신뢰할 수 없는 글 ───────────────────────────────────── */

/**
 * 눈에 보이지 않거나, 글의 방향을 바꾸거나, 보통 공백처럼 보이는 글자(줄바꿈·탭·보통 공백 제외) — 승인자가 본 글과 프롬프트에 들어가는 글이
 * 달라지지 않게 드러낸다. 제어·서식 글자, 이형 선택자와 채움 글자(Default_Ignorable), 특수 공백과 줄 구분자, 빈 점자(U+2800).
 * 글자판이 이모지에 붙이는 U+FE0F(그림 바로 뒤, 글쇠 이모지의 숫자 뒤)만 뺀다.
 */
const HIDDEN_CHARS = /((?![\n\r\t ]|(?<=\p{Extended_Pictographic})\uFE0F|(?<=[\d#*])\uFE0F\u20E3)[\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\p{Z}\u2800])/gu;

const codePoint = (ch: string): string => `U+${ch.codePointAt(0)!.toString(16).toUpperCase().padStart(4, "0")}`;

/** 지침·루브릭·사유·범위 id 를 글자 그대로 그린다 — HTML·마크다운·링크로 바꾸지 않는다 */
export function UntrustedText({ text, className }: { text: string | null | undefined; className?: string }) {
  return (
    <span dir="auto" className={cn("whitespace-pre-wrap break-words", className)}>
      {(text ?? "").split(HIDDEN_CHARS).map((part, i) =>
        i % 2 === 1 ? <mark key={i} data-hidden-char="" className="rounded bg-warn-soft px-1 font-mono text-[0.85em] text-warn">{codePoint(part)}</mark> : part,
      )}
    </span>
  );
}

/* ── 조회 상태 ───────────────────────────────────────────── */

export function RsiEmpty({ title, hint }: { title: string; hint?: string }) {
  return (
    <div className="rounded-lg border border-dashed border-border px-4 py-10 text-center">
      <p className="text-sm text-fg-2">{title}</p>
      {hint && <p className="mt-1 text-xs text-muted">{hint}</p>}
    </div>
  );
}

export function RsiLoading() {
  const t = useTranslations("adminRsi.state");
  return (
    <p role="status" className="flex items-center justify-center gap-2 py-10 text-sm text-muted">
      <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> {t("loading")}
    </p>
  );
}

/** 조회 하나의 상태를 그린다. 경로가 없는 서버(null)는 오류가 아니라 빈 상태다. 다시 읽기에 실패하면 앞서 읽은 것을 남기고 알린다 */
export function RsiQuery<T>({ query, missing, children }: {
  query: UseQueryResult<T | null>;
  /** null 일 때의 안내 — 없으면 "이 서버에는 아직 없음" */
  missing?: ReactNode;
  children: (data: T) => ReactNode;
}) {
  const t = useTranslations("adminRsi.state");
  const errorText = useErrorText();
  if (query.isPending) return <RsiLoading />;
  const failure = query.isError && (
    <div role="alert" className="flex flex-wrap items-center gap-3 rounded-lg bg-danger-soft px-4 py-3 text-sm text-danger">
      <span className="min-w-0 break-words">{errorText(query.error, t("loadError")) || t("loadError")}</span>
      <RetryButton size="sm" variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>{t("retry")}</RetryButton>
    </div>
  );
  if (query.data === undefined) return <>{failure}</>;
  if (query.data === null) return <>{missing ?? <RsiEmpty title={t("unavailable")} hint={t("unavailableHint")} />}</>;
  return <>{failure}{children(query.data)}</>;
}

/* ── 이름표와 숫자 ───────────────────────────────────────── */

const PERCENT = 100;
const CONDITION_IDS: readonly string[] = RSI_GATE_CONDITIONS;
/** 서버 코드 → 문구 키. 단계 이름의 `:` 은 키에 쓰지 않는다 */
/** `<코드>:<필드>` 로 오는 이유 */
const FIELD_REASONS: readonly string[] = ["mismatch", "schema"];
/** 비평이 물린 이유 앞에 붙는다 */
const CRITIC = "critic";
const keyOf = (value: string): string => value.replace(/:/g, "_");

/** 이름표·형식 — 모르는 코드는 코드 그대로 보이고(서버가 먼저 늘어날 수 있다), 없는 값은 "—" 다 */
export function useRsiFormat() {
  const t = useTranslations("adminRsi");
  const locale = toBcp47(useLocale());
  const num = (v: number, digits = 0, extra: Intl.NumberFormatOptions = {}) => v.toLocaleString(locale, { maximumFractionDigits: digits, ...extra });
  const or = (v: number | null | undefined, format: (n: number) => string) => (typeof v === "number" && Number.isFinite(v) ? format(v) : "—");
  const signed: Intl.NumberFormatOptions = { signDisplay: "exceptZero" };

  const label = (group: string, value: string | null | undefined): string => {
    if (!value) return "—";
    const key = `${group}.${keyOf(value)}`;
    return /^\w+$/.test(keyOf(value)) && t.has(key) ? t(key) : value;
  };
  /** 거부·게이트 이유 — `봉인:코드` 처럼 조건이 앞에 붙은 것과 `mismatch:<필드>`·`schema:<필드>` 를 푼다 */
  const reason = (code: string | null | undefined): string => {
    if (!code) return "—";
    const [head, ...rest] = code.split(":");
    if (CONDITION_IDS.includes(head) && rest.length > 0) return `${label("conditions", head)}: ${reason(rest.join(":"))}`;
    if (head === CRITIC && rest.length > 0) return `${label("rejectionStages", CRITIC)}: ${reason(rest.join(":"))}`;
    if (FIELD_REASONS.includes(head) && rest.length > 0) return t(`reasons.${head}`, { field: rest.join(":") });
    // 이슈 초안은 어느 필드인지 없이 `schema` 만 준다
    if (code === "schema") return t("reasons.answer_schema");
    return label("reasons", code);
  };

  const int = (v: number | null | undefined) => or(v, (n) => num(n));
  /** 증가율 — +4% */
  const change = (v: number | null | undefined) => or(v, (n) => `${num(n * PERCENT, 1, signed)}%`);
  /** 비율의 차이 — +9%p */
  const points = (v: number | null | undefined) => or(v, (n) => t("points", { value: num(n * PERCENT, 1, signed) }));

  return {
    t, label, reason, int, change, points,
    dec: (v: number | null | undefined, digits = 2) => or(v, (n) => num(n, digits)),
    tokens: (v: number | null | undefined) => or(v, (n) => num(n, 1, { notation: "compact" })),
    pct: (v: number | null | undefined) => or(v, (n) => `${num(n * PERCENT, 1)}%`),
    date: (at: string | null | undefined) => (at ? formatFull(at, locale) || "—" : "—"),
    /** 카나리가 자동으로 내리거나 멈추는 기준 — 서버가 준 것만 적는다 */
    canaryLimits: (l: NonNullable<RsiConfig["canary_limits"]>) => [
      t("canary.limits", { success: points(-l.success_drop), denial: points(l.denial_rise), samples: int(l.min_samples) }),
      ...(typeof l.min_standard_errors === "number" ? [t("canary.limitErrors", { times: num(l.min_standard_errors, 1) })] : []),
      ...(typeof l.tokens_rise === "number" ? [t("canary.limitTokens", { tokens: change(l.tokens_rise) })] : []),
      ...(typeof l.safety_demote_users === "number" ? [t("canary.limitSafety", { users: int(l.safety_demote_users) })] : []),
    ].join(" "),
    /** 자동으로 바꾼 기록은 `system:…` 이다 */
    actor: (by: string | null | undefined) => (by?.startsWith("system:") ? t("actorSystem") : by || "—"),
  };
}

const STATUS_TONE: Record<string, StatusTone> = {
  gated: "accent", canary: "warning", active: "success", approved: "success", demoted: "danger", rejected: "danger",
};
const VERDICT_TONE: Record<string, StatusTone> = { pass: "success", review: "warning", hold: "neutral", reject: "danger", fail: "danger" };

export function CandidateStatusBadge({ status }: { status: string }) {
  const { label } = useRsiFormat();
  return <StatusBadge tone={STATUS_TONE[status] ?? "neutral"} label={label("statuses", status)} />;
}
/** 일시 중지 — 단계 이름만 보면 적용 중인 것으로 읽히므로 그 옆에 붙인다 */
export function PausedBadge({ at }: { at: string | null | undefined }) {
  const { t } = useRsiFormat();
  return at ? <StatusBadge tone="danger" label={t("paused.badge")} /> : null;
}
/** 관리자가 직접 쓴 것과 그것끼리 모델이 합친 것 — 근거가 되는 신호가 없으니 사이클이 낸 것과 섞여 보이지 않게 한다 */
export function OriginBadge({ origin }: { origin: string | null | undefined }) {
  const { t } = useRsiFormat();
  return origin === "manual" || origin === "merged_manual" ? <StatusBadge tone="neutral" label={t(origin === "manual" ? "write.badge" : "write.badgeMerged")} /> : null;
}
/** 직접 쓴 것의 증거 자리에 적는 글 — 신호가 없는 까닭. 사이클이 낸 것이면 null */
export function useNoEvidenceText(): (origin: string | null | undefined) => string | null {
  const { t } = useRsiFormat();
  return (origin) => (origin === "manual" ? t("write.noEvidence") : origin === "merged_manual" ? t("write.mergedNoEvidence") : null);
}
/** 게이트 판정과 조건별 결과 */
export function VerdictBadge({ value, group }: { value: string; group: "verdicts" | "results" }) {
  const { label } = useRsiFormat();
  return <StatusBadge tone={VERDICT_TONE[value] ?? "neutral"} label={label(group, value)} />;
}
export function ScopeLabel({ scope }: { scope: RsiScope }) {
  const { label } = useRsiFormat();
  return (
    <span className="text-xs">
      <span className="text-muted">{label("scopeTypes", scope.type)}</span> <UntrustedText text={scope.id} className="font-mono text-fg" />
    </span>
  );
}

/** 이름 — 값 한 줄 */
export function RsiFact({ name, children }: { name: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5 border-b border-border py-2 last:border-b-0">
      <dt className="text-xs text-muted">{name}</dt>
      <dd className="min-w-0 break-words text-sm text-fg">{children}</dd>
    </div>
  );
}

/** 자동으로 바꾼 것은 "자동", 아니면 계정 id */
export function Actor({ by }: { by: string | null | undefined }) {
  const { actor } = useRsiFormat();
  return <UntrustedText text={actor(by)} />;
}

/** 거절된 까닭 가운데 다른 자리에 이미 글이 있는 것 */
const REFUSED_KEYS: Record<string, string> = {
  changed: "actions.changed", kill_switch_engaged: "actions.stoppedMeanwhile",
  cycle_disabled: "cycleBlocked.disabled", cycle_switched_off: "cycleBlocked.switched_off", cycle_same_model_critic: "cycleBlocked.same_model_critic",
};

/** 실패한 요청의 까닭 — 서버의 코드를 화면의 말로 푼다. 코드가 없거나 모르는 코드면 서버의 문장 그대로다 */
export function useRefusalText(): (e: unknown) => string {
  const { t } = useRsiFormat();
  const errorText = useErrorText();
  return (e) => {
    const code = rsiRefusalCode(e);
    const key = code && [REFUSED_KEYS[code], `refused.${code}`, `blocked.${code}`].find((k) => k && t.has(k));
    return key ? t(key) : errorText(e, t("dialog.failed")) || t("dialog.failed");
  };
}

/** 단계를 바꾼 까닭 — 감시가 바꾼 것은 코드와 그때의 수치로 화면의 말로 적는다. 사람이 바꿨거나 수치가 없는 기록이면 `children` */
export function StageCause({ by, reasons = [], observed, children }: { by: string | null; reasons?: string[]; observed?: RsiObserved | null; children: ReactNode }) {
  const { t, reason, int, pct, tokens } = useRsiFormat();
  if (!by?.startsWith("system:") || !observed || reasons.length === 0 || reasons.some((code) => reason(code) === code)) return <>{children}</>;
  const { baseline: base } = observed;
  const numbers: Record<string, string> = {
    safety_event: t("paused.eventsValue", { events: int(observed.safety_events), users: int(observed.safety_users) }),
    success_drop: `${pct(base?.success_rate)} → ${pct(observed.success_rate)}`,
    denial_rise: `${pct(base?.denial_rate)} → ${pct(observed.denial_rate)}`,
    tokens_rise: `${tokens(base?.median_tokens)} → ${tokens(observed.median_tokens)}`,
  };
  return (
    <span data-testid="rsi-stage-cause">
      {reasons.map((code) => <span key={code} className="block">{reason(code)}{numbers[code] && ` (${numbers[code]})`}</span>)}
      <span className="block text-muted">{t("canary.samples")} {int(observed.samples)}</span>
    </span>
  );
}

export function ReasonList({ codes }: { codes: string[] }) {
  const { reason } = useRsiFormat();
  if (codes.length === 0) return null;
  return <ul className="mt-1 list-disc space-y-0.5 pl-4 text-xs text-fg-2">{codes.map((code) => <li key={code}><UntrustedText text={reason(code)} /></li>)}</ul>;
}

/* ── 사유 대화상자 ───────────────────────────────────────── */

/**
 * 확인과 사유를 한 번에 받는다 — 사유가 없으면 실행할 수 없다. 실패하면 적은 사유를 남긴 채 이유를 보인다.
 * 열 때 그리고 닫을 때 지운다(부르는 쪽이 조건부로 렌더).
 * 보내는 동안 칸과 단추를 끄지 않는다 — 초점이 있던 것을 끄면 초점이 창 밖으로 떨어져 Tab 가두기와 Escape 가 풀린다.
 * 답이 `waitMs` 안에 없으면 닫을 수 있게 한다. 요청은 끊지 않는다: 서버에서 이미 처리됐을 수 있어 다시 보내게 하지 않고, 늦은 답은 `onConfirm` 이 마저 알린다.
 * 그래서 `onConfirm` 은 그사이 새로 연 창을 닫지 않아야 한다.
 */
export function ReasonDialog({ target, title, description, confirmLabel, danger = false, waitMs = CLIENT_TIMING.RSI_DECISION_WAIT_MS, onClose, onConfirm }: {
  /** 무엇을 정하는가 — 답이 올 때까지 같은 것의 단추(`DecideButton`)를 막는다 */
  target: DecisionTarget;
  title: string;
  description: ReactNode;
  confirmLabel: string;
  danger?: boolean;
  waitMs?: number;
  onClose: () => void;
  onConfirm: (reason: string) => Promise<void>;
}) {
  const t = useTranslations("adminRsi.dialog");
  const refusal = useRefusalText();
  const id = useId();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [late, setLate] = useState(false);
  const client = useQueryClient();
  const trimmed = reason.trim();
  const send = useDecide(target, onConfirm);
  const sending = useRef(false);
  /** 창이 아직 있는가 — 닫았거나 화면을 떠났으면 답을 창에 보일 수 없다 */
  const here = useRef(true);
  useEffect(() => {
    here.current = true;
    return () => { here.current = false; };
  }, []);
  useRereadOnOpen();
  const close = () => {
    if (busy && !late) return;
    if (late) reread(client);
    onClose();
  };

  useEffect(() => {
    if (!busy) return;
    const timer = setTimeout(() => setLate(true), waitMs);
    return () => clearTimeout(timer);
  }, [busy, waitMs]);

  const submit = async () => {
    // 상태가 다시 그려지기 전의 두 번째 Enter 는 `busy` 를 아직 모른다
    if (!trimmed || sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      await send(trimmed);
    } catch (e) {
      const unknown = e instanceof DeadlineError;
      const why = unknown ? t("unknown") : refusal(e);
      setError(why);
      // 조용히 사라지면 된 줄 안다
      if (!here.current) notify({ tone: "error", message: `${confirmLabel}: ${why}` });
      if (unknown || !here.current) reread(client);
    } finally {
      sending.current = false;
      setLate(false);
      setBusy(false);
    }
  };

  return (
    // 확인할 글과 경고가 함께 들어가면 낮은 화면을 넘는다 — 단추까지 닿게 창 안에서 굴린다
    <Dialog open onClose={close} title={title} describedBy={`${id}-about`} className="max-h-[calc(100dvh-2rem)] overflow-y-auto">
      <form onSubmit={(e) => { e.preventDefault(); void submit(); }}>
        <div id={`${id}-about`} className="space-y-2 text-sm leading-relaxed text-fg-2">{description}</div>
        <label htmlFor={id} className="mt-4 block text-xs font-medium text-fg">{t("reason")}</label>
        <Textarea id={id} className="mt-1.5" rows={3} required maxLength={RSI_REASON_MAX} value={reason} readOnly={busy} aria-describedby={`${id}-hint`}
          placeholder={t("reasonPlaceholder")} onChange={(e) => setReason(e.target.value)} />
        <p id={`${id}-hint`} className="mt-1 text-xs text-muted">{t("reasonHint")}</p>
        {error && <p role="alert" className="mt-3 break-words text-sm text-danger">{error}</p>}
        {late && <p role="alert" className="mt-3 break-words text-sm text-warn">{t("late")}</p>}
        <div className="mt-5 flex flex-wrap justify-end gap-2">
          <Button type="button" variant="outline" aria-disabled={(busy && !late) || undefined} onClick={close} className="pointer-coarse:h-11">{t(late ? "close" : "cancel")}</Button>
          <Button type="submit" variant={danger ? "danger" : "default"} disabled={!trimmed} aria-disabled={busy || undefined} className="pointer-coarse:h-11">
            {busy && <Loader2 className="h-4 w-4 animate-spin" aria-hidden />} {confirmLabel}
          </Button>
        </div>
      </form>
    </Dialog>
  );
}
