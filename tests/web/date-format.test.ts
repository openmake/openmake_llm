/**
 * 날짜 · 시각 표기 — 시안 v2 형식(사용자 결정 2026-12-12). 형식은 apps/web/lib/date-format 한 곳.
 * 기준 시각은 주입한다(고정). 날 경계는 실행 환경 시간대의 자정이라 시각도 그 시간대(new Date(y, m, d, …))로 만든다.
 * - 자정 경계: 00:00 을 막 넘긴 때 어제 23:59 는 "어제", 같은 날 00:00 은 "오늘".
 * - 연도 경계: 1월 1일에 본 12월 31일은 "어제", 그 전날은 연도까지("2026년 12월 30일").
 * - 다른 언어: Intl 의 그 언어 표기(한국어만 바뀌고 다른 언어는 그 언어대로).
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import {
  calendarDayOffset,
  formatClock,
  formatDay,
  formatDayOrTime,
  formatDayTime,
  formatFull,
  formatRelative,
  formatStamp,
  isoOf,
} from '../../apps/web/lib/date-format';
import ko from '../../apps/web/messages/ko.json';
import en from '../../apps/web/messages/en.json';

const KO = 'ko-KR';
/** Intl 이 시각 앞뒤에 넣는 좁은 빈칸(U+202F) · 붙는 빈칸(U+00A0)을 보통 빈칸으로 — ICU 판에 따라 다르다 */
const plain = (s: string) => s.replace(/[  ]/g, ' ');
const at = (y: number, mo: number, d: number, h = 0, mi = 0, s = 0) => new Date(y, mo - 1, d, h, mi, s);

test('한국어 — 시안 형식: 오늘 14:14 · 어제 · 12월 6일 · 방금 · 4분 전 · 2시간 전', () => {
  const now = at(2026, 12, 12, 15, 0);
  assert.equal(formatDayTime(at(2026, 12, 12, 14, 14), now, KO), '오늘 14:14');
  assert.equal(formatDayTime(at(2026, 12, 11, 9, 5), now, KO), '어제 09:05');
  assert.equal(formatDayTime(at(2026, 12, 2, 14, 14), now, KO), '12월 2일 14:14', '오늘 · 어제가 아닌 날의 시각은 날짜와 함께');
  assert.equal(formatDay(at(2026, 12, 6), now, KO), '12월 6일', '관리자 가입일(시안 "12월 6일")');

  assert.equal(formatDayOrTime(at(2026, 12, 12, 14, 14), now, KO), '오늘 14:14', '기록 결과 줄(시안 "오늘 14:14")');
  assert.equal(formatDayOrTime(at(2026, 12, 2, 14, 14), now, KO), '12월 2일', '기록 결과 줄(시안 "12월 2일")');
  assert.equal(formatDayOrTime(at(2026, 11, 30, 8, 0), now, KO), '11월 30일');

  const justNow = ko.time.justNow;
  assert.equal(justNow, '방금');
  assert.equal(formatRelative(at(2026, 12, 12, 14, 59, 30), now, KO, justNow), '방금', '아티팩트 버전 "v3 · 방금"');
  assert.equal(formatRelative(at(2026, 12, 12, 14, 56), now, KO, justNow), '4분 전');
  assert.equal(formatRelative(at(2026, 12, 12, 13, 0), now, KO, justNow), '2시간 전', '이어서 하기 "대화 · 2시간 전"');
  assert.equal(formatRelative(at(2026, 12, 11, 20, 0), now, KO, justNow), '어제', '이어서 하기 "아티팩트 · 어제"');
  assert.equal(formatRelative(at(2026, 12, 2, 20, 0), now, KO, justNow), '12월 2일', '그 전은 날짜');
  assert.equal(formatRelative(at(2026, 12, 12, 15, 0, 20), now, KO, justNow), '방금', '시계가 조금 앞선 서버 시각도 "방금"');
});

test('자정 경계 — 00:00 을 막 넘기면 23:59 는 어제, 00:00 은 오늘', () => {
  const now = at(2026, 12, 12, 0, 0, 30);
  assert.equal(calendarDayOffset(at(2026, 12, 11, 23, 59), now), -1);
  assert.equal(calendarDayOffset(at(2026, 12, 12, 0, 0), now), 0);
  assert.equal(formatDayTime(at(2026, 12, 11, 23, 59), now, KO), '어제 23:59');
  assert.equal(formatDayTime(at(2026, 12, 12, 0, 0, 10), now, KO), '오늘 00:00', '자정은 24시간제 00시');
  assert.equal(formatDayOrTime(at(2026, 12, 11, 23, 59), now, KO), '어제 23:59');
  assert.equal(formatDayOrTime(at(2026, 12, 10, 23, 59), now, KO), '12월 10일');
  // 상대 표기 — 한 시간 안은 분, 날이 바뀌었어도 한 시간이 넘으면 "어제"
  assert.equal(formatRelative(at(2026, 12, 11, 23, 59), now, KO, ko.time.justNow), '1분 전');
  assert.equal(formatRelative(at(2026, 12, 11, 22, 0), at(2026, 12, 12, 0, 30), KO, ko.time.justNow), '어제');
  // 앞날(초기화 시각) — 내일 자정은 "내일 00:00", 그 뒤는 날짜와 시각
  assert.equal(formatDayTime(at(2026, 12, 13, 0, 0), at(2026, 12, 12, 15, 0), KO), '내일 00:00');
  assert.equal(formatDayTime(at(2026, 12, 14, 0, 0), at(2026, 12, 12, 15, 0), KO), '12월 14일 00:00');
});

test('연도 경계 — 올해가 아닌 날은 연도를 붙인다(1월 1일에 본 12월 31일은 "어제")', () => {
  const now = at(2027, 1, 1, 0, 10);
  assert.equal(formatDayTime(at(2026, 12, 31, 23, 50), now, KO), '어제 23:50');
  assert.equal(formatDayOrTime(at(2026, 12, 31, 23, 50), now, KO), '어제 23:50');
  assert.equal(formatDayOrTime(at(2026, 12, 30, 10, 0), now, KO), '2026년 12월 30일');
  assert.equal(formatDayTime(at(2026, 12, 30, 10, 0), now, KO), '2026년 12월 30일 10:00');
  assert.equal(formatDay(at(2026, 12, 31), now, KO), '2026년 12월 31일', '날짜만 보이는 자리는 어제라도 연도까지');
  assert.equal(formatRelative(at(2026, 12, 30, 10, 0), now, KO, ko.time.justNow), '2026년 12월 30일');
  assert.equal(formatDay(at(2025, 12, 6), at(2026, 12, 12), KO), '2025년 12월 6일', '지시서 예시');
});

test('다른 언어 — Intl 의 그 언어 표기(한국어만 바뀐다), 영어는 12시간제 그대로', () => {
  const now = at(2026, 12, 12, 15, 0);
  const t = at(2026, 12, 12, 14, 14);
  const old = at(2025, 12, 6, 14, 14);
  assert.equal(plain(formatDayTime(t, now, 'en-US')), 'Today 2:14 PM');
  assert.equal(plain(formatDayTime(at(2026, 12, 11, 14, 14), now, 'en-US')), 'Yesterday 2:14 PM');
  assert.equal(formatDayTime(t, now, 'ja-JP'), '今日 14:14');
  assert.equal(formatDayTime(t, now, 'zh-CN'), '今天 14:14');
  assert.equal(formatDayTime(t, now, 'de-DE'), 'Heute 14:14');
  assert.equal(formatDay(at(2026, 12, 6), now, 'en-US'), 'Dec 6');
  assert.equal(formatDay(old, now, 'en-US'), 'Dec 6, 2025');
  assert.equal(formatDay(old, now, 'ja-JP'), '2025年12月6日');
  assert.equal(formatDay(old, now, 'zh-CN'), '2025年12月6日');
  assert.equal(formatDay(old, now, 'de-DE'), '6. Dez. 2025');
  assert.equal(formatRelative(at(2026, 12, 12, 14, 56), now, 'en-US', en.time.justNow), '4 minutes ago');
  assert.equal(formatRelative(at(2026, 12, 12, 14, 59, 30), now, 'en-US', en.time.justNow), 'just now');
  assert.equal(formatRelative(at(2026, 12, 11, 20, 0), now, 'de-DE', 'gerade eben'), 'Gestern');
});

test('목록 메타(에이전트 작업 · 아티팩트) — 모든 언어 24시간, 전체 시각은 title 용으로 따로', () => {
  const now = at(2026, 12, 12, 15, 0);
  const stamp = formatStamp(at(2026, 12, 2, 14, 14), now, 'en-US')!;
  assert.equal(plain(stamp.short), 'Dec 2, 14:14');
  assert.equal(stamp.full, at(2026, 12, 2, 14, 14).toLocaleString('en-US'));
  assert.equal(formatStamp(at(2026, 12, 12, 9, 3), now, KO)!.short, '오늘 09:03');
  assert.equal(formatStamp(undefined, now, KO), null);
  assert.equal(formatClock(at(2026, 12, 12, 15, 4), KO), '15:04', '사용량 "갱신 15:04"');
  assert.equal(plain(formatClock(at(2026, 12, 12, 15, 4), 'en-US')), '3:04 PM');
});

test('빈 값 · 잘못된 값은 빈 글 — 화면이 "Invalid Date" 를 보이지 않는다', () => {
  const now = at(2026, 12, 12);
  for (const bad of [undefined, null, '', 'not-a-date']) {
    assert.equal(formatDay(bad, now, KO), '');
    assert.equal(formatDayTime(bad, now, KO), '');
    assert.equal(formatRelative(bad, now, KO, ko.time.justNow), '');
    assert.equal(formatFull(bad, KO), '');
    assert.equal(isoOf(bad), undefined);
  }
  assert.equal(isoOf('2026-12-12T05:14:00Z'), '2026-12-12T05:14:00.000Z');
});
