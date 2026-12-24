/**
 * /admin/rsi 쪽 전체 — 권한 없음, RSI 꺼짐, 아직 배포되지 않은 서버, 주소에 따른 보기.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { fail, mount, ok, type Routes } from './install-harness';
import { BASE, config, emptyMetrics, frame, killSwitch, newClient, queue, routes, testId } from './rsi-fixtures';
import AdminLayout from '../../apps/web/app/(workspace)/admin/layout';
import AdminRsiPage from '../../apps/web/app/(workspace)/admin/rsi/page';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';

const t = ko.adminRsi;
const identity = (role: 'admin' | 'user') =>
  useAppStore.setState({ authResolved: true, auth: { currentUser: { id: '7', email: 'name@example.com', name: 'a', role }, isGuestMode: false } });
const page = <AdminLayout><AdminRsiPage /></AdminLayout>;
const VIEWS = ['', 'view=rubrics', 'view=cycles', 'view=canary', 'view=metrics', 'view=lineage', 'view=settings'];

test('관리자가 아니면 화면도 없고 RSI 경로를 부르지도 않는다', async () => {
  identity('user');
  const v = await mount(frame(page, { search: 'candidate=12' }), routes());
  try {
    assert.ok(v.text().includes(ko.admin.guard.denied));
    assert.ok(!v.text().includes(t.title));
    assert.deepEqual(v.calls.filter((c) => c.path.includes('rsi')), []);
  } finally { await v.cleanup(); }
});

test('주소에 따라 보기를 바꾸고, 어느 보기에서나 전체 중단 스위치가 있다', async () => {
  identity('admin');
  const client = newClient();
  const v = await mount(frame(page, { client }), routes());
  const nav = () => v.window.document.querySelector(`nav[aria-label="${t.viewsLabel}"]`)!;
  try {
    await v.until(() => v.window.document.querySelector('[data-candidate="12"]') !== null, '후보 큐');
    assert.deepEqual([...nav().querySelectorAll('a')].map((a) => a.getAttribute('href')), VIEWS.map((s) => `/admin/rsi${s && `?${s}`}`));
    assert.equal(testId(v, 'rsi-off'), null);
    for (const [search, shown] of [
      ['view=rubrics', '행동 4'], ['view=cycles', t.cycles.runHelp], ['view=canary', t.canary.participantsHelp], ['view=metrics', t.metrics.sealedTrend], ['view=lineage', t.lineage.empty], ['view=settings', t.settings.title],
      ['candidate=12', t.detail.promptBlock], ['view=nope', t.queue.th.proposal],
    ]) {
      await v.rerender(frame(page, { client, search }));
      await v.until(() => v.text().includes(shown), search);
      assert.ok(testId(v, 'rsi-kill-switch'), search);
      assert.equal(nav().querySelector('[aria-current="page"]')?.textContent, search === 'candidate=12' ? undefined : t.views[(search.replace('view=nope', 'view=queue').slice(5)) as keyof typeof t.views]);
    }
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('RSI 가 꺼져 있으면(기본값) 꺼져 있다고 알리고 어느 보기에서도 오류를 내지 않는다', async () => {
  identity('admin');
  const off: Routes = {
    [`GET ${BASE}/config`]: () => ok(config({ enabled: false, injection_enabled: false })),
    [`GET ${BASE}/candidates`]: () => ok(queue([])),
    [`GET ${BASE}/metrics`]: () => ok({ ...emptyMetrics(), cycle_blocked: 'disabled' }),
    [`GET ${BASE}/rubrics`]: () => ok({ rubrics: [] }),
    [`GET ${BASE}/kill-switch`]: () => ok(killSwitch({ source: 'none', updatedAt: null })),
  };
  for (const search of VIEWS) {
    const v = await mount(frame(page, { search }), routes(off));
    try {
      await v.until(() => testId(v, 'rsi-off') !== null && !v.text().includes(t.state.loading), search);
      assert.ok(testId(v, 'rsi-off')!.textContent!.includes(t.offNotice));
      assert.equal(testId(v, 'rsi-off')!.querySelector('a')!.getAttribute('href'), '/admin/system-settings');
      assert.equal(v.window.document.querySelector('[role="alert"]'), null, search);
      assert.deepEqual(v.intlErrors, []);
    } finally { await v.cleanup(); }
  }
});

test('아직 배포되지 않은 서버(모두 404)는 오류가 아니라 빈 상태다', async () => {
  identity('admin');
  const missing = Object.fromEntries(['config', 'kill-switch', 'candidates', 'candidates/12', 'metrics', 'rubrics'].map((p) => [`GET ${BASE}/${p}`, () => fail(404, 'NOT_FOUND', 'Not Found')]));
  for (const search of [...VIEWS, 'candidate=12']) {
    const v = await mount(frame(page, { search }), routes(missing));
    try {
      await v.until(() => v.text().includes(t.kill.unavailable) && !v.text().includes(t.state.loading), search);
      assert.equal(v.window.document.querySelector('[role="alert"]'), null, search);
      assert.equal(testId(v, 'rsi-off'), null, '모르는 상태를 꺼짐이라고 하지 않는다');
      assert.ok(!v.text().includes('Not Found'), search);
      assert.deepEqual(v.intlErrors, []);
    } finally { await v.cleanup(); }
  }
});
