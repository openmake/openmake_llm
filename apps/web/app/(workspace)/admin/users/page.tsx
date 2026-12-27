"use client";

/**
 * /admin/users — 관리자 사용자 목록(시안 AD7: 대시보드 "최근 가입 사용자" 카드의 "모두 보기").
 * `GET /api/admin/users`(page · limit · role · search)를 ApiClient 로 읽는다. 관리자 가드와 쪽 틀(PageFrame)은 admin/layout.tsx.
 * 불러오기 실패와 빈 목록을 나눠 그린다 — 실패를 빈 목록이나 가짜 줄로 덮지 않는다.
 * 만들기 · 고치기 · 지우기 모달과 표 열은 대시보드와 같은 것(components/admin/user-management).
 */
import { useCallback, useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { Loader2, Plus, Search } from "lucide-react";
import { Table } from "@astryxdesign/core/Table";
import { Button, Card, CardContent, Input, NativeSelect, PageBody, PageHeader } from "@/components/ui/primitives";
import { RetryButton } from "@/components/ui/retry-button";
import { AdminTabs } from "@/components/hub-tabs";
import { RoleOptions, useAdminUserColumns, useAdminUserModals, type AdminUser, type AdminUserRole } from "@/components/admin/user-management";
import { ApiClient } from "@/lib/api-client";
import { useErrorText } from "@/lib/error-text";
import { ADMIN_USER_SEARCH_DEBOUNCE_MS, ADMIN_USERS_PAGE_SIZE } from "@/lib/constants/ui-limits";

type UserPage = { users: AdminUser[]; total: number };
type LoadState = { status: "loading" } | { status: "error"; message: string } | { status: "ready"; page: UserPage };

export default function AdminUsersPage() {
  const t = useTranslations("admin");
  const errorText = useErrorText();
  const [query, setQuery] = useState("");
  const [search, setSearch] = useState("");
  const [role, setRole] = useState<AdminUserRole | "">("");
  const [page, setPage] = useState(1);
  const [reload, setReload] = useState(0);
  const [state, setState] = useState<LoadState>({ status: "loading" });
  const refresh = useCallback(() => setReload((n) => n + 1), []);
  const modals = useAdminUserModals(refresh);
  const columns = useAdminUserColumns({ onEdit: modals.openEdit, onDelete: modals.openDelete });

  // 검색어는 입력이 멈춘 뒤 보낸다 — 거르는 조건이 바뀌면 첫 쪽부터.
  // 정리한 검색어가 지금 것과 같으면(화면을 막 연 때 포함) 타이머를 걸지 않는다 — 그새 넘긴 쪽을 첫 쪽으로 되돌리지 않게
  useEffect(() => {
    const next = query.trim();
    if (next === search) return;
    const id = setTimeout(() => {
      setSearch(next);
      setPage(1);
    }, ADMIN_USER_SEARCH_DEBOUNCE_MS);
    return () => clearTimeout(id);
  }, [query, search]);

  useEffect(() => {
    let alive = true;
    setState({ status: "loading" });
    const params = new URLSearchParams({ page: String(page), limit: String(ADMIN_USERS_PAGE_SIZE) });
    if (role) params.set("role", role);
    if (search) params.set("search", search);
    ApiClient.get<{ data?: Partial<UserPage> }>(`/api/admin/users?${params}`).then(
      (res) => {
        if (!alive) return;
        const users = Array.isArray(res.data?.users) ? res.data.users : [];
        const total = Number(res.data?.total) || 0;
        // 지우기 등으로 마지막 쪽이 비면 한 쪽 앞으로
        if (users.length === 0 && page > 1 && total > 0) { setPage((p) => Math.max(1, p - 1)); return; }
        setState({ status: "ready", page: { users, total } });
      },
      (e: unknown) => { if (alive) setState({ status: "error", message: errorText(e, t("users.loadError")) }); },
    );
    return () => { alive = false; };
  }, [page, role, search, reload, errorText, t]);

  const filtered = Boolean(role || search);
  const shown = state.status === "ready" ? state.page.users.length : 0;
  const total = state.status === "ready" ? state.page.total : 0;
  const pages = Math.max(1, Math.ceil(total / ADMIN_USERS_PAGE_SIZE));
  const from = (page - 1) * ADMIN_USERS_PAGE_SIZE + 1;
  const to = from + shown - 1;

  return (
    <>
      <PageHeader
        title={t("users.title")}
        description={t("users.description")}
        actions={
          <Button size="sm" onClick={modals.openCreate}>
            <Plus className="h-4 w-4" />
            {t("addUser")}
          </Button>
        }
      />
      <AdminTabs />

      <PageBody>
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <div className="relative min-w-0 flex-1 basis-56 sm:max-w-sm">
            <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-faint" aria-hidden="true" />
            <Input
              type="search"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              placeholder={t("users.searchPlaceholder")}
              aria-label={t("users.searchLabel")}
              className="w-full pl-9"
            />
          </div>
          <NativeSelect
            value={role}
            onChange={(e) => { setRole(e.target.value as AdminUserRole | ""); setPage(1); }}
            aria-label={t("users.roleFilter")}
            className="w-auto"
          >
            <option value="">{t("users.allRoles")}</option>
            <RoleOptions />
          </NativeSelect>
        </div>

        {/* relative — 좁은 폭에서 표 머리의 숨김 글자(sr-only, absolute)가 카드 밖으로 나가 쪽을 가로로 밀지 않게(대시보드 카드와 같은 이유) */}
        <Card className="relative">
          <CardContent className="p-0">
            {state.status === "loading" && (
              <p role="status" className="flex items-center justify-center gap-2 px-5 py-8 text-sm text-muted">
                <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
                {t("users.loading")}
              </p>
            )}
            {state.status === "error" && (
              <div role="alert" data-testid="admin-users-error" className="grid justify-items-center gap-3 px-5 py-8 text-center">
                <p className="text-sm text-danger">{state.message}</p>
                <RetryButton variant="outline" size="sm" onClick={refresh}>{t("users.retry")}</RetryButton>
              </div>
            )}
            {state.status === "ready" && state.page.users.length === 0 && (
              <p data-testid="admin-users-empty" className="px-5 py-8 text-center text-sm text-muted">
                {filtered ? t("users.emptyFiltered") : t("empty")}
              </p>
            )}
            {state.status === "ready" && state.page.users.length > 0 && (
              <Table<AdminUser> data={state.page.users} columns={columns} idKey="id" hasHover dividers="rows" density="balanced" />
            )}
          </CardContent>
          {state.status === "ready" && total > 0 && (
            <nav aria-label={t("users.pageNav")} className="flex flex-wrap items-center justify-between gap-2 border-t border-border px-4 py-3 text-sm text-muted">
              <span data-testid="admin-users-range" className="tabular-nums">{t("users.range", { from, to, total })}</span>
              <div className="flex gap-2">
                <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((p) => Math.max(1, p - 1))}>
                  {t("users.prev")}
                </Button>
                <Button variant="outline" size="sm" disabled={page >= pages} onClick={() => setPage((p) => p + 1)}>
                  {t("users.next")}
                </Button>
              </div>
            </nav>
          )}
        </Card>
      </PageBody>

      {modals.modals}
    </>
  );
}
