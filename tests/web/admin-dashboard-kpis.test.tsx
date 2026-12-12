/**
 * 관리자 대시보드(시안 v2) — 숫자 카드·차트는 지금 받는 API 응답에 값이 있을 때만 그린다.
 * 지난주 대비 추세·스파크라인은 서버가 비교 값을 주는 "오늘 요청"에만 그린다(AD2) — 나머지 카드는 기간 비교 데이터가 없어 그리지 않는다(가짜 수치 금지).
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

/** 오늘(브라우저 날짜)에서 n 일 전 — 차트 칸은 오늘에서 거슬러 14일이라 시험 날짜도 오늘 기준으로 만든다 */
function daysAgo(n: number): string {
  const d = new Date();
  d.setDate(d.getDate() - n);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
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
    // 값 대신 문구("상태 보기")를 두는 카드만 링크 글자(14px · 강조색 · 화살표)
    const label = kpis.querySelector('a[href="/admin/metrics"] [data-kpi-link]')!;
    assert.ok(label && label.textContent!.includes(a.stats.viewSystem), '상태 보기 링크 글자');
    const labelCls = (label.getAttribute('class') ?? '').split(/\s+/);
    assert.ok(labelCls.includes('text-sm') && labelCls.includes('text-accent') && !labelCls.includes('text-[26px]'), `링크 글자: ${label.getAttribute('class')}`);
    assert.ok(label.querySelector('svg'), '화살표');
    // 모바일도 두 열(시안 .x-app.m .x-kpis 1fr 1fr) — 한 열로 쌓지 않는다
    const kpiCls = (kpis.getAttribute('class') ?? '').split(/\s+/);
    assert.ok(kpiCls.includes('grid-cols-2') && kpiCls.includes('lg:grid-cols-4'), `숫자 카드 격자: ${kpis.getAttribute('class')}`);
    assert.ok(!kpiCls.includes('grid-cols-1'), '모바일 한 열 아님');
    assert.equal(v.window.document.querySelector('[data-testid="admin-daily-chart"]'), null);
    assert.equal(v.window.document.querySelector('[data-testid="admin-model-share"]'), null);
    // 최근 사용자는 Astryx 표 — 역할은 글자, 상태는 점이 든 배지(시안 v2 .x-table · 감사 AD7), 행 동작 이름
    const table = v.window.document.querySelector('table')!;
    assert.ok(table.textContent!.includes('root@example.test'));
    assert.equal(table.querySelectorAll(`button[aria-label="${a.col.edit}"]`).length, 2);
    assert.deepEqual([...table.querySelectorAll('[data-tone]')].map((b) => b.getAttribute('data-tone')), ['success', 'danger']);
    // 표 머리의 숨김 글자(absolute)는 표를 감싼 카드가 기준 — 좁은 폭(320)에서 표가 넘쳐도 쪽 틀을 가로로 밀지 않는다
    assert.ok(table.querySelector('th .sr-only'), '동작 열 머리는 숨김 글자');
    const card = table.closest('[class~="overflow-hidden"]');
    assert.ok(card && (card.getAttribute('class') ?? '').split(/\s+/).includes('relative'), `표 카드가 absolute 의 기준: ${card?.getAttribute('class')}`);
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
    // 값이 있는 날만 온다(9일 전 · 2일 전 · 오늘) — 빈 날도 칸을 차지해 막대 사이가 벌어진다
    'GET /api/metrics/analytics/daily-conversations': () => ok({ daily: [
      { date: daysAgo(9), messages: 40, sessions: 5 }, { date: daysAgo(2), messages: 60, sessions: 7 }, { date: daysAgo(0), messages: 20, sessions: 3 },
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
    // 값이 있는 링크 카드는 숫자 그대로(26px) — 링크 글자는 값 대신 문구를 둘 때만(v1.173.4 회귀: href 만 보고 SLO 값을 14px 파란 글자로 그렸다)
    const cls = (el: Element | null | undefined) => (el?.getAttribute('class') ?? '').split(/\s+/);
    const valueOf = (card: Element) => [...card.querySelectorAll('p')][1];
    const [ttftCard, errCard] = [...kpis.querySelectorAll('a[href="/admin/slo"]')];
    for (const [card, text] of [[ttftCard, a.stats.secondsValue.replace('{value}', '1.2')], [errCard, '1.2%']] as const) {
      const value = valueOf(card);
      assert.equal(value.textContent, text);
      assert.ok(cls(value).includes('text-[26px]') && cls(value).includes('font-semibold'), `값 숫자 26px: ${value.getAttribute('class')}`);
      assert.ok(!value.hasAttribute('data-kpi-link') && !cls(value).includes('text-accent') && !value.querySelector('svg'), '링크 글자 · 화살표 아님');
    }
    assert.ok(cls(valueOf(errCard)).includes('text-danger'), '목표 미달(critical) 값은 빨강');
    assert.ok(cls(valueOf(ttftCard)).includes('text-fg') && !cls(valueOf(ttftCard)).includes('text-danger'), '목표 안(ok) 값은 기본 색');

    const chart = v.window.document.querySelector('[data-testid="admin-daily-chart"]')!;
    const bars = [...chart.querySelectorAll('rect')];
    assert.deepEqual(bars.map((r) => r.getAttribute('data-date')), [daysAgo(9), daysAgo(2), daysAgo(0)], '값이 있는 날만 막대');
    // 14칸(폭 640) — 칸 폭 640/14, 막대는 칸의 60%. 막대 자리는 날짜 칸 번호(13 - 며칠 전)
    const slot = 640 / 14;
    for (const [bar, ago] of [[bars[0], 9], [bars[1], 2], [bars[2], 0]] as const) {
      assert.ok(Math.abs(Number(bar.getAttribute('width')) - slot * 0.6) < 0.01, `막대 폭 ${bar.getAttribute('width')}`);
      assert.ok(Math.abs(Number(bar.getAttribute('x')) - ((13 - ago) * slot + slot * 0.2)) < 0.01, `${ago}일 전 막대 자리 ${bar.getAttribute('x')}`);
    }
    assert.ok(bars[2].getAttribute('class')!.includes('fill-accent') && !bars[2].getAttribute('class')!.includes('/'), '마지막 칸(오늘)만 진하게');
    assert.ok(bars[0].getAttribute('class')!.includes('fill-accent/35'));
    assert.ok(chart.textContent!.includes(daysAgo(13).slice(5)) && chart.textContent!.includes(daysAgo(0).slice(5)), '축 글자는 첫 칸(13일 전) · 끝 칸(오늘)');
    assert.ok(chart.textContent!.includes(a.charts.total.replace('{count}', '120')));
    const share = v.window.document.querySelector('[data-testid="admin-model-share"]')!;
    assert.ok(share.textContent!.includes('qwen3.8-flash-next') && share.textContent!.includes('75%'));
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('하루치만 와도 막대 하나가 폭을 채우지 않는다 — 14칸 중 오늘 칸(F2)', async () => {
  const v = await mount(<Providers><AdminPage /></Providers>, {
    ...base,
    'GET /api/metrics/slo': () => ok({ evaluations: [] }),
    'GET /api/metrics/analytics/daily-conversations': () => ok({ daily: [{ date: daysAgo(0), messages: 4, sessions: 1 }] }),
    'GET /api/metrics/analytics/model-usage': () => ok({ models: [] }),
  });
  try {
    await v.until(() => !!v.window.document.querySelector('[data-testid="admin-daily-chart"]'), '일별 막대');
    const bars = [...v.window.document.querySelectorAll('[data-testid="admin-daily-chart"] rect')];
    assert.equal(bars.length, 1);
    const w = Number(bars[0].getAttribute('width'));
    assert.ok(w < 640 * 0.05, `막대 폭은 칸(640/14)의 60% — ${w}`);
    assert.ok(Math.abs(Number(bars[0].getAttribute('x')) - (13 * 640 / 14 + 640 / 14 * 0.2)) < 0.01, '오늘 칸 = 마지막 칸');
    // 일별 행에 queries 가 없고(이전 서버) 지난주 값도 없으면 추세 · 스파크라인을 그리지 않는다
    assert.equal(v.window.document.querySelector('[data-kpi-trend]'), null);
    assert.equal(v.window.document.querySelector('[data-kpi-spark]'), null);
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('오늘 요청 — 지난주 같은 시각까지 값이 오면 "▲ 증감률 지난주 대비", 일별 queries 로 14칸 스파크라인(AD2)', async () => {
  const v = await mount(<Providers><AdminPage /></Providers>, {
    ...base,
    'GET /api/admin/stats': () => ok({ today_queries: 8431, today_queries_prev_week: 7528 }),
    'GET /api/metrics/slo': () => ok({ evaluations: [] }),
    'GET /api/metrics/analytics/daily-conversations': () => ok({ daily: [
      { date: daysAgo(9), messages: 40, sessions: 5, queries: 18 }, { date: daysAgo(2), messages: 60, sessions: 7, queries: 30 }, { date: daysAgo(0), messages: 20, sessions: 3, queries: 10 },
    ] }),
    'GET /api/metrics/analytics/model-usage': () => ok({ models: [] }),
  });
  try {
    await v.until(() => !!v.window.document.querySelector('[data-kpi-trend]'), '추세 줄');
    const trend = v.window.document.querySelector('[data-kpi-trend]')!;
    const card = trend.closest('[data-testid="admin-kpis"] > *')!;
    assert.ok(card.textContent!.includes(a.stats.todayRequests) && card.textContent!.includes('8,431'), '오늘 요청 카드에 붙는다');
    assert.equal(trend.getAttribute('data-kpi-trend'), 'up');
    // (8431 - 7528) / 7528 = 12.0% — 10% 위는 정수
    assert.ok(trend.textContent!.includes('▲') && trend.textContent!.includes('12%') && trend.textContent!.includes(a.stats.trend.vsLastWeek), trend.textContent!);
    assert.equal(trend.querySelector('.sr-only')?.textContent?.trim(), a.stats.trend.up, '화면 낭독기는 화살표 대신 "증가"');
    assert.equal(trend.querySelector('[aria-hidden="true"]')?.textContent, '▲');
    assert.equal(trend.getAttribute('title'), a.stats.trend.todayHint, '무엇과 견주는지');
    const spark = card.querySelector('[data-kpi-spark] polyline')!;
    const pts = spark.getAttribute('points')!.split(' ');
    assert.equal(pts.length, 14, '빈 날도 0 으로 채운 14칸');
    // 값이 가장 큰 날(2일 전 30)이 가장 위(y 최소)
    const ys = pts.map((p) => Number(p.split(',')[1]));
    assert.equal(ys.indexOf(Math.min(...ys)), 11);
    assert.equal(v.window.document.querySelectorAll('[data-kpi-trend]').length, 1, '다른 카드에는 비교 값이 없어 추세가 없다');
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('좁은 폭(sm 아래)에선 최근 가입 표에서 가입일 · 마지막 로그인 열을 뺀다 — 넓은 폭은 여섯 열 그대로', async () => {
  const routes: Routes = {
    ...base,
    'GET /api/metrics/slo': () => ok({ evaluations: [] }),
    'GET /api/metrics/analytics/daily-conversations': () => ok({ daily: [] }),
    'GET /api/metrics/analytics/model-usage': () => ok({ models: [] }),
  };
  const headers = (v: Awaited<ReturnType<typeof mount>>) => [...v.window.document.querySelectorAll('table th')].map((th) => th.textContent?.trim());
  for (const narrow of [true, false]) {
    const queries: string[] = [];
    const v = await mount(<Providers><AdminPage /></Providers>, routes, {
      beforeRender: (w) => {
        (w as unknown as { matchMedia: (q: string) => unknown }).matchMedia = (q: string) => {
          queries.push(q);
          return { matches: narrow && q === '(max-width: 639.98px)', media: q, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {} };
        };
      },
    });
    try {
      await v.until(() => v.text().includes('root@example.test'), '최근 가입 표');
      assert.ok(queries.includes('(max-width: 639.98px)'), 'sm 경계(640) 아래를 묻는다');
      const th = headers(v);
      assert.ok(th.includes(a.col.email) && th.includes(a.col.role) && th.includes(a.col.status), `사용자 · 역할 · 상태는 늘: ${th.join('|')}`);
      assert.equal(th.includes(a.col.joinedAt), !narrow, `가입일 열 ${narrow ? '없음' : '있음'}`);
      assert.equal(th.includes(a.col.lastLogin), !narrow, `마지막 로그인 열 ${narrow ? '없음' : '있음'}`);
      assert.equal(v.window.document.querySelectorAll(`table button[aria-label="${a.col.edit}"]`).length, 2, '행 동작(편집 · 삭제)은 좁은 폭에도 그대로');
      // 좁은 폭의 이메일 열은 1.5 몫(1.5 / 4.5 = 33.3%) — 표 최소 폭 270 이 320 카드 안쪽(286)에 든다
      const widths = [...v.window.document.querySelectorAll<HTMLElement>('table colgroup col, table th')].map((el) => el.style.width).filter(Boolean);
      assert.ok(widths.length > 0, '열 폭 스타일');
      const pct = parseFloat(widths[0]);
      const want = narrow ? (1.5 / 4.5) * 100 : (1 / 6) * 100;
      assert.ok(Math.abs(pct - want) < 0.01, `이메일 열 폭 ${widths.join(',')} — 기대 ${want.toFixed(2)}%`);
      assert.deepEqual(v.intlErrors, []);
    } finally { await v.cleanup(); }
  }
});

