/**
 * 수집 고지 — 답을 못 받은 저장을 서버가 나중에 끝내도 화면이 따라간다. 답을 못 받은 바로 뒤의 다시 읽기는 옛 상태를 줄 수 있다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { fail, mount, ok } from './install-harness';
import { frame } from './rsi-fixtures';
import { RsiCollectionSetting } from '../../apps/web/components/settings/rsi-collection';
import { CLIENT_TIMING } from '../../apps/web/lib/config';
import { RSI_NOTICE_VERSION } from '../../apps/web/lib/rsi-admin';
import { useAppStore } from '../../apps/web/lib/store';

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
  const toggle = () => v.window.document.querySelector<HTMLInputElement>('[role="switch"]');
  try {
    await v.until(() => toggle() !== null, '스위치');
    await v.click(toggle()!);
    await v.until(() => reads === 2, '바로 다시 읽음');
    assert.equal(toggle()!.checked, false, '아직 옛 상태');
    done = true;
    await v.until(() => toggle()!.checked, '한 번 더 읽어 켜짐');
    assert.equal(reads, 3);
  } finally { await v.cleanup(); timing.RSI_RECHECK_MS = before; }
});
