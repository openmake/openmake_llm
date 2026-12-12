/**
 * 관리자 숫자 카드의 추세(시안 v2 .x-kpi "▲12% 지난주 대비" · 스파크라인) — 순수 계산만.
 * 서버가 비교 값을 줄 때만 쓴다(가짜 수치 금지): "오늘 요청"은 /api/admin/stats 의 today_queries_prev_week
 * (지난주 같은 요일 같은 시각까지)와 일별 집계의 queries 를 쓴다.
 */
export type WeekTrend = { direction: "up" | "down" | "flat"; percent: number };

/** 지난주 대비 증감률 — 비교 값이 없거나 0 이면 null(0 에서 늘어난 비율은 뜻이 없다) */
export function weekOverWeek(current: number | null | undefined, previous: number | null | undefined): WeekTrend | null {
  if (current == null || previous == null || !Number.isFinite(current) || !Number.isFinite(previous) || previous <= 0 || current < 0) return null;
  const percent = ((current - previous) / previous) * 100;
  return { direction: percent > 0 ? "up" : percent < 0 ? "down" : "flat", percent: Math.abs(percent) };
}

/** 증감률 글자 — 10% 아래는 소수 한 자리(8.2%), 그 위는 정수(12%). 시안과 같은 모양 */
export function formatTrendPercent(percent: number, locale: string): string {
  return new Intl.NumberFormat(locale, { maximumFractionDigits: percent < 10 ? 1 : 0 }).format(percent) + "%";
}

/**
 * 스파크라인 꺾은선 점 — viewBox(width × height) 안 좌표 "x,y x,y …". 값이 둘 미만이면 빈 문자열(그리지 않는다).
 * 위아래 1px 은 선 두께 몫으로 비워 둔다. 값이 모두 같으면 가운데 수평선.
 */
export function sparklinePoints(values: readonly number[], width: number, height: number): string {
  if (values.length < 2) return "";
  const min = Math.min(...values);
  const max = Math.max(...values);
  const pad = 1;
  const span = max - min;
  const step = width / (values.length - 1);
  return values
    .map((v, i) => {
      const y = span === 0 ? height / 2 : pad + (1 - (v - min) / span) * (height - pad * 2);
      return `${Number((i * step).toFixed(2))},${Number(y.toFixed(2))}`;
    })
    .join(" ");
}
