/**
 * 일별 막대의 날짜 칸 — 서버 응답은 값이 있는 날만 행을 준다(`/api/metrics/analytics/daily-conversations` 는 메시지가 없는 날 행이 없다).
 * 그 행을 그대로 칸으로 쓰면 하루치일 때 막대 하나가 폭을 채우고, 사이에 빈 날이 있어도 막대가 붙어 그려진다.
 * 그래서 끝 날짜에서 거슬러 `days` 칸을 늘 만들고, 행이 없는 날은 0 으로 채운다(시안 v2 관리자 차트 — 14칸 고정).
 *
 * - 끝 날짜: 오늘(브라우저 날짜). 서버 날짜가 브라우저보다 앞서 있으면(시간대 차이) 마지막 행의 날짜.
 * - 칸 밖(끝 날짜에서 `days` 일보다 오래된) 행은 버린다 — 서버 창(NOW() - N일)이 첫날을 일부 걸쳐 N+1 번째 날이 올 수 있다.
 * - 날짜는 서버가 주는 `YYYY-MM-DD` 문자열 그대로 칸 이름으로 쓴다(그 형식이 아닌 행은 버린다).
 */
export type DailyValue = { date: string; messages: number };

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;
const DAY_MS = 86_400_000;

function toDayNumber(date: string): number | null {
  const m = DATE_RE.exec(date);
  if (!m) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]));
  return Number.isFinite(ms) ? Math.round(ms / DAY_MS) : null;
}

function fromDayNumber(day: number): string {
  return new Date(day * DAY_MS).toISOString().slice(0, 10);
}

/** 브라우저의 오늘을 `YYYY-MM-DD` 로 */
export function localDateString(now: Date = new Date()): string {
  const pad = (n: number) => String(n).padStart(2, "0");
  return `${now.getFullYear()}-${pad(now.getMonth() + 1)}-${pad(now.getDate())}`;
}

/** 끝 날짜까지 `days` 칸 — 행이 없는 날은 0. 칸은 오래된 날부터 */
export function fillDailySlots(rows: readonly DailyValue[], days: number, today: string): DailyValue[] {
  const byDay = new Map<number, number>();
  for (const row of rows) {
    const day = toDayNumber(row.date);
    if (day === null) continue;
    byDay.set(day, (byDay.get(day) ?? 0) + row.messages);
  }
  const todayNumber = toDayNumber(today);
  if (todayNumber === null) throw new Error(`fillDailySlots: today must be YYYY-MM-DD, got "${today}"`);
  const end = Math.max(todayNumber, ...byDay.keys());
  const count = Math.max(1, Math.floor(days));
  return Array.from({ length: count }, (_, i) => {
    const day = end - (count - 1) + i;
    return { date: fromDayNumber(day), messages: byDay.get(day) ?? 0 };
  });
}
