/**
 * 자기 개선에서 확인하지 않은 일 — `/admin/rsi` 맨 위 띠, 사이드바와 관리자 탭의 수, 그리고 켜기 전에 알리는 같은 모델 안내.
 * 서버는 어디까지 확인했는지 모른다: 확인을 누르면 `seen_through` 를 계정마다 이 브라우저에 두고 다음에 `since` 로 보낸다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { fail, mount, ok, type Routes, type View } from './install-harness';
import { BASE, config, frame, routes, testId } from './rsi-fixtures';
import AdminRsiPage from '../../apps/web/app/(workspace)/admin/rsi/page';
import SystemSettingsPage from '../../apps/web/app/(workspace)/admin/system-settings/page';
import { Sidebar } from '../../apps/web/components/sidebar';
import { AdminTabs } from '../../apps/web/components/hub-tabs';
import type { RsiEvents } from '../../apps/web/lib/rsi-admin';
import { useAppStore } from '../../apps/web/lib/store';
import de from '../../apps/web/messages/de.json';
import en from '../../apps/web/messages/en.json';
import ja from '../../apps/web/messages/ja.json';
import ko from '../../apps/web/messages/ko.json';
import zh from '../../apps/web/messages/zh.json';

const t = ko.adminRsi;
const EVENTS = `GET ${BASE}/events`;
const THROUGH = '2026-12-25T01:20:00.123456Z';
const unseen = (over: Partial<RsiEvents> = {}): RsiEvents => ({
  events: [
    { candidate_id: '21', kind: 'demoted', at: THROUGH, step: 'canary:all', reasons: ['success_drop'] },
    { candidate_id: '22', kind: 'evidence_lost', at: '2026-12-24T01:20:00.000001Z', step: 'active', reasons: ['evidence_withdrawn'] },
  ],
  expiring: [{ candidate_id: '23', step: 'canary:opt_in', expires_at: '2027-01-20T00:00:00.000Z' }],
  unread: 9, seen_through: THROUGH, ...over,
});
const NOTHING: RsiEvents = { events: [], expiring: [], unread: 0, seen_through: null };
/** 확인한 뒤의 물음에는 아무것도 없는 서버 */
const server: Routes = { [EVENTS]: (c) => ok(c.path.includes('since=') ? NOTHING : unseen()) };
const identity = (role: 'admin' | 'user', id = '7') =>
  useAppStore.setState({ authResolved: true, sidebarCollapsed: false, auth: { currentUser: { id, email: 'name@example.com', name: 'a', role }, isGuestMode: false } });
const press = (v: View, el: HTMLElement) => act(async () => { el.dispatchEvent(new v.window.MouseEvent('click', { bubbles: true, cancelable: true })); });
const asked = (v: View) => v.calls.filter((c) => c.path.startsWith(`${BASE}/events`)).map((c) => c.path);

test('띠: 자동으로 일어난 일과 곧 만료될 지침을 화면의 말로 적고, 확인하면 다음부터 그 뒤의 것만 묻는다', async () => {
  identity('admin');
  const v = await mount(frame(<><Sidebar /><AdminRsiPage /></>), routes(server));
  try {
    await v.until(() => testId(v, 'rsi-events') !== null, '띠');
    const band = testId(v, 'rsi-events')!;
    for (const said of [t.events.title.replace('{count}', '9'), t.events.kinds.demoted, t.reasons.success_drop, t.events.kinds.evidence_lost, t.reasons.evidence_withdrawn, t.events.more.replace('{count}', '6')]) {
      assert.ok(band.textContent!.includes(said), `${said} — ${band.textContent}`);
    }
    assert.ok(band.textContent!.includes('2027'), '만료일');
    assert.deepEqual([...band.querySelectorAll('li a')].map((a) => a.getAttribute('href')), ['23', '21', '22'].map((id) => `/admin/rsi?candidate=${id}`));
    const badge = () => v.window.document.querySelector(`aside [title="${ko.nav.rsiUnread.replace('{count}', '9')}"]`);
    assert.equal(badge()?.textContent, '9', '사이드바의 관리자 메뉴');
    assert.equal(badge()?.closest('a')?.getAttribute('href'), '/admin');
    // 띠와 사이드바와 탭이 한 번만 묻는다
    assert.deepEqual(asked(v), [`${BASE}/events`]);

    await press(v, v.byText('button', t.events.confirm)!);
    await v.until(() => testId(v, 'rsi-events') === null && badge() === null, '확인한 뒤');
    assert.equal(asked(v).at(-1), `${BASE}/events?since=${encodeURIComponent(THROUGH)}`);
    assert.equal(v.window.localStorage.getItem('omk_rsi_events_seen:7'), THROUGH);
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('확인한 때는 계정마다 따로 두고, 저장소를 쓸 수 없으면 띠가 남는다', async () => {
  identity('admin', '8');
  const v = await mount(frame(<AdminRsiPage />), routes(server), { beforeRender: (w) => {
    w.localStorage.setItem('omk_rsi_events_seen:7', THROUGH);
    w.Storage.prototype.setItem = () => { throw new Error('QuotaExceeded'); };
  } });
  try {
    await v.until(() => testId(v, 'rsi-events') !== null, '다른 계정이 확인한 것은 이 계정의 것이 아니다');
    await press(v, v.byText('button', t.events.confirm)!);
    await v.settle();
    assert.ok(testId(v, 'rsi-events') !== null);
  } finally { await v.cleanup(); }
});

test('없거나, 아직 이 경로가 없는 서버거나, 읽지 못하면 띠도 수도 없다. 관리자가 아니면 묻지 않는다', async () => {
  for (const [role, reply] of [['admin', () => ok(NOTHING)], ['admin', () => fail(404, 'NOT_FOUND', 'x')], ['admin', () => fail(500, 'INTERNAL', 'x')], ['user', () => ok(unseen())]] as const) {
    identity(role);
    const v = await mount(frame(<><Sidebar /><AdminTabs /></>), routes({ [EVENTS]: reply }));
    try {
      await v.until(() => role === 'user' || asked(v).length > 0, '물어봄');
      await v.settle();
      assert.ok(testId(v, 'rsi-events') === null);
      assert.ok(v.window.document.querySelector(`[title^="${ko.nav.rsiUnread.split('{')[0]}"]`) === null);
      assert.equal(asked(v).length > 0, role === 'admin');
      assert.ok(!v.text().includes('· 0'));
    } finally { await v.cleanup(); }
  }
});

test('관리자 탭은 묶음과 자기 개선 탭에 같은 수를 적고, 다섯 언어의 글이 모두 있다', async () => {
  identity('admin');
  for (const [locale, messages] of Object.entries({ ko, en, ja, zh, de })) {
    const v = await mount(frame(<><AdminTabs /><AdminRsiPage /></>), routes({ ...server, [`GET ${BASE}/config`]: () => ok(config({ enabled: false, cycle_enabled: false, same_model_critic: true })) }), { locale, messages });
    try {
      await v.until(() => testId(v, 'rsi-events') !== null && testId(v, 'rsi-same-model') !== null, locale);
      for (const name of [messages.adminNavigation.groups.ai, messages.nav.items.rsiAdmin]) assert.ok(v.text().includes(`${name} · 9`), `${locale} ${name}`);
      assert.ok(testId(v, 'rsi-same-model')!.textContent!.includes(messages.adminRsi.cycles.sameModelAhead));
      assert.deepEqual(v.intlErrors, [], locale);
    } finally { await v.cleanup(); }
  }
});

test('같은 모델: 사이클을 켜기 전에 알리고, 켜진 뒤 사이클 보기에서는 실행 카드가 한 번만 말한다', async () => {
  identity('admin');
  const shown = async (search: string, over: Parameters<typeof config>[0]) => {
    const v = await mount(frame(<AdminRsiPage />, { search }), routes({ [EVENTS]: () => ok(NOTHING), [`GET ${BASE}/config`]: () => ok(config(over)) }));
    try {
      await v.until(() => v.calls.some((c) => c.path === `${BASE}/config`) && !v.text().includes(t.state.loading), search);
      await v.settle();
      return testId(v, 'rsi-same-model')?.querySelector('a')?.getAttribute('href') ?? null;
    } finally { await v.cleanup(); }
  };
  assert.equal(await shown('', { enabled: false, cycle_enabled: false, same_model_critic: true }), '/admin/model-roles');
  assert.equal(await shown('view=cycles', { cycle_enabled: false, same_model_critic: true }), '/admin/model-roles');
  assert.equal(await shown('', { same_model_critic: true }), '/admin/model-roles');
  assert.equal(await shown('view=cycles', { same_model_critic: true }), null);
  assert.equal(await shown('', { enabled: false, cycle_enabled: false, same_model_critic: false }), null);
});

test('시스템 설정: 사이클 스위치 바로 아래에서 알리고, 저장하면 다시 묻는다', async () => {
  identity('admin');
  const setting = (key: string) => ({ key, group: 'agent', secret: false, requiresRestart: false, source: 'env', configured: true, value: 'false' });
  let same = true;
  const v = await mount(frame(<SystemSettingsPage />), {
    'GET /api/addons': () => ok({ addons: [] }), [EVENTS]: () => ok(NOTHING),
    'GET /api/admin/system-settings': () => ok({ settings: [setting('RSI_ENABLED'), setting('RSI_CYCLE_ENABLED'), setting('RSI_INJECTION_ENABLED')] }),
    'PUT /api/admin/system-settings': () => { same = false; return ok({ settings: [], requiresRestart: [] }); },
    [`GET ${BASE}/config`]: () => ok(config({ enabled: false, cycle_enabled: false, same_model_critic: same })),
  });
  try {
    await v.until(() => testId(v, 'rsi-same-model') !== null, '안내');
    const text = v.text();
    const at = (word: string) => text.indexOf(word);
    assert.ok(at('RSI_CYCLE_ENABLED') < at(t.cycles.sameModelAhead) && at(t.cycles.sameModelAhead) < at('RSI_INJECTION_ENABLED'), '그 줄과 다음 줄 사이');
    const input = v.window.document.querySelector<HTMLInputElement>('input:not([type="search"])')!;
    await act(async () => {
      Object.getOwnPropertyDescriptor(v.window.HTMLInputElement.prototype, 'value')!.set!.call(input, 'true');
      input.dispatchEvent(new v.window.Event('input', { bubbles: true }));
    });
    await press(v, [...v.window.document.querySelectorAll('button')].find((b) => !b.disabled && b.textContent!.includes(ko.adminSystemSettings.save))!);
    await v.until(() => testId(v, 'rsi-same-model') === null, '저장한 뒤 다시 물음');
  } finally { await v.cleanup(); }
});
