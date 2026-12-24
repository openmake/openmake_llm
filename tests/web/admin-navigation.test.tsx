import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { mount, ok, type View } from './install-harness';
import { AdminTabs } from '../../apps/web/components/hub-tabs';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';

const groups = {
  overview: ['/admin'],
  usage: ['/admin/analytics', '/admin/conversations'],
  health: ['/admin/metrics', '/admin/slo', '/admin/alerts', '/admin/mcp-monitoring'],
  ai: ['/admin/model-roles', '/admin/evaluations', '/admin/mcp-catalog', '/admin/mcp-registry', '/admin/extensions', '/admin/rsi'],
  tasks: ['/admin/agent-task-metrics', '/admin/schedules'],
  accounts: ['/admin/organizations', '/admin/users', '/admin/quota-requests', '/admin/cost-rates'],
  system: ['/admin/system-settings', '/admin/addons', '/admin/audit', '/admin/bridge-devices'],
} as const;

const addonState = (enabled: boolean) => ok({ addons: [
  { id: 'mcp-runtime', enabled },
  { id: 'extension-marketplace', enabled },
] });
const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
const hrefs = (parent: ParentNode) => [...parent.querySelectorAll('a')].map((link) => link.getAttribute('href'));

function identity(role: 'admin' | 'user') {
  useAppStore.setState({ authResolved: true, auth: { currentUser: { id: '7', email: 'a@test', name: 'a', role }, isGuestMode: false } });
}

function screen(pathname: string, client: QueryClient) {
  return (
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value={pathname}>
        <QueryClientProvider client={client}><AdminTabs /></QueryClientProvider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>
  );
}

function groupNav(view: View, group: keyof typeof groups) {
  return view.window.document.querySelector('nav[aria-label="' + ko.adminNavigation.groups[group] + '"]');
}

test('관리자 23개 경로에서 일곱 그룹을 표시하고 현재 그룹의 페이지만 보여 준다', async () => {
  identity('admin');
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  const v = await mount(screen('/admin', client), {
    'GET /api/addons': () => addonState(true),
  });
  try {
    const doc = v.window.document;
    const primary = doc.querySelector('nav[aria-label="' + ko.adminNavigation.label + '"]')!;
    // 그룹 탭은 폭과 상관없이 한 줄의 가로 탭이다(시안 v2 관리자 모바일 .x-tabs) — 좁은 폭의 선택 상자(드롭다운)는 없다
    assert.deepEqual(hrefs(primary), Object.values(groups).map(([first]) => first));
    assert.equal(primary.querySelectorAll('[class~="sm:hidden"], [class~="sm:block"]').length, 0, '폭에 따라 다른 모양으로 바꾸지 않는다');
    assert.ok(primary.querySelector('button[aria-haspopup]') === null, '선택 상자 단추 없음');
    for (const a of primary.querySelectorAll('a[href]')) assert.ok(a.getAttribute('class')?.split(/\s+/).includes('pointer-coarse:min-h-11'), `터치 높이 44: ${a.getAttribute('href')}`);
    assert.ok(groupNav(v, 'overview') === null);
    const entries = Object.entries(groups) as [keyof typeof groups, readonly string[]][];
    for (const [group, paths] of entries.filter(([key]) => key !== 'overview')) {
      for (const path of paths) {
        await v.rerender(screen(path, client));
        const current = groupNav(v, group)!;
        assert.ok(current, path);
        assert.deepEqual(hrefs(current), paths);
        assert.equal(current.querySelector('a[aria-current="page"]')?.getAttribute('href'), path);
      }
    }
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('꺼진 add-on은 관리자 링크에 표시하지 않는다(확장 현황은 늘 보인다)', async () => {
  identity('admin');
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  const v = await mount(screen('/admin/model-roles', client), {
    'GET /api/addons': () => addonState(false),
  });
  try {
    assert.deepEqual(hrefs(groupNav(v, 'ai')!), ['/admin/model-roles', '/admin/evaluations', '/admin/extensions', '/admin/rsi']);
    await v.rerender(screen('/admin/metrics', client));
    assert.deepEqual(hrefs(groupNav(v, 'health')!), ['/admin/metrics', '/admin/slo', '/admin/alerts']);
  } finally { await v.cleanup(); }
});

test('일반 사용자에게 관리 메뉴를 표시하지 않는다', async () => {
  identity('user');
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  const v = await mount(screen('/admin', client));
  try {
    assert.ok(v.window.document.querySelector('nav') === null);
  } finally { await v.cleanup(); }
});
