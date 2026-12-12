/**
 * 날짜 · 시각 표기 — 화면마다 따로 형식을 만들지 않고 여기 하나를 쓴다(시안 v2 형식, 사용자 결정 2026-12-12).
 *
 * 한국어(시안): "방금" · "4분 전" · "2시간 전" · "어제" · "오늘 14:14" · "어제 14:14" · "12월 6일" · "12월 6일 14:14".
 * 앞날(초기화 시각)은 "내일 00:00" 까지 말로, 그 뒤는 날짜와 시각.
 * 정보가 줄지 않게
 * - 올해가 아닌 날은 연도를 붙인다("2025년 12월 6일").
 * - 오늘 · 어제가 아닌 날의 시각은 날짜와 함께 보인다.
 * - 정확한 시각은 `formatFull`(title) · `isoOf`(<time dateTime>)로 남긴다.
 * 다른 언어는 Intl 이 주는 그 언어의 같은 형식이다("Today 2:14 PM" · "Dec 6, 2025" · "2. Dez., 14:14").
 * 시간대는 브라우저 기준(종전과 같다) — 날 경계는 그 시간대의 자정이다.
 */
import { useLocale, useTranslations } from "next-intl";
import { toBcp47 } from "@/i18n/config";

export type DateInput = Date | string | number | null | undefined;

/**
 * 시계 — "auto" 는 그 언어의 기본(한국어는 시안의 24시간), "h23" 은 모든 언어 24시간
 * (로그처럼 읽는 목록 — 에이전트 작업 · 아티팩트 목록이 종전부터 24시간이었다).
 */
export type Clock = "auto" | "h23";

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

/** 언어별 시계 — 시안은 한국어 시각을 24시간("14:14")으로 쓴다. 표에 없는 언어는 그 언어의 기본 */
const AUTO_HOUR_CYCLE: Readonly<Record<string, Intl.DateTimeFormatOptions["hourCycle"]>> = { ko: "h23" };

const DAY_OPTIONS: Intl.DateTimeFormatOptions = { month: "short", day: "numeric" };
const DAY_WITH_YEAR_OPTIONS: Intl.DateTimeFormatOptions = { year: "numeric", month: "short", day: "numeric" };
const TIME_OPTIONS: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" };

export function toDate(at: DateInput): Date | null {
  if (at === null || at === undefined || at === "") return null;
  const d = at instanceof Date ? at : new Date(at);
  return Number.isNaN(d.getTime()) ? null : d;
}

function baseLanguage(locale: string): string {
  return locale.split("-")[0].toLowerCase();
}

function hourCycleFor(locale: string, clock: Clock): Intl.DateTimeFormatOptions {
  const cycle = clock === "h23" ? "h23" : AUTO_HOUR_CYCLE[baseLanguage(locale)];
  return cycle ? { hourCycle: cycle } : {};
}

/** 그 시간대의 자정 기준 날 차이 — 0 오늘, -1 어제, 1 내일(서머타임으로 하루가 23 · 25시간이어도 반올림으로 맞는다) */
export function calendarDayOffset(d: Date, now: Date): number {
  const start = (x: Date) => new Date(x.getFullYear(), x.getMonth(), x.getDate()).getTime();
  return Math.round((start(d) - start(now)) / DAY_MS);
}

/** 날짜 대신 말로 부르는 날 — 어제 · 오늘 · 내일 */
type NamedDay = -1 | 0 | 1;
const isNamedDay = (offset: number): offset is NamedDay => offset >= -1 && offset <= 1;

/** "오늘" · "어제" · "내일" — 그 언어의 말(Intl), 문장 머리라 첫 글자를 대문자로("Today" · "Heute") */
function dayWord(offset: NamedDay, locale: string): string {
  const word = new Intl.RelativeTimeFormat(locale, { numeric: "auto" }).format(offset, "day");
  return word.charAt(0).toLocaleUpperCase(locale) + word.slice(1);
}

/** 날짜 — 올해는 월 · 일("12월 6일"), 다른 해는 연도까지("2025년 12월 6일") */
export function formatDay(at: DateInput, now: Date, locale: string): string {
  const d = toDate(at);
  if (!d) return "";
  return new Intl.DateTimeFormat(locale, d.getFullYear() === now.getFullYear() ? DAY_OPTIONS : DAY_WITH_YEAR_OPTIONS).format(d);
}

/** 시각만 — "14:14"(한국어 24시간) · "2:14 PM". 방금 새로 고친 시각처럼 늘 오늘인 자리 */
export function formatClock(at: DateInput, locale: string, clock: Clock = "auto"): string {
  const d = toDate(at);
  return d ? new Intl.DateTimeFormat(locale, { ...TIME_OPTIONS, ...hourCycleFor(locale, clock) }).format(d) : "";
}

/** 날짜 + 시각 — "오늘 14:14" · "어제 14:14" · "내일 00:00" · "12월 2일 14:14" · "2025년 12월 2일 14:14" */
export function formatDayTime(at: DateInput, now: Date, locale: string, clock: Clock = "auto"): string {
  const d = toDate(at);
  if (!d) return "";
  const cycle = hourCycleFor(locale, clock);
  const offset = calendarDayOffset(d, now);
  if (isNamedDay(offset)) return `${dayWord(offset, locale)} ${formatClock(d, locale, clock)}`;
  const day = d.getFullYear() === now.getFullYear() ? DAY_OPTIONS : DAY_WITH_YEAR_OPTIONS;
  return new Intl.DateTimeFormat(locale, { ...day, ...TIME_OPTIONS, ...cycle }).format(d);
}

/** 오늘 · 어제는 시각까지, 그 전은 날짜만 — 대화 기록 결과 줄(시안 "오늘 14:14" · "12월 2일") */
export function formatDayOrTime(at: DateInput, now: Date, locale: string): string {
  const d = toDate(at);
  if (!d) return "";
  const offset = calendarDayOffset(d, now);
  return isNamedDay(offset) ? formatDayTime(d, now, locale) : formatDay(d, now, locale);
}

/**
 * 얼마 전 — 1분 안 "방금", 1시간 안 "4분 전", 같은 날 "2시간 전", 어제 "어제", 그 전은 날짜.
 * 시계가 조금 앞선 서버 시각(미래)은 "방금" 으로 본다. justNow 는 문구 파일에서(Intl 의 "지금" 은 시안과 다르다).
 */
export function formatRelative(at: DateInput, now: Date, locale: string, justNow: string): string {
  const d = toDate(at);
  if (!d) return "";
  const diff = now.getTime() - d.getTime();
  if (diff < MINUTE_MS) return justNow;
  const rtf = new Intl.RelativeTimeFormat(locale, { numeric: "auto" });
  if (diff < HOUR_MS) return rtf.format(-Math.floor(diff / MINUTE_MS), "minute");
  const offset = calendarDayOffset(d, now);
  if (offset === 0) return rtf.format(-Math.floor(diff / HOUR_MS), "hour");
  if (offset === -1) return dayWord(-1, locale);
  return formatDay(d, now, locale);
}

/**
 * 목록 메타의 시각 — 짧은 표기(날짜 + 24시간 시각, "오늘 14:14" · "12월 2일 14:14")와 title 로 남길 전체 시각.
 * 로그처럼 읽는 목록(에이전트 작업 · 아티팩트)이라 모든 언어에서 24시간제(종전과 같다).
 */
export function formatStamp(at: DateInput, now: Date, locale: string): { short: string; full: string } | null {
  const d = toDate(at);
  return d ? { short: formatDayTime(d, now, locale, "h23"), full: formatFull(d, locale) } : null;
}

/** 정확한 시각 — title 로 남긴다(그 언어의 기본 전체 표기) */
export function formatFull(at: DateInput, locale: string): string {
  const d = toDate(at);
  return d ? d.toLocaleString(locale) : "";
}

/** <time dateTime> 값 */
export function isoOf(at: DateInput): string | undefined {
  return toDate(at)?.toISOString();
}

/** 컴포넌트용 — 화면 언어와 "방금" 문구를 묶어 둔다. now 는 부르는 쪽이 준다(목록을 그린 시각 · 새로 고친 시각) */
export function useDateFormat() {
  const locale = toBcp47(useLocale());
  const t = useTranslations("time");
  const justNow = t("justNow");
  return {
    locale,
    day: (at: DateInput, now: Date) => formatDay(at, now, locale),
    dayTime: (at: DateInput, now: Date, clock?: Clock) => formatDayTime(at, now, locale, clock),
    dayOrTime: (at: DateInput, now: Date) => formatDayOrTime(at, now, locale),
    clock: (at: DateInput, clock?: Clock) => formatClock(at, locale, clock),
    relative: (at: DateInput, now: Date) => formatRelative(at, now, locale, justNow),
    full: (at: DateInput) => formatFull(at, locale),
  };
}
