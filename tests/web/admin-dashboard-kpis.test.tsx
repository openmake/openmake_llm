/**
 * 관리자 대시보드(시안 v2) — 숫자 카드·차트는 지금 받는 API 응답에 값이 있을 때만 그린다.
 * 지난주 대비 추세·스파크라인은 기간 비교 데이터가 없어 그리지 않는다(가짜 수치 금지).
 */
import { mount, ok, type Routes } from './install-harness';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import ko from '../../apps/web/messages/ko.json';
import AdminPage from '../../apps/web/app/(workspace)/admin/page';

const a = ko.admin;

function Providers({ children }: { children?: ReactNode }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } }));
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  return (
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value="/admin">
        <SearchParamsContext.Provider value={new URLSearchParams() as never}>
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        </SearchParamsContext.Provider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>
  );
}

const users = [
  { id: '1', email: 'root@example.test', role: 'admin', is_active: true, created_at: '2026-12-01T00:00:00Z', last_login: '2026-12-10T00:00:00Z' },
  { id: '2', email: 'kim@example.test', role: 'user', is_active: false, created_at: '2026-12-02T00:00:00Z', last_login: null },
];
const base: Routes = {
  'GET /api/admin/users': () => ok({ users }),
  'GET /api/admin/users/stats': () => ok({ totalUsers: 1284, activeUsers: 312 }),
  'GET /api/admin/stats': () => ok({ today_queries: 8431 }),
};

test('지표 응답이 비어 있으면 SLO 카드·차트를 그리지 않고 상태 화면 카드만 둔다', async () => {
  const v = await mount(<Providers><AdminPage /></Providers>, {
    ...base,
    'GET /api/metrics/slo': () => ok({ evaluations: [
      { sloId: 'chat_ttft_p95', windowHours: 168, sliValue: null, state: 'insufficient', target: 0.95 },
      { sloId: 'chat_availability', windowHours: 720, sliValue: null, state: 'insufficient', target: 0.99 },
    ] }),
    'GET /api/metrics/analytics/daily-conversations': () => ok({ daily: [] }),
    'GET /api/metrics/analytics/model-usage': () => ok({ models: [] }),
  });
  try {
    await v.until(() => v.text().includes('1,284'), '총 사용자 수');
    const kpis = v.window.document.querySelector('[data-testid="admin-kpis"]')!;
    assert.ok(kpis.textContent!.includes(a.stats.activeSub.replace('{count}', '312')), '활성 사용자는 총 사용자 카드의 보조 줄');
    assert.ok(kpis.textContent!.includes('8,431'));
    assert.ok(!kpis.textContent!.includes(a.stats.ttftP95), '표본 부족이면 첫 토큰 카드 없음');
    assert.ok(!kpis.textContent!.includes(a.stats.errorRate));
    assert.ok(kpis.querySelector('a[href="/admin/metrics"]'), '상태 화면으로 가는 카드');
    assert.equal(v.window.document.querySelector('[data-testid="admin-daily-chart"]'), null);
    assert.equal(v.window.document.querySelector('[data-testid="admin-model-share"]'), null);
    // 최근 사용자는 Astryx 표 — 역할 배지·상태 점·행 동작 이름
    const table = v.window.document.querySelector('table')!;
    assert.ok(table.textContent!.includes('root@example.test'));
    assert.equal(table.querySelectorAll(`button[aria-label="${a.col.edit}"]`).length, 2);
    assert.deepEqual([...table.querySelectorAll('[data-tone]')].map((b) => b.getAttribute('data-tone')), ['accent', 'neutral']);
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('SLO·일별·모델 응답에 값이 있으면 첫 토큰·오류율 카드와 막대를 그린다', async () => {
  const v = await mount(<Providers><AdminPage /></Providers>, {
    ...base,
    'GET /api/metrics/slo': () => ok({ evaluations: [
      { sloId: 'chat_ttft_p95', windowHours: 168, sliValue: 0.97, state: 'ok', target: 0.95, detail: { thresholdMs: 3000, p95Ms: 1240 } },
      { sloId: 'chat_availability', windowHours: 720, sliValue: 0.988, state: 'critical', target: 0.99 },
    ] }),
    'GET /api/metrics/analytics/daily-conversations': () => ok({ daily: [
      { date: '2026-12-09', messages: 40, sessions: 5 }, { date: '2026-12-10', messages: 60, sessions: 7 }, { date: '2026-12-11', messages: 20, sessions: 3 },
    ] }),
    'GET /api/metrics/analytics/model-usage': () => ok({ models: [{ model: 'qwen3.8-flash-next', count: 75 }, { model: 'gemini:flash', count: 25 }] }),
  });
  try {
    await v.until(() => !!v.window.document.querySelector('[data-testid="admin-daily-chart"]'), '일별 막대');
    const kpis = v.window.document.querySelector('[data-testid="admin-kpis"]')!;
    assert.ok(kpis.textContent!.includes(a.stats.secondsValue.replace('{value}', '1.2')), '첫 토큰 p95 = detail.p95Ms');
    assert.ok(kpis.textContent!.includes('1.2%'), '오류율 = 1 - 가용성');
    assert.ok(kpis.textContent!.includes(a.stats.belowTarget), '목표 미달 표시');
    assert.equal(kpis.querySelectorAll('a[href="/admin/slo"]').length, 2);
    assert.equal(kpis.querySelector('a[href="/admin/metrics"]'), null);

    const chart = v.window.document.querySelector('[data-testid="admin-daily-chart"]')!;
    const bars = [...chart.querySelectorAll('rect')];
    assert.equal(bars.length, 3);
    assert.ok(bars[2].getAttribute('class')!.includes('fill-accent') && !bars[2].getAttribute('class')!.includes('/'), '마지막 막대만 진하게');
    assert.ok(chart.textContent!.includes(a.charts.total.replace('{count}', '120')));
    const share = v.window.document.querySelector('[data-testid="admin-model-share"]')!;
    assert.ok(share.textContent!.includes('qwen3.8-flash-next') && share.textContent!.includes('75%'));
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});
