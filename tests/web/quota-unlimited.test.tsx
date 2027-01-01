/** 사용량 한도가 없을 때의 화면 — 사용량 화면은 쓴 양만 보이고, 관리자 시스템 설정은 0 이 제한 없음임을 적는다. */
import { fail, mount, ok, type Routes } from './install-harness';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import ko from '../../apps/web/messages/ko.json';
import { useAppStore } from '../../apps/web/lib/store';
import UsagePage from '../../apps/web/app/(workspace)/usage/page';
import { SystemTokenMonitor } from '../../apps/web/components/admin/system-token-monitor';
import SystemSettingsPage from '../../apps/web/app/(workspace)/admin/system-settings/page';

const u = ko.usage;

function Providers({ children }: { children?: ReactNode }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } }));
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  return (
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value="/usage">
        <SearchParamsContext.Provider value={new URLSearchParams() as never}>
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        </SearchParamsContext.Provider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>
  );
}

const signIn = (role: string) =>
  useAppStore.setState({ authResolved: true, auth: { currentUser: { id: '7', email: 'name@example.com', name: 'a', role } } } as never);

const win = (used: number, limit: number, granted = 0) => ({ used, limit, granted, remaining: limit > 0 ? Math.max(0, limit - used) : null, resetAt: Date.now() + 3_600_000 });
const usageRoutes = (hourly: object, weekly: object): Routes => ({
  'GET /api/usage/quota': () => ok({ quota: { hourly, weekly }, weeklyBucket: '1' }),
  'GET /api/usage/cost': () => fail(500, 'INTERNAL', 'x'),
});

test('한도가 없으면 쓴 양과 "제한 없음"을 보이고, 막힌다는 말·막대·증액 단추는 없다', async () => {
  signIn('user');
  const v = await mount(<Providers><UsagePage /></Providers>, usageRoutes(win(1234567, 0), win(7654321, 0)));
  try {
    await v.until(() => v.text().includes(u.quotaUnlimitedNote), '한도 없음 안내');
    assert.ok(v.text().includes(`1,234,567 · ${u.quotaUnlimited}`));
    assert.ok(v.text().includes(`7,654,321 · ${u.quotaUnlimited}`));
    for (const gone of [u.quotaSubtitle, u.quotaExceeded, u.quotaRequestMore, '/ 0', '(0%)']) assert.ok(!v.text().includes(gone), gone);
  } finally {
    await v.cleanup();
  }
});

test('한쪽에만 한도가 있으면 그쪽은 막대, 다른 쪽은 "제한 없음"', async () => {
  signIn('user');
  const v = await mount(<Providers><UsagePage /></Providers>, usageRoutes(win(50, 0), win(250, 1000)));
  try {
    await v.until(() => v.text().includes('250 / 1,000 (25%)'), '주간 막대');
    assert.ok(v.text().includes(`50 · ${u.quotaUnlimited}`));
    assert.ok(v.text().includes(u.quotaSubtitle));
    assert.ok(!v.text().includes(u.quotaExceeded));
  } finally {
    await v.cleanup();
  }
});

test('증액은 승인된 추가분을 뺀 기본 한도의 절반을 청한다', async () => {
  signIn('user');
  const v = await mount(<Providers><UsagePage /></Providers>, { ...usageRoutes(win(0, 0), win(1400, 1500, 500)), 'POST /api/usage/overage-requests': () => ok({ request: null }) });
  try {
    await v.until(() => v.text().includes('1,400 / 1,500'), '주간 막대');
    v.byText('button', u.quotaRequestMore)?.click();
    await v.until(() => v.calls.some((c) => c.method === 'POST'), '증액 요청');
    assert.deepEqual(v.calls.find((c) => c.method === 'POST')?.body, { window: 'weekly', requestedAmount: 500 });
  } finally {
    await v.cleanup();
  }
});

test('관리자 시스템 설정 — 두 토큰 한도에만 "0 = 제한 없음"을 적는다', async () => {
  signIn('admin');
  const row = (key: string, value: string) => ({ key, group: 'llm', secret: false, requiresRestart: false, source: 'default', isSet: false, value });
  const settings = [row('LLM_HOURLY_TOKEN_LIMIT', '0'), row('LLM_WEEKLY_TOKEN_LIMIT', '0'), row('QUOTA_FAIL_MODE', 'open')];
  const v = await mount(<Providers><SystemSettingsPage /></Providers>, { 'GET /api/admin/system-settings': () => ok({ settings }) });
  try {
    await v.until(() => v.text().includes('QUOTA_FAIL_MODE'), '설정 목록');
    const noted = [...v.window.document.querySelectorAll('code')]
      .filter((c) => c.parentElement?.textContent?.includes(ko.adminSystemSettings.zeroIsUnlimited)).map((c) => c.textContent);
    assert.deepEqual(noted, ['LLM_HOURLY_TOKEN_LIMIT', 'LLM_WEEKLY_TOKEN_LIMIT']);
  } finally {
    await v.cleanup();
  }
});

test('관리자 서버 사용량 — 한도가 있는 창은 막대, 없는 창은 쓴 양과 "제한 없음"', async () => {
  signIn('admin');
  for (const [hourly, weekly, shown, unlimited] of [
    [win(50, 0), win(250, 1000), '250 / 1,000 (25%)', 1],
    [win(50, 0), win(250, 0), `250 · ${u.quotaUnlimited}`, 2],
  ] as const) {
    const v = await mount(<Providers><SystemTokenMonitor /></Providers>, {
      'GET /api/monitoring/quota': () => ok({ hourly, weekly }),
      'GET /api/monitoring/usage/daily': () => fail(500, 'INTERNAL', 'x'),
      'GET /api/monitoring/usage/hourly': () => fail(500, 'INTERNAL', 'x'),
    });
    try {
      await v.until(() => v.text().includes(shown), '주간');
      assert.ok(v.text().includes(`50 · ${u.quotaUnlimited}`));
      assert.equal(v.text().split(u.quotaUnlimited).length - 1, unlimited);
    } finally {
      await v.cleanup();
    }
  }
});
