/**
 * 설정 → 일반의 "개선 지침 미리 받기" — 기본 꺼짐, 무엇을 받는지 설명, 받지 않는 서버에서는 보이지 않음, 끄기는 언제나 됨.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { fail, mount, ok, type Routes, type View } from './install-harness';
import { frame } from './rsi-fixtures';
import SettingsPage from '../../apps/web/app/(workspace)/settings/settings-screen';
import { RsiCanaryOptIn } from '../../apps/web/components/settings/rsi-canary-opt-in';
import { useAppStore } from '../../apps/web/lib/store';
import en from '../../apps/web/messages/en.json';
import ko from '../../apps/web/messages/ko.json';

const t = ko.settings.rsiCanary;
const PATH = '/api/rsi/canary';
const open = (state: object, over: Routes = {}, options = {}) => mount(frame(<RsiCanaryOptIn />), { [`GET ${PATH}`]: () => ok(state), ...over }, options);
const toggle = (v: View) => v.window.document.querySelector<HTMLInputElement>('[role="switch"]');
const puts = (v: View) => v.calls.filter((c) => c.method === 'PUT').map((c) => c.body);

test('기본은 꺼짐이고, 켜면 보내고 서버가 준 상태를 그린다', async () => {
  const v = await open({ opted_in: false, available: true }, { [`PUT ${PATH}`]: (call) => ok({ opted_in: call.body!.opted_in, available: true }) });
  try {
    assert.equal(toggle(v)!.checked, false);
    assert.ok(v.text().includes(t.title) && v.text().includes(t.description));
    await v.click(toggle(v)!);
    await v.until(() => toggle(v)!.checked, '켜짐');
    await v.click(toggle(v)!);
    await v.until(() => !toggle(v)!.checked, '꺼짐');
    assert.deepEqual(puts(v), [{ opted_in: true }, { opted_in: false }]);
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('참여를 받지 않거나 아직 없는 서버에서는 보이지 않는다', async () => {
  for (const route of [() => ok({ opted_in: false, available: false }), () => fail(404, 'NOT_FOUND', 'x'), () => fail(500, 'INTERNAL', 'x')]) {
    const v = await open({}, { [`GET ${PATH}`]: route });
    try {
      await v.settle(20);
      assert.equal(v.text(), '');
    } finally { await v.cleanup(); }
  }
});

test('참여 중인데 서버가 더 받지 않으면 끌 수 있고, 끄면 사라진다', async () => {
  const v = await open({ opted_in: true, available: false }, { [`PUT ${PATH}`]: () => ok({ opted_in: false, available: false }) });
  try {
    assert.ok(toggle(v)!.checked && v.text().includes(t.notAccepting));
    await v.click(toggle(v)!);
    await v.until(() => toggle(v) === null, '사라짐');
    assert.deepEqual(puts(v), [{ opted_in: false }]);
  } finally { await v.cleanup(); }
});

test('신호 수집을 껐으면: 숨기지 않고 무엇을 켜야 하는지 적되 켤 수는 없다. 이미 참여 중이면 지금은 받지 않는다고 적고 끌 수 있다', async () => {
  const off = { available: false, blocked_by: 'collection_off' };
  const v = await open({ opted_in: true, ...off }, { [`PUT ${PATH}`]: () => ok({ opted_in: false, ...off }) });
  try {
    assert.ok(v.text().includes(t.collectionOffJoined) && !v.text().includes(t.notAccepting), v.text());
    assert.notEqual(toggle(v)!.getAttribute('aria-disabled'), 'true');
    await v.click(toggle(v)!);
    await v.until(() => !toggle(v)!.checked, '꺼짐');
    assert.ok(v.text().includes(t.collectionOff) && !v.text().includes(t.collectionOffJoined), v.text());
    assert.equal(toggle(v)!.getAttribute('aria-disabled'), 'true');
    await v.click(toggle(v)!);
    await v.settle(20);
    assert.deepEqual(puts(v), [{ opted_in: false }]);
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('서버가 참여를 받지 않는 것(not_open)이면 종전처럼 보이지 않는다', async () => {
  const v = await open({ opted_in: false, available: false, blocked_by: 'not_open' });
  try {
    await v.settle(20);
    assert.equal(v.text(), '');
  } finally { await v.cleanup(); }
});

test('바꾸지 못하면 이유를 보이고 상태는 그대로다', async () => {
  const v = await open({ opted_in: false, available: true }, { [`PUT ${PATH}`]: () => fail(409, 'CONFLICT', '지금은 참여를 받지 않습니다') });
  try {
    await v.click(toggle(v)!);
    await v.until(() => v.window.document.querySelector('[role="alert"]') !== null, '이유');
    assert.match(v.window.document.querySelector('[role="alert"]')!.textContent!, /지금은 참여를 받지 않습니다/);
    assert.equal(toggle(v)!.checked, false);
  } finally { await v.cleanup(); }
});

test('설정 화면의 일반 탭에 있고, 로그인하지 않았으면 묻지도 않는다', async () => {
  const user = { id: '7', email: 'name@example.com', name: 'a', role: 'user' as const };
  for (const currentUser of [user, undefined]) {
    useAppStore.setState({ authResolved: true, auth: { currentUser, isGuestMode: !currentUser } as never });
    const v = await mount(frame(<SettingsPage />, { search: 'tab=general' }), { [`GET ${PATH}`]: () => ok({ opted_in: false, available: true }) }, { url: 'http://localhost/settings?tab=general' });
    try {
      await v.settle(20);
      assert.equal(v.text().includes(t.title), Boolean(currentUser));
      assert.equal(v.calls.some((c) => c.path === PATH), Boolean(currentUser));
    } finally { await v.cleanup(); }
  }
});

test('영어 문구로도 그린다', async () => {
  const v = await open({ opted_in: true, available: false }, {}, { locale: 'en', messages: en });
  try {
    assert.ok(v.text().includes(en.settings.rsiCanary.description) && v.text().includes(en.settings.rsiCanary.notAccepting));
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});
