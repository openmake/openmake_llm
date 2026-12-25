/**
 * 수집 고지 — 답을 못 받은 저장을 서버가 나중에 끝내도 화면이 따라간다. 답을 못 받은 바로 뒤의 다시 읽기는 옛 상태를 줄 수 있다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { fail, mount, ok } from './install-harness';
import { frame } from './rsi-fixtures';
import { RsiCollectionSetting } from '../../apps/web/components/settings/rsi-collection';
import { connectConfirmHost } from '../../apps/web/lib/confirm-dialog';
import { CLIENT_TIMING } from '../../apps/web/lib/config';
import { RSI_NOTICE_VERSION } from '../../apps/web/lib/rsi-admin';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';

const PATH = '/api/rsi/collection';

test('답을 못 받은 뒤 한 번 더 읽어, 그사이 서버가 끝낸 저장을 화면에 옮긴다', async () => {
  const timing = CLIENT_TIMING as { RSI_RECHECK_MS: number };
  const before = timing.RSI_RECHECK_MS;
  timing.RSI_RECHECK_MS = 80;
  useAppStore.setState({ authResolved: true, auth: { currentUser: { id: '7', email: 'name@example.com', name: 'a', role: 'user' }, isGuestMode: false } } as never);
  const state = { collecting: false, active: true, retention_days: 45, notice: { version: RSI_NOTICE_VERSION, seen_at: '2026-12-25T01:00:00.000Z' }, notice_enabled: true, current_notice_version: RSI_NOTICE_VERSION, notice_due: false };
  let done = false, reads = 0;
  const v = await mount(frame(<RsiCollectionSetting />), {
    [`GET ${PATH}`]: () => { reads += 1; return ok({ ...state, collecting: done }); },
    [`PUT ${PATH}`]: () => fail(504, 'TIMEOUT', 'x'),
  });
  const said = (role: string) => [...v.window.document.querySelectorAll(`[role="${role}"]`)].map((e) => e.textContent!).find((x) => x !== '');
  const disconnect = connectConfirmHost(async () => true);
  const toggle = () => v.window.document.querySelector<HTMLInputElement>('[role="switch"]');
  try {
    await v.until(() => toggle() !== null, '스위치');
    await v.click(toggle()!);
    await v.until(() => reads === 2, '바로 다시 읽음');
    assert.equal(toggle()!.checked, false, '아직 옛 상태');
    await v.until(() => said('alert') !== undefined, '못 바꿨다');
    assert.equal(said('status'), undefined);
    done = true;
    await v.until(() => toggle()!.checked, '한 번 더 읽어 켜짐');
    assert.equal(reads, 3);
    // 바뀌었는데 못 바꿨다고 하지 않는다
    assert.equal(said('alert'), undefined);
    assert.equal(said('status'), ko.settings.rsiCollection.onAfterAll);
    // 끄는 것은 지운 것까지 알린다 — 서버가 한 문장으로 함께 한다
    done = false;
    await v.click(toggle()!);
    await v.until(() => said('status') === ko.settings.rsiCollection.offAfterAll, '꺼짐');
    assert.equal(said('alert'), undefined);
  } finally { disconnect(); await v.cleanup(); timing.RSI_RECHECK_MS = before; }
});

test('고지를 보았다는 저장의 답만 잃었으면, 다시 읽은 뒤 창에 저장하지 못했다는 말을 남기지 않는다', async () => {
  useAppStore.setState({ authResolved: true, auth: { currentUser: { id: '7', email: 'name@example.com', name: 'a', role: 'user' }, isGuestMode: false } } as never);
  const timing = CLIENT_TIMING as { RSI_RECHECK_MS: number };
  const before = timing.RSI_RECHECK_MS;
  timing.RSI_RECHECK_MS = 80;
  const state = { collecting: true, active: false, retention_days: 45, notice_enabled: true, current_notice_version: RSI_NOTICE_VERSION, notice_due: false };
  let seen = false;
  const v = await mount(frame(<RsiCollectionSetting />), {
    [`GET ${PATH}`]: () => ok({ ...state, notice: seen ? { version: RSI_NOTICE_VERSION, seen_at: '2026-12-25T01:00:00.000Z' } : { version: null, seen_at: null } }),
    [`POST ${PATH}/notice-seen`]: () => fail(504, 'TIMEOUT', 'x'),
  });
  const button = (name: string) => [...v.window.document.querySelectorAll('button')].find((b) => b.textContent === name);
  const alert = () => v.window.document.querySelector('[role="dialog"] [role="alert"]');
  try {
    await v.until(() => button(ko.settings.rsiCollection.readNotice) !== undefined, '전문 단추');
    await v.click(button(ko.settings.rsiCollection.readNotice)!);
    await v.until(() => button(ko.rsiNotice.ok) !== undefined, '고지');
    await v.click(button(ko.rsiNotice.ok)!);
    await v.until(() => alert() !== null, '못 저장했다');
    seen = true;
    await v.until(() => alert() === null, '저장된 것을 알았다');
    assert.ok(v.window.document.querySelector('[role="dialog"]') !== null, '읽던 창은 남는다');
  } finally { await v.cleanup(); timing.RSI_RECHECK_MS = before; }
});
