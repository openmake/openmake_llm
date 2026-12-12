/**
 * 관리자 일별 막대의 날짜 칸(F2 · 시안 v2 14칸) — 서버는 값이 있는 날만 행을 준다.
 * 칸을 행 수로 나누면 하루치일 때 막대 하나가 폭을 채우고, 빈 날이 사이에 있어도 막대가 붙는다.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { fillDailySlots, localDateString } from '../../apps/web/lib/daily-slots';

test('하루치만 와도 칸은 14개 — 오늘 칸에만 값이 있다', () => {
  const slots = fillDailySlots([{ date: '2026-12-12', messages: 4 }], 14, '2026-12-12');
  assert.equal(slots.length, 14);
  assert.equal(slots[0].date, '2026-11-29');
  assert.equal(slots[13].date, '2026-12-12');
  assert.deepEqual(slots.filter((s) => s.messages > 0), [{ date: '2026-12-12', messages: 4 }]);
});

test('빈 날은 0 칸으로 남아 사이가 벌어진다 — 행이 없는 오늘도 마지막 칸', () => {
  const slots = fillDailySlots([{ date: '2026-12-03', messages: 40 }, { date: '2026-12-10', messages: 60 }], 14, '2026-12-12');
  assert.deepEqual(slots.map((s) => s.messages), [0, 0, 0, 0, 40, 0, 0, 0, 0, 0, 0, 60, 0, 0]);
  assert.equal(slots[13].date, '2026-12-12', '오늘은 값이 없어도 마지막 칸');
});

test('칸 밖(15일 전)의 행은 버리고, 서버 날짜가 브라우저보다 앞서면 그 날이 끝 칸이다', () => {
  // 서버 창 NOW() - 14일 이 첫날을 일부 걸쳐 15번째 날이 올 수 있다
  const old = fillDailySlots([{ date: '2026-11-28', messages: 9 }, { date: '2026-11-29', messages: 1 }], 14, '2026-12-12');
  assert.equal(old.length, 14);
  assert.deepEqual(old.filter((s) => s.messages > 0), [{ date: '2026-11-29', messages: 1 }]);
  // 서버(UTC 등)가 브라우저 날짜보다 하루 앞선 행 — 값이 사라지지 않게 끝 칸을 그 날로
  const ahead = fillDailySlots([{ date: '2026-12-13', messages: 2 }], 14, '2026-12-12');
  assert.equal(ahead[13].date, '2026-12-13');
  assert.equal(ahead[13].messages, 2);
});

test('달 · 해가 바뀌어도 하루씩 이어진다, 형식이 아닌 행은 버리고 오늘이 형식이 아니면 던진다', () => {
  const slots = fillDailySlots([{ date: '2026-12-31', messages: 3 }, { date: 'yesterday', messages: 5 }], 14, '2027-01-03');
  assert.equal(slots[0].date, '2026-12-21');
  assert.equal(slots[10].date, '2026-12-31');
  assert.equal(slots[10].messages, 3);
  assert.equal(slots.reduce((n, s) => n + s.messages, 0), 3);
  assert.throws(() => fillDailySlots([], 14, '12/12/2026'), /YYYY-MM-DD/);
  assert.equal(localDateString(new Date(2026, 0, 5, 23, 59)), '2026-01-05', '브라우저 날짜(시간대 그대로)');
});
