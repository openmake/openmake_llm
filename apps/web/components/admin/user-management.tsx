"use client";

/**
 * 관리자 사용자 관리 — 대시보드 "최근 가입 사용자" 카드와 사용자 목록 화면(/admin/users)이 같이 쓰는 표 열 · 만들기 · 고치기 · 지우기 모달.
 * 모두 `/api/admin/users*` 를 ApiClient 로 부른다. 자기 자신 삭제는 서버가 거절하므로(400) 표에서 지우기 단추를 끄고,
 * 마지막 활성 관리자 보호(409)처럼 서버가 거절한 사유는 모달 안에 서버 문구 그대로 보인다.
 */
import { useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useTranslations } from "next-intl";
import { Pencil, Trash2, X, Loader2 } from "lucide-react";
import { proportional, type TableColumn } from "@astryxdesign/core/Table";
import { Button, StatusBadge, StatusDot, useFocusTrap } from "@/components/ui/primitives";
import { isoOf, useDateFormat } from "@/lib/date-format";
import { ApiClient } from "@/lib/api-client";
import { useErrorText } from "@/lib/error-text";
import { useAppStore } from "@/lib/store";

/* type 별칭 — Astryx Table 의 행 타입(Record<string, unknown>)에 맞는다 */
export type AdminUser = {
  id: string;
  email: string;
  /** 이름 — 서버 응답(PublicUser)의 필드 이름 그대로 */
  username?: string;
  role: AdminUserRole;
  is_active: boolean;
  created_at: string;
  last_login?: string | null;
};
export type AdminUserRole = "admin" | "user" | "guest";
export const ADMIN_USER_ROLES: readonly AdminUserRole[] = ["user", "admin", "guest"];

const ROLE_LABEL_KEY: Record<string, string> = {
  admin: "roles.admin",
  user: "roles.user",
  guest: "roles.guest",
};

/**
 * 좁은 폭(Tailwind sm 아래) — 사용자 표는 가입일 · 마지막 로그인 열을 뺀다(시안 v2 관리자 모바일 표는 사용자 · 역할 · 상태).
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

/** 사용자 표의 열 — 지금 폭에 맞는 열(좁으면 가입일 · 마지막 로그인을 뺀다) */
export function useAdminUserColumns({ onEdit, onDelete }: { onEdit: (u: AdminUser) => void; onDelete: (u: AdminUser) => void }): TableColumn<AdminUser>[] {
  const t = useTranslations("admin");
  const date = useDateFormat();
  const selfId = useAppStore((s) => s.auth.currentUser?.id);
  const narrow = useSyncExternalStore(subscribeNarrowTable, narrowTableSnapshot, () => false);
  /** 가입일 · 마지막 로그인 — 시안 "12월 6일"(다른 해는 연도까지), 정확한 시각은 title */
  const dateCell = (at?: string | null) => {
    if (!at) return "-";
    return <time dateTime={isoOf(at)} title={date.full(at)}>{date.day(at, new Date())}</time>;
  };
  // 시안 v2 .x-table th — 13px · 500(Astryx 머리 칸은 14 · 600, 글자만 감싸 맞춘다)
  const th = (label: string) => <span className="text-[13px] font-medium">{label}</span>;
  const columns: TableColumn<AdminUser>[] = [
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
      renderCell: (u) => {
        // 자기 자신은 서버가 지우지 않는다 — 단추를 끄고 이유를 title 로 알린다
        const self = selfId != null && String(selfId) === String(u.id);
        return (
          <div className="flex items-center justify-end gap-1">
            <Button variant="ghost" size="icon" onClick={() => onEdit(u)} aria-label={t("col.edit")}>
              <Pencil className="h-3.5 w-3.5" />
            </Button>
            <Button
              variant="ghost"
              size="icon"
              onClick={() => onDelete(u)}
              disabled={self}
              title={self ? t("users.selfDelete") : undefined}
              aria-label={t("col.delete")}
              className="text-danger hover:text-danger"
            >
              <Trash2 className="h-3.5 w-3.5" />
            </Button>
          </div>
        );
      },
    },
  ];
  if (!narrow) return columns;
  // 좁은 폭 — 두 열을 빼고, 이메일 열에 1.5 몫을 준다(나머지는 한 몫씩). 넷을 고르게 나누면 390 에서 이메일이 "user1…" 로 잘렸다.
  // 표의 최소 폭은 (열 하한 60 × 전체 몫 4.5) = 270 — 320 의 카드 안쪽(286)에 들어간다(두 몫이면 300 이라 표가 가로로 넘친다)
  return columns
    .filter((c) => !NARROW_HIDDEN_USER_COLUMNS.has(c.key))
    .map((c) => (c.key === "email" ? { ...c, width: proportional(1.5, { minWidth: 80 }) } : c));
}

/** 만들기 · 고치기 · 지우기 모달 상태 — 성공하면 onChanged(목록 다시 읽기) */
export function useAdminUserModals(onChanged: () => void): {
  openCreate: () => void;
  openEdit: (u: AdminUser) => void;
  openDelete: (u: AdminUser) => void;
  modals: ReactNode;
} {
  const [showCreate, setShowCreate] = useState(false);
  const [editUser, setEditUser] = useState<AdminUser | null>(null);
  const [deleteUser, setDeleteUser] = useState<AdminUser | null>(null);
  const modals = (
    <>
      {showCreate && <CreateUserModal onClose={() => setShowCreate(false)} onCreated={onChanged} />}
      {editUser && <EditUserModal user={editUser} onClose={() => setEditUser(null)} onUpdated={onChanged} />}
      {deleteUser && <DeleteUserModal user={deleteUser} onClose={() => setDeleteUser(null)} onDeleted={onChanged} />}
    </>
  );
  return { openCreate: () => setShowCreate(true), openEdit: setEditUser, openDelete: setDeleteUser, modals };
}

/* ── 모달 공통 래퍼 ─────────────────────────────────────────── */
function Modal({ onClose, children }: { onClose: () => void; children: ReactNode }) {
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

/** 역할 고르기의 선택지 — 만들기 · 고치기 모달과 사용자 목록의 역할 거르기가 같이 쓴다 */
export function RoleOptions() {
  const t = useTranslations("admin");
  return <>{ADMIN_USER_ROLES.map((r) => <option key={r} value={r}>{t(ROLE_LABEL_KEY[r])}</option>)}</>;
}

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
  const [role, setRole] = useState<AdminUserRole>("user");
  const [password, setPassword] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");

  async function handleSubmit(ev: React.FormEvent) {
    ev.preventDefault();
    setSubmitting(true);
    setError("");
    try {
      // 서버 계약은 `username` — 비면 보내지 않는다(서버가 이메일을 이름으로 쓴다)
      await ApiClient.post("/api/admin/users", { username: name.trim() || undefined, email, role, password });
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
          <select className={selectCls} value={role} onChange={(e) => setRole(e.target.value as AdminUserRole)}>
            <RoleOptions />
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
  const [role, setRole] = useState<AdminUserRole>(user.role);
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
          <select className={selectCls} value={role} onChange={(e) => setRole(e.target.value as AdminUserRole)}>
            <RoleOptions />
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
