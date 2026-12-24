/**
 * 로그인한 뒤 돌아가기 — 어디로 돌아갈 수 있는지(lib/login-return), 로그인이 풀린 화면이 자기 자리를 알리는지(ApiClient),
 * 로그인 화면과 설치 화면이 그 값을 쓰는지.
 */
import { ADDRESS, PLAN_ID, fail, mount, ok, type View } from './install-harness';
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
  // 설정은 보안 탭만 — 소셜 로그인으로 본인을 확인한 뒤 새 비밀번호를 정하러 돌아온다
  assert.equal(safeReturnPath('/settings?tab=security'), '/settings?tab=security');
  for (const bad of [
    '/install/', '/install/x', `${PLAN_PATH}/x`, `${PLAN_PATH}?token=a`, '/install/../admin', '/install?address=', '/install?address=a&client=b', '/install?address=a#b',
    '/install?address=a b', '/install?next=//evil.example', '//install', '/installx', 'https://evil.example/install', '/install\n', '/settings', '/settings?tab=model', '/settings?tab=security&x=1', '/settings?tab=security#a', '', null, undefined,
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
    assert.ok(v.window.document.querySelector('textarea') === null, '적어도 보낼 수 없는 칸은 보이지 않는다');
    assert.equal(link()?.getAttribute('href'), loginHref(installAddressPath(ADDRESS)));
    assert.deepEqual(v.calls, []);
    await v.rerender(<InstallPage planId={PLAN_ID} />);
    assert.equal(link()?.getAttribute('href'), loginHref(PLAN_PATH));
    await v.rerender(<InstallPage />);
    assert.equal(link()?.getAttribute('href'), loginHref('/install'));
    // 로그인이 확인되면 설치 화면
    await act(async () => { useAppStore.setState({ auth: { currentUser: { id: '7', email: 'u@example.com', role: 'user' }, isGuestMode: false } }); });
    assert.ok(link() === undefined);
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
      {
        'GET /api/setup/status': () => ok({ setupNeeded: false }),
        'GET /api/auth/providers': () => ok({ providers: [] }),
        'POST /api/auth/login': () => ok({}),
        'GET /api/auth/me': () => ok({ user: null }),
      },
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

function mountLogin(providers: () => Response | Promise<Response>, search = '') {
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {}, bfcacheId: 'login' };
  return mount(
    <AppRouterContext.Provider value={router}><LoginPage /></AppRouterContext.Provider>,
    { 'GET /api/setup/status': () => ok({ setupNeeded: false }), 'GET /api/auth/providers': providers },
    { url: `http://localhost/login${search}` },
  );
}

function oauthLinks(view: View) {
  return [...view.window.document.querySelectorAll<HTMLAnchorElement>('a[href^="/api/auth/login/"]')]
    .map(link => [link.textContent?.trim(), link.getAttribute('href')]);
}

function assertPasswordLoginWithoutOAuth(view: View) {
  assert.deepEqual(oauthLinks(view), []);
  assert.ok(view.byText('span', ko.auth.login.or) === undefined);
  assert.ok(view.window.document.querySelector('form input[type="email"]'));
  assert.ok(view.window.document.querySelector('form input[type="password"]'));
  assert.equal(view.button(ko.auth.login.submit).disabled, false);
}

test('설정된 Google과 Kakao만 표시하고 SSO 쿼리를 유지한다', async () => {
  const view = await mountLogin(() => ok({ providers: ['google', 'kakao'] }), '?client=bench');
  try {
    assert.deepEqual(oauthLinks(view), [
      ['Google', '/api/auth/login/google?client=bench'],
      ['Kakao', '/api/auth/login/kakao?client=bench'],
    ]);
    assert.ok(view.byText('span', ko.auth.login.or));
  } finally {
    await view.cleanup();
  }
});

test('제공자 목록을 기다리는 동안에도 이메일로 로그인할 수 있다', async () => {
  const { promise, resolve } = Promise.withResolvers<Response>();
  const view = await mountLogin(() => promise);
  try {
    assertPasswordLoginWithoutOAuth(view);
    resolve(ok({ providers: ['google'] }));
    await view.until(() => oauthLinks(view).length === 1, 'Google 로그인 표시');
    assert.deepEqual(oauthLinks(view), [['Google', '/api/auth/login/google']]);
  } finally {
    resolve(ok({ providers: [] }));
    await view.cleanup();
  }
});

test('제공자 조회 실패 시 이메일 로그인과 게스트 진입을 유지한다', async () => {
  const view = await mountLogin(() => fail(503, 'SERVICE_UNAVAILABLE', '목록을 불러올 수 없습니다'));
  try {
    assert.ok(view.calls.some(call => call.method === 'GET' && call.path === '/api/auth/providers'));
    assertPasswordLoginWithoutOAuth(view);
    assert.equal(view.button(ko.auth.login.continueAsGuest).disabled, false);
  } finally {
    await view.cleanup();
  }
});

test('설정된 제공자가 0개면 OAuth 구분선을 숨긴다', async () => {
  const view = await mountLogin(() => ok({ providers: [] }));
  try {
    assertPasswordLoginWithoutOAuth(view);
  } finally {
    await view.cleanup();
  }
});

test('비밀번호가 거절되면(401) 소셜 로그인 길을 안내하고, 다른 실패나 제공자 0개면 안내하지 않는다', async () => {
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  const hint = (providers: string) => ko.auth.login.socialLoginHint.replace('{providers}', providers);
  const cases = [
    { providers: ['google', 'kakao'], login: () => fail(401, 'UNAUTHORIZED', '이메일 또는 비밀번호가 올바르지 않습니다'), shown: true },
    { providers: ['google', 'kakao'], login: () => fail(500, 'INTERNAL_ERROR', '로그인 처리 중 오류가 발생했습니다'), shown: false },
    { providers: [], login: () => fail(401, 'UNAUTHORIZED', '이메일 또는 비밀번호가 올바르지 않습니다'), shown: false },
  ];
  for (const { providers, login, shown } of cases) {
    const v = await mount(
      <AppRouterContext.Provider value={router as never}><LoginPage /></AppRouterContext.Provider>,
      { 'GET /api/setup/status': () => ok({ setupNeeded: false }), 'GET /api/auth/providers': () => ok({ providers }), 'POST /api/auth/login': login },
      { url: 'http://localhost/login' },
    );
    try {
      assert.equal(v.text().includes(hint('Google · Kakao')), false, '누르기 전에는 보이지 않는다');
      await v.type(v.window.document.querySelector<HTMLInputElement>('input[type="email"]')!, 'u@example.com');
      await v.type(v.window.document.querySelector<HTMLInputElement>('input[type="password"]')!, 'pw');
      await v.click(v.window.document.querySelector('button[type="submit"]')!);
      await v.until(() => v.window.document.querySelector('.bg-danger-soft') !== null, '오류 표시');
      assert.equal(v.text().includes(hint('Google · Kakao')), shown);
    } finally {
      await v.cleanup();
    }
  }
});

test('알 수 없는 제공자 ID와 중복 ID를 무시한다', async () => {
  const view = await mountLogin(() => ok({ providers: ['unknown', 'github', 'constructor', 'github'] }));
  try {
    assert.deepEqual(oauthLinks(view), [['GitHub', '/api/auth/login/github']]);
  } finally {
    await view.cleanup();
  }
});
