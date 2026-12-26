/**
 * 설정 → 일반의 "개선용 신호 수집" — 끄면 모은 신호가 지워지므로 확인을 받고, 경로가 없는 서버에서는 보이지 않는다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { fail, mount, ok, type Routes, type View } from './install-harness';
import { frame } from './rsi-fixtures';
import SettingsPage from '../../apps/web/app/(workspace)/settings/settings-screen';
import { RsiCanaryOptIn } from '../../apps/web/components/settings/rsi-canary-opt-in';
import { RsiCollectionSetting } from '../../apps/web/components/settings/rsi-collection';
import { connectConfirmHost, type ConfirmRequest } from '../../apps/web/lib/confirm-dialog';
import { useAppStore } from '../../apps/web/lib/store';
import { connectToastHost } from '../../apps/web/lib/toast';
import de from '../../apps/web/messages/de.json';
import en from '../../apps/web/messages/en.json';
import ja from '../../apps/web/messages/ja.json';
import ko from '../../apps/web/messages/ko.json';
import zh from '../../apps/web/messages/zh.json';

const t = ko.settings.rsiCollection;
const PATH = '/api/rsi/collection';
const CANARY = '/api/rsi/canary';
const open = (state: object, over: Routes = {}, options = {}) =>
  mount(frame(<><RsiCollectionSetting /><RsiCanaryOptIn /></>), { [`GET ${PATH}`]: () => ok(state), [`GET ${CANARY}`]: () => fail(404, 'NOT_FOUND', 'x'), ...over }, options);
const toggle = (v: View, label = t.title) => v.window.document.querySelector<HTMLInputElement>(`[role="switch"][aria-label="${label}"]`) ?? [...v.window.document.querySelectorAll<HTMLInputElement>('[role="switch"]')].find((s) => s.labels?.[0]?.textContent?.includes(label)) ?? null;
const puts = (v: View) => v.calls.filter((c) => c.method === 'PUT').map((c) => ({ path: c.path, body: c.body }));

/** 확인 창과 알림을 붙잡는다 */
async function watching(answer: boolean, run: (seen: { asked: ConfirmRequest[]; toasts: string[] }) => Promise<void>) {
  const seen = { asked: [] as ConfirmRequest[], toasts: [] as string[] };
  const release = [
    connectConfirmHost(async (request) => { seen.asked.push(request); return answer; }),
    connectToastHost((toast) => { seen.toasts.push(toast.message); }),
  ];
  try { await run(seen); } finally { release.forEach((off) => off()); }
}

test('끄기: 지워진다고 알리고 확인을 받은 뒤 보내고, 지운 수를 알린다. 켤 때는 묻지 않는다', async () => {
  await watching(true, async ({ asked, toasts }) => {
    const v = await open({ collecting: true, active: true }, { [`PUT ${PATH}`]: (call) => ok({ collecting: call.body!.collecting, active: true, deleted: call.body!.collecting ? 0 : 1200 }) });
    try {
      assert.equal(toggle(v)!.checked, true);
      assert.ok(v.text().includes(t.description) && !v.text().includes(t.inactive));
      await v.click(toggle(v)!);
      await v.until(() => !toggle(v)!.checked, '꺼짐');
      assert.deepEqual(asked, [{ title: t.confirmTitle, message: t.confirm, confirmLabel: t.turnOff, tone: 'danger' }]);
      assert.deepEqual(toasts, [t.turnedOff.replace('{count}', '1,200')]);
      await v.click(toggle(v)!);
      await v.until(() => toggle(v)!.checked, '켜짐');
      assert.equal(asked.length, 1);
      assert.equal(toasts.length, 1);
      assert.deepEqual(puts(v), [{ path: PATH, body: { collecting: false } }, { path: PATH, body: { collecting: true } }]);
      assert.deepEqual(v.intlErrors, []);
    } finally { await v.cleanup(); }
  });
});

test('확인을 취소하면 아무것도 보내지 않고 켜진 채로 둔다', async () => {
  await watching(false, async ({ asked }) => {
    const v = await open({ collecting: true, active: true });
    try {
      await v.click(toggle(v)!);
      await v.settle(20);
      assert.equal(asked.length, 1);
      assert.deepEqual(puts(v), []);
      assert.equal(toggle(v)!.checked, true);
    } finally { await v.cleanup(); }
  });
});

test('보관 기간은 서버가 준 값을 적고, 주지 않으면 숫자를 지어내지 않는다', async () => {
  for (const [state, shown] of [[{ collecting: true, active: true, retention_days: 30 }, t.retention.replace('{days}', '30')], [{ collecting: true, active: true }, null]] as const) {
    const v = await open(state);
    try {
      assert.ok(v.text().includes(t.description));
      assert.equal(v.text().split('보관 기간은').length - 1, shown === null ? 0 : 1);
      if (shown !== null) assert.ok(v.text().includes(shown), v.text());
      assert.equal(v.text().includes('90일'), false);
      assert.deepEqual(v.intlErrors, []);
    } finally { await v.cleanup(); }
  }
});

test('서버가 지금 모으지 않으면 그렇다고 적는다 — 그래도 미리 끌 수 있다', async () => {
  await watching(true, async () => {
    const v = await open({ collecting: true, active: false }, { [`PUT ${PATH}`]: () => ok({ collecting: false, active: false, deleted: 0 }) });
    try {
      assert.ok(v.text().includes(t.inactive));
      await v.click(toggle(v)!);
      await v.until(() => !toggle(v)!.checked, '꺼짐');
    } finally { await v.cleanup(); }
  });
});

test('끄면 카나리 참여도 새로 읽어, 켤 수 없는 까닭을 바로 보인다', async () => {
  await watching(true, async () => {
    let collecting = true;
    const v = await open({ collecting, active: true }, {
      [`PUT ${PATH}`]: () => { collecting = false; return ok({ collecting, active: true, deleted: 3 }); },
      [`GET ${CANARY}`]: () => ok(collecting ? { opted_in: false, available: true, blocked_by: null } : { opted_in: false, available: false, blocked_by: 'collection_off' }),
    });
    try {
      assert.ok(!v.text().includes(ko.settings.rsiCanary.collectionOff));
      await v.click(toggle(v)!);
      await v.until(() => v.text().includes(ko.settings.rsiCanary.collectionOff), '참여할 수 없는 까닭');
      assert.equal(toggle(v, ko.settings.rsiCanary.title)!.getAttribute('aria-disabled'), 'true');
    } finally { await v.cleanup(); }
  });
});

test('바꾸지 못하면 이유를 보이고 상태는 그대로다 — 지웠다고 하지 않는다', async () => {
  await watching(true, async ({ toasts }) => {
    const v = await open({ collecting: true, active: true }, { [`PUT ${PATH}`]: () => fail(500, 'INTERNAL', '저장하지 못했습니다') });
    try {
      await v.click(toggle(v)!);
      await v.until(() => v.window.document.querySelector('[role="alert"]') !== null, '이유');
      assert.match(v.window.document.querySelector('[role="alert"]')!.textContent!, /저장하지 못했습니다/);
      assert.equal(toggle(v)!.checked, true);
      assert.deepEqual(toasts, []);
    } finally { await v.cleanup(); }
  });
});

test('경로가 없거나 읽지 못하는 서버에서는 보이지 않는다', async () => {
  for (const route of [() => fail(404, 'NOT_FOUND', 'x'), () => fail(500, 'INTERNAL', 'x')]) {
    const v = await open({}, { [`GET ${PATH}`]: route });
    try {
      await v.settle(20);
      assert.equal(v.text(), '');
    } finally { await v.cleanup(); }
  }
});

test('설정 화면의 일반 탭에 있고, 로그인하지 않았으면 묻지도 않는다', async () => {
  const user = { id: '7', email: 'name@example.com', name: 'a', role: 'user' as const };
  for (const currentUser of [user, undefined]) {
    useAppStore.setState({ authResolved: true, auth: { currentUser, isGuestMode: !currentUser } as never });
    const v = await mount(frame(<SettingsPage />, { search: 'tab=general' }), { [`GET ${PATH}`]: () => ok({ collecting: true, active: true }) }, { url: 'http://localhost/settings?tab=general' });
    try {
      await v.settle(20);
      assert.equal(v.text().includes(t.title), Boolean(currentUser));
      assert.equal(v.calls.some((c) => c.path === PATH), Boolean(currentUser));
    } finally { await v.cleanup(); }
  }
});

test('끄는 글은 다섯 언어 모두 질문과 답의 사본도 지운다고 알린다 — 신호를 모으지 않는 서버에서도 사본은 있다', () => {
  for (const [m, copy] of [[ko, /사본/], [en, /copies/i], [ja, /写し/], [zh, /副本/], [de, /Kopien/]] as const) {
    const { confirm, turnedOff, offAfterAll, inactive } = m.settings.rsiCollection;
    for (const text of [confirm, turnedOff, offAfterAll, inactive, m.rsiNotice.off.effect]) assert.match(text, copy);
  }
});

test('영어 문구로도 그린다', async () => {
  const v = await open({ collecting: false, active: false }, {}, { locale: 'en', messages: en });
  try {
    assert.ok(v.text().includes(en.settings.rsiCollection.description) && v.text().includes(en.settings.rsiCollection.inactive));
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});
