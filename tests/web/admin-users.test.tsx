/**
 * 관리자 사용자 목록(/admin/users, 시안 AD7) — GET /api/admin/users 의 page · limit · role · search 로 읽고,
 * 불러오기 실패와 빈 목록을 나눠 그린다(가짜 줄 없음). 모달은 대시보드와 같은 공용 컴포넌트, 자기 자신은 지우기 단추가 꺼진다.
 */
import { fail, mount, ok, type Call, type Routes } from './install-harness';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act, useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import ko from '../../apps/web/messages/ko.json';
import AdminUsersPage from '../../apps/web/app/(workspace)/admin/users/page';
import AdminPage from '../../apps/web/app/(workspace)/admin/page';
import { useAppStore } from '../../apps/web/lib/store';
import { ADMIN_USER_SEARCH_DEBOUNCE_MS, ADMIN_USERS_PAGE_SIZE } from '../../apps/web/lib/constants/ui-limits';

const a = ko.admin;

function Providers({ path, children }: { path: string; children?: ReactNode }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } }));
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  return (
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value={path}>
        <SearchParamsContext.Provider value={new URLSearchParams() as never}>
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        </SearchParamsContext.Provider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>
  );
}

const user = (id: number, over: Record<string, unknown> = {}) => ({
  id: String(id), email: `user${id}@example.com`, role: 'user', is_active: true, created_at: '2026-12-01T00:00:00Z', last_login: null, ...over,
});
const query = (call: Call) => Object.fromEntries(new URL(call.path, 'http://localhost').searchParams);
const listCalls = (calls: Call[]) => calls.filter((c) => c.method === 'GET' && c.path.startsWith('/api/admin/users?'));

function signIn() {
  useAppStore.setState({ authResolved: true, auth: { currentUser: { id: '1', email: 'name@example.com', name: 'me', role: 'admin' }, isGuestMode: false } });
}

const page = (routes: Routes) => mount(<Providers path="/admin/users"><AdminUsersPage /></Providers>, { 'GET /api/addons': () => ok({ addons: [] }), ...routes });

/** 요청한 page 에 맞춰 total 명 중 한 쪽을 돌려준다(첫 사용자는 관리자) */
const pagedUsers = (total: number) => (call: Call) => {
  const q = query(call);
  const first = (Number(q.page) - 1) * ADMIN_USERS_PAGE_SIZE + 1;
  const count = Math.min(ADMIN_USERS_PAGE_SIZE, total - first + 1);
  return ok({ users: Array.from({ length: count }, (_, i) => user(first + i, i === 0 && first === 1 ? { role: 'admin' } : {})), total, page: Number(q.page), limit: Number(q.limit) });
};

/**
 * 검색어 지연 타이머(ADMIN_USER_SEARCH_DEBOUNCE_MS)만 붙잡아 두었다가 flush() 때 돌린다 — 다른 타이머는 그대로 둔다.
 * 실제 시간을 기다리지 않고 "지연 시간이 지난 뒤" 를 만들어, 러너가 빠르든 느리든 같은 순서로 시험한다.
 */
function holdSearchDebounce() {
  const realSet = globalThis.setTimeout;
  const realClear = globalThis.clearTimeout;
  const held = new Map<object, () => void>();
  globalThis.setTimeout = ((fn: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
    if (ms !== ADMIN_USER_SEARCH_DEBOUNCE_MS) return realSet(fn, ms, ...args);
    const id = {};
    held.set(id, () => fn(...args));
    return id;
  }) as typeof setTimeout;
  globalThis.clearTimeout = ((id?: Parameters<typeof clearTimeout>[0]) => {
    if (!held.delete(id as object)) realClear(id);
  }) as typeof clearTimeout;
  return {
    flush: () => act(async () => { const due = [...held.values()]; held.clear(); due.forEach((fn) => fn()); }),
    restore: () => { globalThis.setTimeout = realSet; globalThis.clearTimeout = realClear; },
  };
}

test('page · limit · role · search 로 읽고, 쪽을 넘기면 다음 쪽을 읽는다', async () => {
  signIn();
  const total = ADMIN_USERS_PAGE_SIZE + 3;
  const v = await page({ 'GET /api/admin/users': pagedUsers(total) });
  try {
    await v.until(() => v.text().includes('user1@example.com'), '첫 쪽');
    assert.deepEqual(query(listCalls(v.calls)[0]), { page: '1', limit: String(ADMIN_USERS_PAGE_SIZE) });
    const range = () => v.window.document.querySelector('[data-testid="admin-users-range"]')!.textContent;
    assert.equal(range(), a.users.range.replace('{from}', '1').replace('{to}', String(ADMIN_USERS_PAGE_SIZE)).replace('{total}', String(total)));
    assert.equal(v.button(a.users.prev).disabled, true);
    await v.click(v.button(a.users.next));
    await v.until(() => v.text().includes(`user${total}@example.com`), '둘째 쪽');
    assert.equal(query(listCalls(v.calls).at(-1)!).page, '2');
    assert.equal(range(), a.users.range.replace('{from}', String(ADMIN_USERS_PAGE_SIZE + 1)).replace('{to}', String(total)).replace('{total}', String(total)));
    assert.equal(v.button(a.users.next).disabled, true);

    // 역할을 고르면 첫 쪽부터, 검색어는 입력이 멈춘 뒤 보낸다
    const select = v.window.document.querySelector<HTMLSelectElement>(`select[aria-label="${a.users.roleFilter}"]`)!;
    await v.click(select);
    select.value = 'admin';
    select.dispatchEvent(new v.window.Event('change', { bubbles: true }));
    await v.until(() => query(listCalls(v.calls).at(-1)!).role === 'admin', '역할 거르기');
    assert.equal(query(listCalls(v.calls).at(-1)!).page, '1');
    await v.type(v.window.document.querySelector<HTMLInputElement>(`input[aria-label="${a.users.searchLabel}"]`)!, '  kim ');
    await v.until(() => query(listCalls(v.calls).at(-1)!).search === 'kim', '검색어');
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('열자마자 다음 쪽으로 넘겨도 검색어 지연 시간이 지난 뒤 첫 쪽으로 되돌아가지 않고, 검색어가 바뀌면 첫 쪽을 한 번만 읽는다', async () => {
  signIn();
  const total = ADMIN_USERS_PAGE_SIZE + 3;
  const timers = holdSearchDebounce();
  try {
    const v = await page({ 'GET /api/admin/users': pagedUsers(total) });
    try {
      await v.until(() => v.text().includes('user1@example.com'), '첫 쪽');
      // 열 때 걸린 검색어 지연 타이머가 아직 돌지 않은 채로 다음 쪽
      await v.click(v.button(a.users.next));
      await v.until(() => v.text().includes(`user${total}@example.com`), '둘째 쪽');
      const before = listCalls(v.calls).length;

      // 지연 시간이 지났다 — 검색어는 그대로이므로 쪽도 목록도 그대로여야 한다
      await timers.flush();
      await v.settle();
      assert.equal(listCalls(v.calls).length, before, '검색어가 그대로면 다시 읽지 않는다');
      assert.ok(v.text().includes(`user${total}@example.com`), '둘째 쪽 유지');
      assert.ok(!v.text().includes('user1@example.com'), '첫 쪽으로 되돌아가지 않는다');

      // 검색어가 실제로 바뀌면 첫 쪽부터 — 쪽과 검색어가 함께 바뀌어 요청은 한 번
      await v.type(v.window.document.querySelector<HTMLInputElement>(`input[aria-label="${a.users.searchLabel}"]`)!, '  kim ');
      await timers.flush();
      await v.until(() => listCalls(v.calls).length > before, '검색어 요청');
      await v.settle();
      assert.deepEqual(listCalls(v.calls).slice(before).map(query), [{ page: '1', limit: String(ADMIN_USERS_PAGE_SIZE), search: 'kim' }]);
      assert.deepEqual(v.intlErrors, []);
    } finally { await v.cleanup(); }
  } finally { timers.restore(); }
});

test('불러오기 실패는 서버 사유와 다시 시도를, 빈 목록은 빈 문구를 — 서로 섞지 않는다', async () => {
  signIn();
  let failing = true;
  const v = await page({
    'GET /api/admin/users': () => (failing ? fail(500, 'INTERNAL_ERROR', '사용자 목록 조회 실패') : ok({ users: [], total: 0, page: 1, limit: ADMIN_USERS_PAGE_SIZE })),
  });
  try {
    const doc = v.window.document;
    await v.until(() => Boolean(doc.querySelector('[data-testid="admin-users-error"]')), '실패 표시');
    assert.ok(doc.querySelector('[data-testid="admin-users-error"]')!.textContent!.includes('사용자 목록 조회 실패'));
    assert.ok(doc.querySelector('[data-testid="admin-users-empty"]') === null, '실패를 빈 목록으로 그리지 않는다');
    assert.ok(doc.querySelector('table') === null, '가짜 줄 없음');
    failing = false;
    await v.click(v.button(a.users.retry));
    await v.until(() => Boolean(doc.querySelector('[data-testid="admin-users-empty"]')), '빈 목록');
    assert.equal(doc.querySelector('[data-testid="admin-users-empty"]')!.textContent, a.empty);
    assert.ok(doc.querySelector('[data-testid="admin-users-error"]') === null);
    assert.ok(doc.querySelector('[data-testid="admin-users-range"]') === null, '빈 목록엔 쪽 넘기기 없음');
  } finally { await v.cleanup(); }
});

test('자기 자신은 지우기 단추가 꺼지고, 서버가 거절한 사유(마지막 관리자)는 모달에 그대로 보인다', async () => {
  signIn();
  const v = await page({
    'GET /api/admin/users': () => ok({ users: [user(1, { role: 'admin' }), user(2, { role: 'admin' })], total: 2, page: 1, limit: ADMIN_USERS_PAGE_SIZE }),
    'DELETE /api/admin/users/2': () => fail(409, 'LAST_ADMIN', '마지막 활성 관리자는 지울 수 없습니다'),
  });
  try {
    const doc = v.window.document;
    await v.until(() => v.text().includes('user2@example.com'), '목록');
    const deletes = [...doc.querySelectorAll<HTMLButtonElement>(`button[aria-label="${a.col.delete}"]`)];
    assert.equal(deletes.length, 2);
    assert.equal(deletes[0].disabled, true, '자기 자신(#1)');
    assert.equal(deletes[0].getAttribute('title'), a.users.selfDelete);
    assert.equal(deletes[1].disabled, false);
    await v.click(deletes[1]);
    const dialog = doc.querySelector('[role="dialog"]')!;
    assert.ok(dialog.textContent!.includes('user2@example.com'));
    await v.click([...dialog.querySelectorAll('button')].find((b) => b.textContent?.trim() === a.delete)!);
    await v.until(() => dialog.textContent!.includes('마지막 활성 관리자는 지울 수 없습니다'), '서버 사유');
    assert.ok(v.calls.some((c) => c.method === 'DELETE' && c.path === '/api/admin/users/2'));
  } finally { await v.cleanup(); }
});

test('사용자 추가는 이름을 서버 계약(username)으로 보내고, 이미 있는 이름(409)은 모달에 서버 문구 그대로', async () => {
  signIn();
  let taken = false;
  const v = await page({
    'GET /api/admin/users': () => ok({ users: [user(1, { role: 'admin' })], total: 1, page: 1, limit: ADMIN_USERS_PAGE_SIZE }),
    'POST /api/admin/users': () => (taken ? fail(409, 'USERNAME_TAKEN', '이미 사용 중인 이름입니다') : ok({ user: user(9) })),
  });
  const posts = () => v.calls.filter((c) => c.method === 'POST' && c.path === '/api/admin/users');
  const fill = async (name: string) => {
    await v.click(v.button(a.addUser));
    const dialog = v.window.document.querySelector('[role="dialog"]')!;
    await v.type(dialog.querySelector<HTMLInputElement>(`input[placeholder="${a.namePlaceholder}"]`)!, name);
    await v.type(dialog.querySelector<HTMLInputElement>('input[type="email"]')!, 'name@example.com');
    await v.type(dialog.querySelector<HTMLInputElement>('input[type="password"]')!, 'placeholder-pass');
    await v.click(dialog.querySelector<HTMLButtonElement>('button[type="submit"]')!);
    return dialog;
  };
  try {
    await v.until(() => v.text().includes('user1@example.com'), '목록');
    await fill('  홍길동 ');
    await v.until(() => posts().length === 1, '추가 요청');
    assert.deepEqual(posts()[0].body, { username: '홍길동', email: 'name@example.com', role: 'user', password: 'placeholder-pass' });
    await v.until(() => !v.window.document.querySelector('[role="dialog"]'), '성공하면 모달이 닫힌다');

    // 비운 이름은 보내지 않는다(서버가 이메일을 이름으로 쓴다)
    await fill('   ');
    await v.until(() => posts().length === 2, '이름 없는 추가 요청');
    assert.equal('username' in posts()[1].body!, false);
    assert.equal('name' in posts()[1].body!, false);
    await v.until(() => !v.window.document.querySelector('[role="dialog"]'), '모달 닫힘');

    taken = true;
    const dialog = await fill('홍길동');
    await v.until(() => dialog.textContent!.includes('이미 사용 중인 이름입니다'), '서버 사유');
    assert.ok(v.window.document.querySelector('[role="dialog"]'), '실패하면 모달이 남는다');
  } finally { await v.cleanup(); }
});

test('대시보드 "최근 가입 사용자" 카드에 사용자 목록으로 가는 "모두 보기"', async () => {
  signIn();
  const v = await mount(<Providers path="/admin"><AdminPage /></Providers>, {
    'GET /api/admin/users': () => ok({ users: [user(1)] }),
  });
  try {
    const link = v.window.document.querySelector('a[data-testid="admin-recent-users-all"]')!;
    assert.equal(link.getAttribute('href'), '/admin/users');
    assert.equal(link.textContent, a.viewAll);
    assert.equal(a.viewAll, '모두 보기');
  } finally { await v.cleanup(); }
});
