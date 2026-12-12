/**
 * 관리자 숫자 카드의 추세 계산(시안 v2 AD2) — 비교 값이 없으면 그리지 않는다(가짜 수치 금지).
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { formatTrendPercent, sparklinePoints, weekOverWeek } from '../../apps/web/lib/kpi-trend';

test('weekOverWeek — 늘면 up, 줄면 down, 같으면 flat(증감률은 절댓값)', () => {
  assert.deepEqual(weekOverWeek(112, 100), { direction: 'up', percent: 12 });
  assert.deepEqual(weekOverWeek(75, 100), { direction: 'down', percent: 25 });
  assert.deepEqual(weekOverWeek(100, 100), { direction: 'flat', percent: 0 });
  assert.deepEqual(weekOverWeek(0, 40), { direction: 'down', percent: 100 });
});

test('weekOverWeek — 비교 값이 없거나 0 이면 null', () => {
  for (const [cur, prev] of [[10, 0], [10, null], [null, 10], [10, undefined], [NaN, 10], [10, Infinity], [-1, 10]] as const) {
    assert.equal(weekOverWeek(cur, prev), null, `${cur} vs ${prev}`);
  }
});

test('formatTrendPercent — 10% 아래는 소수 한 자리, 그 위는 정수', () => {
  assert.equal(formatTrendPercent(8.24, 'ko'), '8.2%');
  assert.equal(formatTrendPercent(12.04, 'ko'), '12%');
  assert.equal(formatTrendPercent(0, 'en'), '0%');
  assert.equal(formatTrendPercent(1234.4, 'en'), '1,234%');
});

test('sparklinePoints — 오래된 날부터 왼쪽→오른쪽, 큰 값이 위, 같은 값이면 가운데 수평선', () => {
  assert.equal(sparklinePoints([0, 10], 120, 28), '0,27 120,1');
  assert.equal(sparklinePoints([5, 5, 5], 120, 28), '0,14 60,14 120,14');
  assert.equal(sparklinePoints([3], 120, 28), '', '하나면 그리지 않는다');
  assert.equal(sparklinePoints([], 120, 28), '');
});
