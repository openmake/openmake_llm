/** 로그인 확인을 기다리는 시간 — 0 은 "끄기"다. 다른 시간 설정처럼 기본값(5초)으로 되돌리지 않는다 */
import assert from 'node:assert/strict';
import test from 'node:test';

test('NEXT_PUBLIC_AUTH_SYNC_WAIT_MS=0 은 0 그대로 읽는다', async () => {
  process.env.NEXT_PUBLIC_AUTH_SYNC_WAIT_MS = '0';
  const { CLIENT_TIMING } = await import('../../apps/web/lib/config');
  assert.equal(CLIENT_TIMING.AUTH_SYNC_WAIT_MS, 0);
});
