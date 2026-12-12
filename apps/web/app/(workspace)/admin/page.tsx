"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useLocale, useTranslations } from "next-intl";
import Link from "next/link";
import { Shield, ArrowRight, Pencil, Trash2, Plus, X, Loader2 } from "lucide-react";
import { Table, proportional, type TableColumn } from "@astryxdesign/core/Table";
import {
  PageHeader,
  PageBody,
  Card,
  CardHeader,
  CardTitle,
  CardContent,
  Button,
  StatusBadge,
  StatusDot,
  useFocusTrap,
} from "@/components/ui/primitives";
import { cn } from "@/lib/utils";
import { isoOf, useDateFormat } from "@/lib/date-format";
import { ApiClient } from "@/lib/api-client";
import { AdminTabs } from "@/components/hub-tabs";
import { useEnabledWebAddons } from "@/addons/registry";
import { useErrorText } from "@/lib/error-text";
import { fillDailySlots, localDateString } from "@/lib/daily-slots";
import { formatTrendPercent, sparklinePoints, weekOverWeek } from "@/lib/kpi-trend";

/* type 별칭 — Astryx Table 의 행 타입(Record<string, unknown>)에 맞는다 */
type AdminUser = {
  id: string;
  email: string;
  name?: string;
  role: "admin" | "user" | "guest";
  is_active: boolean;
  created_at: string;
  last_login?: string | null;
};

type GuardianPending = {
  id: string;
  email: string;
  created_at: string;
};

/* ── 대시보드가 읽는 기존 지표 API(관리자 전용) ── */
/** GET /api/metrics/slo — SLO 평가(채팅 가용성·첫 토큰 p95 …). 표본이 모자라면 state='insufficient' */
type SloEvaluation = {
  sloId: string;
  windowHours: number;
  sliValue: number | null;
  state: "ok" | "warning" | "critical" | "insufficient";
  detail?: { p95Ms?: number | null };
};
/**
 * GET /api/metrics/analytics/daily-conversations — 서버 날짜별 메시지 수(메시지가 없는 날은 행이 없다).
 * queries 는 그날의 사용자 질문 수("오늘 요청" 카드와 같은 기준) — 이전 서버면 없다
 */
type DailyRow = { date: string; messages: number; queries?: number };
/** GET /api/admin/stats — today_queries_prev_week 는 지난주 같은 요일 0시~같은 시각의 요청 수(이전 서버면 없다) */
type AdminStatsPayload = { today_queries?: number; today_queries_prev_week?: number };
/** GET /api/metrics/analytics/model-usage — 모델별 assistant 응답 수 */
type ModelRow = { model: string; count: number };

/** 차트가 보는 기간(일) — 관리자 분석 화면의 2주 보기와 같은 창 */
const DASHBOARD_DAYS = 14;
/** 모델 비중은 상위 몇 개까지 */
const MODEL_SHARE_TOP = 5;
const SLO_TTFT = "chat_ttft_p95";
/**
 * 좁은 폭(Tailwind sm 아래) — 최근 가입 표는 가입일 · 마지막 로그인 열을 뺀다(시안 v2 관리자 모바일 표는 사용자 · 역할 · 상태).
 * 여섯 열을 다 두면 390 에서 열이 60px 로 눌려 머리가 세로로 쌓이고 이메일이 "us…" 로 잘린다.
 */
const NARROW_TABLE_QUERY = "(max-width: 639.98px)";
const NARROW_HIDDEN_USER_COLUMNS: ReadonlySet<string> = new Set(["created_at", "last_login"]);
function subscribeNarrowTable(onChange: () => void) {
  if (typeof window.matchMedia !== "function") return () => {};
  const mq = window.matchMedia(NARROW_TABLE_QUERY);
  mq.addEventListener("change", onChange);
  return () => mq.removeEventListener("change", onChange);
}
const narrowTableSnapshot = () => typeof window.matchMedia === "function" && window.matchMedia(NARROW_TABLE_QUERY).matches;
const SLO_AVAILABILITY = "chat_availability";

const ROLE_LABEL_KEY: Record<string, string> = {
  admin: "roles.admin",
  user: "roles.user",
  guest: "roles.guest",
};

/** 스파크라인 viewBox — 카드 폭에 맞춰 늘어난다(선 두께는 고정) */
const SPARK_W = 120;
const SPARK_H = 28;

/** 숫자 카드의 추세 한 줄 — 화살표 · 증감률(색) · "지난주 대비"(흐린 글자) */
type KpiTrend = { direction: "up" | "down" | "flat"; percent: string; directionLabel: string; label: string; hint: string };

/* ── 숫자 카드(시안 .x-kpi) — 추세 · 스파크라인은 응답에 기간 비교가 있을 때만 붙는다(지금은 "오늘 요청"만) ── */
function KpiCard({
  label,
  value,
  sub,
  trend,
  spark,
  worse = false,
  href,
  valueIsLabel = false,
}: {
  label: string;
  value: string;
  sub?: string;
  trend?: KpiTrend | null;
  /** 일별 값(오래된 날부터) — 둘 이상일 때만 그린다 */
  spark?: readonly number[] | null;
  /** 목표를 밑도는 지표 — 값만 빨강으로 */
  worse?: boolean;
  /** 다른 화면으로 가는 카드 — 카드 전체가 링크다. 지표 값은 그대로 숫자(26px)로 그린다 */
  href?: string;
  /**
   * 값 자리에 지표가 아니라 문구(예: "상태 보기")를 둘 때 — 그때만 숫자 대신 링크 글자(14px · 강조색 · 화살표)로 그린다(감사 AD3).
   * href 유무로 가르지 않는다 — SLO 카드처럼 값이 있는 링크 카드는 숫자 · 목표 미달 빨강 그대로.
   */
  valueIsLabel?: boolean;
}) {
  const body = (
    <Card className={cn("grid h-full content-start gap-1.5 px-[18px] py-4", href && "transition hover:border-border-strong hover:shadow-2")}>
      <p className="text-[13px] text-muted">{label}</p>
      {valueIsLabel ? (
        <p data-kpi-link="" className="inline-flex items-center gap-1 text-sm font-medium text-accent">
          {value}
          <ArrowRight className="h-3.5 w-3.5" aria-hidden="true" />
        </p>
      ) : (
        <p className={cn("font-display text-[26px] font-semibold leading-[1.1] tracking-[-0.025em] tabular-nums", worse ? "text-danger" : "text-fg")}>
          {value}
        </p>
      )}
      {sub && <p className={cn("text-xs", worse ? "text-danger" : "text-muted")}>{sub}</p>}
      {trend && (
        <p data-kpi-trend={trend.direction} title={trend.hint} className="flex items-center gap-1 text-xs">
          <span className={cn("font-medium tabular-nums", trend.direction === "up" ? "text-success" : trend.direction === "down" ? "text-danger" : "text-muted")}>
            {trend.direction !== "flat" && <span aria-hidden="true">{trend.direction === "up" ? "▲" : "▼"}</span>}
            <span className="sr-only">{trend.directionLabel} </span>
            {trend.percent}
          </span>
          <span className="text-muted">{trend.label}</span>
        </p>
      )}
      {spark && spark.length > 1 && (
        <svg data-kpi-spark="" viewBox={`0 0 ${SPARK_W} ${SPARK_H}`} preserveAspectRatio="none" className="mt-1.5 h-7 w-full text-accent" aria-hidden="true">
          <polyline points={sparklinePoints(spark, SPARK_W, SPARK_H)} fill="none" stroke="currentColor" strokeWidth="1.5" vectorEffect="non-scaling-stroke" strokeLinejoin="round" strokeLinecap="round" />
        </svg>
      )}
    </Card>
  );
  return href ? (
    <Link href={href} className="rounded-lg focus-visible:outline focus-visible:outline-2 focus-visible:outline-accent">{body}</Link>
  ) : body;
}

/**
 * 일별 막대(라이브러리 없이 SVG) — 칸은 늘 `DASHBOARD_DAYS` 개(빈 날은 막대 없는 칸, lib/daily-slots), 마지막 칸(오늘)만 진하게.
 * 축 글자는 SVG 밖(늘어나지 않게)
 */
function DailyBars({ rows, label }: { rows: DailyRow[]; label: string }) {
  const W = 640;
  const H = 160;
  const max = Math.max(1, ...rows.map((r) => r.messages));
  const bw = W / rows.length;
  return (
    <div>
      <div className="relative">
        <span className="absolute left-0 top-0 font-mono text-[11px] text-muted">{max.toLocaleString()}</span>
        <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={label} className="block h-40 w-full">
          {[0, 0.5, 1].map((f) => (
            <line key={f} x1={0} x2={W} y1={H - 1 - f * (H - 16)} y2={H - 1 - f * (H - 16)} className="stroke-border" strokeDasharray={f ? "2 4" : undefined} vectorEffect="non-scaling-stroke" />
          ))}
          {rows.map((r, i) => {
            if (r.messages <= 0) return null;
            const h = (r.messages / max) * (H - 16);
            return (
              <rect
                key={r.date}
                data-date={r.date}
                x={i * bw + bw * 0.2}
                y={H - 1 - h}
                width={bw * 0.6}
                height={h}
                rx={3}
                className={i === rows.length - 1 ? "fill-accent" : "fill-accent/35"}
              />
            );
          })}
        </svg>
      </div>
      <div className="mt-1.5 flex justify-between font-mono text-[11px] text-muted">
        <span>{rows[0].date.slice(5)}</span>
        <span>{rows[rows.length - 1].date.slice(5)}</span>
      </div>
    </div>
  );
}

/* ── 모달 공통 래퍼 ─────────────────────────────────────────── */
function Modal({ onClose, children }: { onClose: () => void; children: React.ReactNode }) {
  const t = useTranslations("admin");
  const backdropRef = useRef<HTMLDivElement>(null);
  const trapRef = useFocusTrap<HTMLDivElement>(true, onClose);
  return (
    <div
      role="presentation"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 backdrop-blur-sm"
      ref={backdropRef}
      onClick={(ev) => { if (ev.target === backdropRef.current) onClose(); }}
    >
      <div ref={trapRef} role="dialog" aria-modal="true" tabIndex={-1} className="relative mx-4 w-full max-w-md rounded-lg bg-surface p-6 shadow-xl outline-none">
        <button
          onClick={onClose}
          className="absolute right-4 top-4 text-muted hover:text-fg"
          aria-label={t("close")}
        >
          <X className="h-4 w-4" />
        </button>
        {children}
      </div>
    </div>
  );
}

const inputCls = "h-9 w-full rounded-md border border-border bg-surface-2 px-3 text-sm text-fg placeholder:text-muted focus:border-accent focus:outline-none";
const selectCls = "h-9 w-full rounded-md border border-border bg-surface-2 px-3 text-sm text-fg focus:border-accent focus:outline-none";
const labelCls = "block text-xs font-medium text-fg-2 mb-1";

/* ── 생성 모달 ───────────────────────────────────────────────── */
function CreateUserModal({
  onClose,
  onCreated,
}: {
  onClose: () => void;
  onCreated: () => void;
}) {
  const t = useTranslations("admin");
  const errorText = useErrorText();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<"admin" | "user" | "guest">("user");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  async function handleSubmit(ev: React.FormEvent) {
    ev.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      await ApiClient.post("/api/admin/users", { name: name || undefined, email, role, password });
      onCreated();
      onClose();
    } catch (e: unknown) {
      setError(errorText(e, t("createError")));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal onClose={onClose}>
      <h2 className="mb-4 text-base font-semibold text-fg">{t("addUser")}</h2>
      <form onSubmit={handleSubmit} className="space-y-3">
        <div>
          <label className={labelCls}>{t("nameLabel")}</label>
          <input className={inputCls} value={name} onChange={(e) => setName(e.target.value)} placeholder={t("namePlaceholder")} />
        </div>
        <div>
          <label className={labelCls}>{t("emailRequired")}</label>
          <input className={inputCls} type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="user@example.com" />
        </div>
        <div>
          <label className={labelCls}>{t("roleRequired")}</label>
          <select className={selectCls} value={role} onChange={(e) => setRole(e.target.value as "admin" | "user" | "guest")}>
            <option value="user">{t("roles.user")}</option>
            <option value="admin">{t("roles.admin")}</option>
            <option value="guest">{t("roles.guest")}</option>
          </select>
        </div>
        <div>
          <label className={labelCls}>{t("passwordRequired")}</label>
          <input className={inputCls} type="password" required value={password} onChange={(e) => setPassword(e.target.value)} placeholder="••••••••" />
        </div>
        {error && <p className="text-xs text-danger">{error}</p>}
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="outline" size="sm" onClick={onClose}>{t("cancel")}</Button>
          <Button type="submit" size="sm" disabled={submitting}>
            {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {t("create")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/* ── 편집 모달 ───────────────────────────────────────────────── */
function EditUserModal({
  user,
  onClose,
  onUpdated,
}: {
  user: AdminUser;
  onClose: () => void;
  onUpdated: () => void;
}) {
  const t = useTranslations("admin");
  const errorText = useErrorText();
  const [role, setRole] = useState<"admin" | "user" | "guest">(user.role);
  const [isActive, setIsActive] = useState(user.is_active);
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  async function handleSubmit(ev: React.FormEvent) {
    ev.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      const body: Record<string, unknown> = { role, is_active: isActive };
      if (password) body.password = password;
      await ApiClient.put(`/api/admin/users/${user.id}`, body);
      onUpdated();
      onClose();
    } catch (e: unknown) {
      setError(errorText(e, t("updateError")));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal onClose={onClose}>
      <h2 className="mb-1 text-base font-semibold text-fg">{t("editUser")}</h2>
      <p className="mb-4 text-xs text-muted">{user.email}</p>
      <form onSubmit={handleSubmit} className="space-y-3">
        <div>
          <label className={labelCls}>{t("roleField")}</label>
          <select className={selectCls} value={role} onChange={(e) => setRole(e.target.value as "admin" | "user" | "guest")}>
            <option value="user">{t("roles.user")}</option>
            <option value="admin">{t("roles.admin")}</option>
            <option value="guest">{t("roles.guest")}</option>
          </select>
        </div>
        <div>
          <label className={labelCls}>{t("statusField")}</label>
          <select className={selectCls} value={isActive ? "active" : "inactive"} onChange={(e) => setIsActive(e.target.value === "active")}>
            <option value="active">{t("active")}</option>
            <option value="inactive">{t("inactive")}</option>
          </select>
        </div>
        <div>
          <label className={labelCls}>{t("newPasswordLabel")}</label>
          <input className={inputCls} type="password" value={password} onChange={(e) => setPassword(e.target.value)} placeholder={t("newPasswordPlaceholder")} />
        </div>
        {error && <p className="text-xs text-danger">{error}</p>}
        <div className="flex justify-end gap-2 pt-2">
          <Button type="button" variant="outline" size="sm" onClick={onClose}>{t("cancel")}</Button>
          <Button type="submit" size="sm" disabled={submitting}>
            {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
            {t("save")}
          </Button>
        </div>
      </form>
    </Modal>
  );
}

/* ── 삭제 확인 모달 ─────────────────────────────────────────── */
function DeleteUserModal({
  user,
  onClose,
  onDeleted,
}: {
  user: AdminUser;
  onClose: () => void;
  onDeleted: () => void;
}) {
  const t = useTranslations("admin");
  const errorText = useErrorText();
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  async function handleDelete() {
    setSubmitting(true);
    setError("");
    try {
      await ApiClient.del(`/api/admin/users/${user.id}`);
      onDeleted();
      onClose();
    } catch (e: unknown) {
      setError(errorText(e, t("deleteError")));
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Modal onClose={onClose}>
      <h2 className="mb-2 text-base font-semibold text-fg">{t("deleteTitle")}</h2>
      <p className="mb-1 text-sm text-fg-2">{t("deleteConfirm")}</p>
      <p className="mb-4 text-xs text-muted font-mono">{user.email}</p>
      {error && <p className="mb-3 text-xs text-danger">{error}</p>}
      <div className="flex justify-end gap-2">
        <Button variant="outline" size="sm" onClick={onClose} disabled={submitting}>{t("cancel")}</Button>
        <Button variant="danger" size="sm" onClick={handleDelete} disabled={submitting}>
          {submitting && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {t("delete")}
        </Button>
      </div>
    </Modal>
  );
}

export default function AdminPage() {
  const t = useTranslations("admin");
  const date = useDateFormat();
  /** 가입일 · 마지막 로그인 — 시안 "12월 6일"(다른 해는 연도까지), 정확한 시각은 title */
  const dateCell = (at?: string | null) => {
    if (!at) return "-";
    return <time dateTime={isoOf(at)} title={date.full(at)}>{date.day(at, new Date())}</time>;
  };
  const tRoot = useTranslations();
  const enabledAddons = useEnabledWebAddons();
  const quickLinks = enabledAddons.flatMap((a) => a.adminQuickLinks ?? [])
    .sort((a, b) => a.order - b.order);
  // 실데이터만 표시 — API 응답 전/실패 시 가짜 값을 실적처럼 보여주지 않는다.
  const [users, setUsers] = useState<AdminUser[]>([]);
  const locale = useLocale();
  /** todayPrevWeek — 지난주 같은 요일 같은 시각까지의 요청 수(서버가 줄 때만 추세를 그린다) */
  const [stats, setStats] = useState<Record<"total" | "active" | "today" | "todayPrevWeek", number | null>>({ total: null, active: null, today: null, todayPrevWeek: null });
  const [slo, setSlo] = useState<SloEvaluation[]>([]);
  const [daily, setDaily] = useState<DailyRow[]>([]);
  const [models, setModels] = useState<ModelRow[]>([]);
  const [guardianPending, setGuardianPending] = useState<GuardianPending[]>([]);
  const [approvingIds, setApprovingIds] = useState<Set<string>>(new Set());

  // Modal state
  const [showCreate, setShowCreate] = useState(false);
  const [editUser, setEditUser] = useState<AdminUser | null>(null);
  const [deleteUser, setDeleteUser] = useState<AdminUser | null>(null);

  async function loadUsers() {
    try {
      const res = await ApiClient.get<{ data?: { users?: AdminUser[] }; users?: AdminUser[] }>("/api/admin/users?limit=8");
      const list = (res.data?.users || (res as { users?: AdminUser[] }).users) ?? [];
      if (list.length) setUsers(list);
    } catch {
      /* 목업 유지 */
    }
  }

  async function loadGuardianPending() {
    try {
      const res = await ApiClient.get<{ data?: { users?: GuardianPending[] }; users?: GuardianPending[] }>("/api/admin/guardian-consent-pending");
      const list = (res.data?.users || (res as { users?: GuardianPending[] }).users) ?? [];
      setGuardianPending(list);
    } catch {
      /* 미표시 */
    }
  }

  async function approveGuardian(id: string) {
    setApprovingIds((prev) => new Set(prev).add(id));
    try {
      await ApiClient.post(`/api/admin/users/${id}/guardian-verify`, {});
      setGuardianPending((prev) => prev.filter((u) => u.id !== id));
    } catch {
      /* 실패 시 목록 유지 */
    } finally {
      setApprovingIds((prev) => {
        const next = new Set(prev);
        next.delete(id);
        return next;
      });
    }
  }

  useEffect(() => {
    let alive = true;
    (async () => {
      try {
        const [u, us, st, sl, dc, mu] = await Promise.allSettled([
          ApiClient.get<{ data?: { users?: AdminUser[] }; users?: AdminUser[] }>("/api/admin/users?limit=8"),
          ApiClient.get<{ data?: Record<string, number>; totalUsers?: number }>("/api/admin/users/stats"),
          ApiClient.get<{ data?: AdminStatsPayload } & AdminStatsPayload>("/api/admin/stats"),
          ApiClient.get<{ data?: { evaluations?: SloEvaluation[] } }>("/api/metrics/slo"),
          ApiClient.get<{ data?: { daily?: DailyRow[] } }>(`/api/metrics/analytics/daily-conversations?days=${DASHBOARD_DAYS}`),
          ApiClient.get<{ data?: { models?: ModelRow[] } }>(`/api/metrics/analytics/model-usage?days=${DASHBOARD_DAYS}`),
        ]);
        if (!alive) return;
        if (u.status === "fulfilled") {
          const list = (u.value.data?.users || (u.value as { users?: AdminUser[] }).users) ?? [];
          if (list.length) setUsers(list);
        }
        if (us.status === "fulfilled") {
          const p = us.value.data ?? (us.value as Record<string, number>);
          setStats((s) => ({
            ...s,
            total: (p as Record<string, number>).totalUsers ?? s.total,
            active: (p as Record<string, number>).activeUsers ?? s.active,
          }));
        }
        if (st.status === "fulfilled") {
          const p: AdminStatsPayload = st.value.data ?? st.value;
          if (p.today_queries != null) setStats((s) => ({ ...s, today: p.today_queries! }));
          if (typeof p.today_queries_prev_week === "number") setStats((s) => ({ ...s, todayPrevWeek: p.today_queries_prev_week! }));
        }
        // 지표는 응답에 값이 있는 것만 그린다 — 실패·빈 응답이면 그 카드·차트를 빼고 가짜 값으로 채우지 않는다
        if (sl.status === "fulfilled" && Array.isArray(sl.value.data?.evaluations)) setSlo(sl.value.data!.evaluations!);
        if (dc.status === "fulfilled" && Array.isArray(dc.value.data?.daily)) {
          setDaily(dc.value.data!.daily!
            .map((r) => ({ date: String(r.date), messages: Number(r.messages), ...(Number.isFinite(Number(r.queries)) && r.queries != null ? { queries: Number(r.queries) } : {}) }))
            .filter((r) => Number.isFinite(r.messages)));
        }
        if (mu.status === "fulfilled" && Array.isArray(mu.value.data?.models)) {
          setModels(mu.value.data!.models!.map((r) => ({ model: String(r.model), count: Number(r.count) })).filter((r) => r.count > 0));
        }
      } catch {
        /* 목업 유지 */
      }
    })();
    void loadGuardianPending();
    return () => {
      alive = false;
    };
  }, []);

  /* SLO — 표본이 충분하고 값이 있을 때만 카드로 */
  const sloOf = (id: string) => slo.find((e) => e.sloId === id && e.state !== "insufficient");
  const ttft = sloOf(SLO_TTFT);
  const ttftMs = ttft?.detail?.p95Ms;
  const availability = sloOf(SLO_AVAILABILITY);
  const errorRate = availability?.sliValue != null ? 1 - availability.sliValue : null;
  const days = (e: SloEvaluation) => Math.max(1, Math.round(e.windowHours / 24));
  // 칸은 오늘에서 거슬러 14일 — 서버는 값이 있는 날만 주므로 빈 날을 0 으로 채운다(하루치여도 막대가 폭을 채우지 않게)
  const dailySlots = fillDailySlots(daily, DASHBOARD_DAYS, localDateString());
  // "오늘 요청" 추세(AD2) — 지난주 같은 요일 같은 시각까지와 견준 증감, 스파크라인은 일별 사용자 질문 수(서버가 queries 를 줄 때만)
  const todayTrend = weekOverWeek(stats.today, stats.todayPrevWeek);
  const requestTrend: KpiTrend | null = todayTrend && {
    direction: todayTrend.direction,
    percent: formatTrendPercent(todayTrend.percent, locale),
    directionLabel: t(`stats.trend.${todayTrend.direction}`),
    label: t("stats.trend.vsLastWeek"),
    hint: t("stats.trend.todayHint"),
  };
  const querySpark = daily.length > 0 && daily.every((r) => r.queries != null)
    ? fillDailySlots(daily.map((r) => ({ date: r.date, messages: r.queries! })), DASHBOARD_DAYS, localDateString()).map((r) => r.messages)
    : null;
  const dailyTotal = dailySlots.reduce((sum, r) => sum + r.messages, 0);
  const modelTotal = models.reduce((sum, r) => sum + r.count, 0);
  const topModels = [...models].sort((a, b) => b.count - a.count).slice(0, MODEL_SHARE_TOP);

  // 시안 v2 .x-table th — 13px · 500(Astryx 머리 칸은 14 · 600, 글자만 감싸 맞춘다)
  const th = (label: string) => <span className="text-[13px] font-medium">{label}</span>;
  const narrowTable = useSyncExternalStore(subscribeNarrowTable, narrowTableSnapshot, () => false);
  const userColumns: TableColumn<AdminUser>[] = [
    {
      key: "email",
      header: th(t("col.email")),
      renderCell: (u) => (
        <span className="block min-w-0">
          <span className="block truncate text-fg">{u.email}</span>
          <span className="block font-mono text-xs text-muted">#{u.id}</span>
        </span>
      ),
    },
    {
      key: "role",
      header: th(t("col.role")),
      // 시안: 역할은 글자, 상태는 점이 든 배지
      renderCell: (u) => <span className="text-sm text-fg-2">{ROLE_LABEL_KEY[u.role] ? t(ROLE_LABEL_KEY[u.role]) : u.role}</span>,
    },
    {
      key: "is_active",
      header: th(t("col.status")),
      renderCell: (u) => (
        <StatusBadge
          tone={u.is_active ? "success" : "danger"}
          icon={<StatusDot tone={u.is_active ? "success" : "danger"} />}
          label={u.is_active ? t("active") : t("inactive")}
        />
      ),
    },
    { key: "created_at", header: th(t("col.joinedAt")), renderCell: (u) => <span className="text-[13px] tabular-nums text-muted">{dateCell(u.created_at)}</span> },
    {
      key: "last_login",
      header: th(t("col.lastLogin")),
      renderCell: (u) => <span className="text-[13px] tabular-nums text-muted">{dateCell(u.last_login)}</span>,
    },
    {
      key: "actions",
      header: <span className="sr-only">{t("col.actions")}</span>,
      align: "end",
      renderCell: (u) => (
        <div className="flex items-center justify-end gap-1">
          <Button variant="ghost" size="icon" onClick={() => setEditUser(u)} aria-label={t("col.edit")}>
            <Pencil className="h-3.5 w-3.5" />
          </Button>
          <Button variant="ghost" size="icon" onClick={() => setDeleteUser(u)} aria-label={t("col.delete")} className="text-danger hover:text-danger">
            <Trash2 className="h-3.5 w-3.5" />
          </Button>
        </div>
      ),
    },
  ];
  // 좁은 폭 — 두 열을 빼고, 이메일 열에 1.5 몫을 준다(나머지는 한 몫씩). 넷을 고르게 나누면 390 에서 이메일이 "user1…" 로 잘렸다.
  // 표의 최소 폭은 (열 하한 60 × 전체 몫 4.5) = 270 — 320 의 카드 안쪽(286)에 들어간다(두 몫이면 300 이라 표가 가로로 넘친다)
  const narrowUserColumns = userColumns
    .filter((c) => !NARROW_HIDDEN_USER_COLUMNS.has(c.key))
    .map((c) => (c.key === "email" ? { ...c, width: proportional(1.5, { minWidth: 80 }) } : c));
  const guardianColumns: TableColumn<GuardianPending>[] = [
    { key: "email", header: th(t("col.email")), renderCell: (u) => <span className="text-fg">{u.email}</span> },
    { key: "created_at", header: th(t("col.joinedAt")), renderCell: (u) => <span className="text-[13px] tabular-nums text-muted">{dateCell(u.created_at)}</span> },
    {
      key: "actions",
      header: th(t("col.actions")),
      align: "end",
      renderCell: (u) => (
        <Button size="sm" disabled={approvingIds.has(u.id)} onClick={() => approveGuardian(u.id)}>
          {approvingIds.has(u.id) && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
          {t("approve")}
        </Button>
      ),
    },
  ];

  return (
    <>
      {/* "관리자 전용" 배지는 제목 옆(시안 v2 관리자 .x-ph1 h1 의 배지) */}
      <PageHeader
        title={t("title")}
        description={t("description")}
        badge={<StatusBadge tone="danger" icon={<Shield className="h-3 w-3" />} label={t("adminOnly")} />}
        actions={
          <Button size="sm" onClick={() => setShowCreate(true)}>
            <Plus className="h-4 w-4" />
            {t("addUser")}
          </Button>
        }
      />
      <AdminTabs />

      <PageBody>
        {/* 숫자 카드 — 모바일도 두 열(시안 .x-app.m .x-kpis), 데스크톱 네 열 */}
        <div data-testid="admin-kpis" className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <KpiCard
            label={t("stats.totalUsers")}
            value={stats.total?.toLocaleString() ?? "—"}
            sub={stats.active != null ? t("stats.activeSub", { count: stats.active.toLocaleString() }) : undefined}
          />
          <KpiCard label={t("stats.todayRequests")} value={stats.today?.toLocaleString() ?? "—"} trend={requestTrend} spark={querySpark} />
          {ttft && ttftMs != null && (
            <KpiCard
              label={t("stats.ttftP95")}
              value={t("stats.secondsValue", { value: (ttftMs / 1000).toFixed(1) })}
              sub={ttft.state === "critical" ? t("stats.belowTarget") : t("stats.windowDays", { days: days(ttft) })}
              worse={ttft.state === "critical"}
              href="/admin/slo"
            />
          )}
          {availability && errorRate != null && (
            <KpiCard
              label={t("stats.errorRate")}
              value={`${(errorRate * 100).toFixed(errorRate < 0.01 ? 2 : 1)}%`}
              sub={availability.state === "critical" ? t("stats.belowTarget") : t("stats.windowDays", { days: days(availability) })}
              worse={availability.state === "critical"}
              href="/admin/slo"
            />
          )}
          {/* SLO 카드가 다 없으면 상태 화면으로 가는 카드로 자리를 채운다 */}
          {!(ttft && ttftMs != null) && !(availability && errorRate != null) && (
            <KpiCard label={t("stats.systemStatus")} value={t("stats.viewSystem")} href="/admin/metrics" valueIsLabel />
          )}
        </div>

        {(daily.length > 0 || topModels.length > 0) && (
          <div className="mt-3 grid grid-cols-1 gap-3 lg:grid-cols-[1.6fr_1fr]">
            {daily.length > 0 && (
              <Card data-testid="admin-daily-chart" className="grid gap-3 px-[18px] py-4">
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-semibold text-fg">{t("charts.dailyMessages")}</h2>
                  <span className="text-xs text-muted">{t("charts.lastDays", { days: DASHBOARD_DAYS })}</span>
                  <span className="ml-auto font-mono text-xs tabular-nums text-muted">{t("charts.total", { count: dailyTotal.toLocaleString() })}</span>
                </div>
                <DailyBars rows={dailySlots} label={t("charts.dailyAria", { days: DASHBOARD_DAYS, total: dailyTotal.toLocaleString() })} />
              </Card>
            )}
            {topModels.length > 0 && (
              <Card data-testid="admin-model-share" className="grid content-start gap-3 px-[18px] py-4">
                <div className="flex items-center gap-2">
                  <h2 className="text-sm font-semibold text-fg">{t("charts.modelShare")}</h2>
                  <span className="text-xs text-muted">{t("charts.lastDays", { days: DASHBOARD_DAYS })}</span>
                </div>
                <ul className="grid gap-2.5">
                  {topModels.map((m) => {
                    const pct = Math.round((m.count / modelTotal) * 100);
                    return (
                      <li key={m.model} className="grid gap-1">
                        <div className="flex items-center gap-2 text-[13px]">
                          <span className="min-w-0 flex-1 truncate text-fg-2">{m.model}</span>
                          <span className="font-mono tabular-nums text-muted">{pct}%</span>
                        </div>
                        <div className="h-1.5 overflow-hidden rounded-pill bg-surface-2">
                          <div className="h-full rounded-pill bg-accent" style={{ width: `${pct}%` }} />
                        </div>
                      </li>
                    );
                  })}
                </ul>
              </Card>
            )}
          </div>
        )}

        {quickLinks.length > 0 && (
          <>
            <h2 className="mt-8 mb-3 text-sm font-semibold text-fg-2">{t("quickLinksHeading")}</h2>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
              {quickLinks.map((q) => (
                <Link key={q.href} href={q.href} className="group">
                  <Card className="h-full p-5 transition hover:border-border-strong hover:shadow-2">
                    <div className="flex items-start justify-between">
                      <span className="flex h-10 w-10 items-center justify-center rounded-lg bg-accent-soft text-accent">
                        <q.Icon className="h-5 w-5" />
                      </span>
                      <ArrowRight className="h-4 w-4 text-muted transition group-hover:translate-x-0.5 group-hover:text-accent" aria-hidden="true" />
                    </div>
                    <p className="mt-4 text-sm font-semibold text-fg">{tRoot(q.titleKey)}</p>
                    <p className="mt-1 text-xs text-muted">{tRoot(q.descKey)}</p>
                  </Card>
                </Link>
              ))}
            </div>
          </>
        )}

        {/* relative — 표가 카드보다 넓을 때(320) 머리의 숨김 글자("액션" sr-only, absolute)가 쪽 틀을 기준으로 잡혀
            카드의 overflow-hidden 밖으로 나가 쪽 전체를 가로로 밀었다(틀 scrollWidth 365 / 320). 카드 안에 가둔다 */}
        <Card className="relative mt-8">
          <CardHeader className="flex items-center justify-between">
            <CardTitle>{t("recentUsers")}</CardTitle>
            {/* "전체 보기"는 자기 페이지를 가리키던 링크라 제거(전용 사용자 목록 페이지가 없다) */}
          </CardHeader>
          <CardContent className="p-0">
            {users.length === 0 ? (
              <p className="px-5 py-8 text-center text-sm text-muted">{t("empty")}</p>
            ) : (
              <Table<AdminUser>
                data={users}
                columns={narrowTable ? narrowUserColumns : userColumns}
                idKey="id"
                hasHover
                dividers="rows"
                density="balanced"
              />
            )}
          </CardContent>
        </Card>

        {/* M8: 미성년자 동의 보류 섹션 */}
        {guardianPending.length > 0 && (
          <Card className="relative mt-6">
            <CardHeader>
              <CardTitle>{t("guardianPending")}</CardTitle>
            </CardHeader>
            <CardContent className="p-0">
              <Table<GuardianPending> data={guardianPending} columns={guardianColumns} idKey="id" dividers="rows" density="balanced" />
            </CardContent>
          </Card>
        )}
      </PageBody>

      {showCreate && (
        <CreateUserModal
          onClose={() => setShowCreate(false)}
          onCreated={loadUsers}
        />
      )}
      {editUser && (
        <EditUserModal
          user={editUser}
          onClose={() => setEditUser(null)}
          onUpdated={loadUsers}
        />
      )}
      {deleteUser && (
        <DeleteUserModal
          user={deleteUser}
          onClose={() => setDeleteUser(null)}
          onDeleted={loadUsers}
        />
      )}
    </>
  );
}
