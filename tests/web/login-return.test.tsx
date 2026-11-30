/**
 * 로그인한 뒤 돌아가기 — 어디로 돌아갈 수 있는지(lib/login-return), 로그인이 풀린 화면이 자기 자리를 알리는지(ApiClient),
 * 로그인 화면과 설치 화면이 그 값을 쓰는지.
 */
import { ADDRESS, PLAN_ID, mount, ok } from './install-harness';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import ko from '../../apps/web/messages/ko.json';
import LoginPage from '../../apps/web/app/login/page';
import { InstallPage } from '../../apps/web/components/install/install-page';
import { loginHref, safeReturnPath } from '../../apps/web/lib/login-return';
import { installAddressPath, installPlanPath } from '../../apps/web/lib/install-plan';
import { useAppStore } from '../../apps/web/lib/store';
import { ApiClient } from '../../packages/api-client/src/index';

const m = ko.install;
const PLAN_PATH = installPlanPath(PLAN_ID);

test('설치 화면으로는 돌아가고, 그 밖의 값은 받지 않는다', () => {
  for (const path of ['/install', PLAN_PATH, installAddressPath(ADDRESS), installAddressPath('npx -y @scope/pkg --flag=a&b')]) {
    assert.equal(safeReturnPath(path), path);
    assert.equal(new URLSearchParams(loginHref(path).split('?')[1]).get('next'), path);
  }
  for (const bad of [
    '/install/', '/install/x', `${PLAN_PATH}/x`, `${PLAN_PATH}?token=a`, '/install/../admin', '/install?address=', '/install?address=a&client=b', '/install?address=a#b',
    '/install?address=a b', '/install?next=//evil.example', '//install', '/installx', 'https://evil.example/install', '/install\n', '/settings', '', null, undefined,
  ]) assert.equal(safeReturnPath(bad), null, String(bad));
  assert.equal(loginHref('/settings'), '/login');
});

test('로그인이 풀린 화면은 지금 자리를 로그인 화면에 알린다(로그인 화면·공개 화면 제외)', async () => {
  const before = { fetch: globalThis.fetch, window: (globalThis as { window?: unknown }).window };
  const cases: Array<[string, boolean, string]> = [
    [PLAN_PATH, true, `/login?next=${encodeURIComponent(PLAN_PATH)}`],
    ['/login', true, ''],
    ['/shared/task/x', true, ''],
    [PLAN_PATH, false, ''],
  ];
  try {
    for (const [pathname, redirectOnUnauthorized, href] of cases) {
      const location = { pathname, href: '' };
      Object.assign(globalThis, { window: { location } });
      globalThis.fetch = (async () => Response.json({ error: { message: 'x' } }, { status: 401 })) as typeof fetch;
      await assert.rejects(ApiClient.get('/api/install/plans/x', { redirectOnUnauthorized }));
      assert.equal(location.href, href, `${pathname} ${redirectOnUnauthorized}`);
      if (redirectOnUnauthorized) {
        location.href = '';
        await assert.rejects(ApiClient.download('/api/files/x', 'x'));
        assert.equal(location.href, pathname === '/login' ? '' : `/login?next=${encodeURIComponent(pathname)}`);
      }
    }
  } finally {
    Object.assign(globalThis, before);
  }
});

test('로그인하지 않았으면 설치 화면은 로그인을 안내하고, 로그인하면 채워 둔 주소로 돌아온다', async () => {
  useAppStore.setState({ authResolved: true, auth: { currentUser: null, isGuestMode: true } });
  const v = await mount(<InstallPage initialAddress={ADDRESS} />);
  const link = () => v.byText<HTMLAnchorElement>('a', m.connection.signIn);
  try {
    assert.ok(v.text().includes(m.signInFirst));
    assert.equal(v.window.document.querySelector('textarea'), null, '적어도 보낼 수 없는 칸은 보이지 않는다');
    assert.equal(link()?.getAttribute('href'), loginHref(installAddressPath(ADDRESS)));
    assert.deepEqual(v.calls, []);
    await v.rerender(<InstallPage planId={PLAN_ID} />);
    assert.equal(link()?.getAttribute('href'), loginHref(PLAN_PATH));
    await v.rerender(<InstallPage />);
    assert.equal(link()?.getAttribute('href'), loginHref('/install'));
    // 로그인이 확인되면 설치 화면
    await act(async () => { useAppStore.setState({ auth: { currentUser: { id: '7', email: 'u@example.com', role: 'user' }, isGuestMode: false } }); });
    assert.equal(link(), undefined);
    assert.ok(v.window.document.querySelector('textarea'));
  } finally {
    await v.cleanup();
    useAppStore.setState({ authResolved: false, auth: { currentUser: null, isGuestMode: false } });
  }
});

test('로그인하면 온 화면으로 돌아간다(받지 않는 값이면 처음 화면)', async () => {
  for (const [next, expected] of [[PLAN_PATH, PLAN_PATH], [installAddressPath(ADDRESS), installAddressPath(ADDRESS)], ['//evil.example', '/']] as const) {
    const nav: string[] = [];
    const router = { push: (h: string) => nav.push(h), replace: (h: string) => nav.push(h), refresh() {}, back() {}, forward() {}, prefetch() {} };
    const v = await mount(
      <AppRouterContext.Provider value={router as never}><LoginPage /></AppRouterContext.Provider>,
      { 'GET /api/setup/status': () => ok({ setupNeeded: false }), 'POST /api/auth/login': () => ok({}), 'GET /api/auth/me': () => ok({ user: null }) },
      { url: `http://localhost/login?next=${encodeURIComponent(next)}` },
    );
    try {
      await v.type(v.window.document.querySelector<HTMLInputElement>('input[type="email"]')!, 'u@example.com');
      await v.type(v.window.document.querySelector<HTMLInputElement>('input[type="password"]')!, 'pw');
      await v.click(v.window.document.querySelector('button[type="submit"]')!);
      await v.until(() => nav.length > 0, '이동');
      assert.deepEqual(nav, [expected]);
    } finally {
      await v.cleanup();
    }
  }
});
