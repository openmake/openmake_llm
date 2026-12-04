/**
 * WS error 이벤트 표시 문구 — 사용량 한도 초과는 서버 안내문이 이미 다시 시도할 수 있는 시점을 담으므로
 * retryAfter 를 "(약 N초 후 재시도 가능 …)" 로 한 번 더 붙이지 않는다. 다른 오류는 종전대로 붙인다.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { wsErrorText } from '../../apps/web/lib/ws-error-text';

test('quota_exceeded 는 retryAfter 가 있어도 서버 문구 그대로', () => {
  const message = '⚠️ 시간당 토큰 사용 한도를 초과했습니다 (1,200 / 1,000 토큰). 약 1시간 후 다시 시도할 수 있습니다.';
  assert.equal(wsErrorText({ message, errorType: 'quota_exceeded', retryAfter: 3600 }, 'fallback'), message);
});

test('다른 오류는 retryAfter 를 종전 형식으로 덧붙인다', () => {
  assert.equal(
    wsErrorText({ message: '저장소 장애', errorType: 'quota_unavailable', retryAfter: 30 }, 'fallback'),
    '저장소 장애 (약 30초 후 재시도 가능 / retry in ~30s)',
  );
  assert.equal(wsErrorText({ message: 'x', retryAfter: 1.2 }, 'fallback'), 'x (약 2초 후 재시도 가능 / retry in ~2s)');
});

test('retryAfter 가 없거나 0 이면 문구만, 문구가 없으면 대체 문구', () => {
  assert.equal(wsErrorText({ message: 'x' }, 'fallback'), 'x');
  assert.equal(wsErrorText({ message: 'x', retryAfter: 0 }, 'fallback'), 'x');
  assert.equal(wsErrorText({ message: undefined as unknown as string }, 'fallback'), 'fallback');
});
