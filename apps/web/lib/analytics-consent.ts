/**
 * 방문 통계(Google Analytics)를 켜도 되는가 — 판단만 하는 순수 함수. 켜고 끄는 일은 lib/analytics 가 한다.
 *
 * 독일어 화면이거나 브라우저의 시간대가 유럽이면 먼저 묻고, 허용해야 켠다. 그 밖에는 종전대로 켜지만, 거부한 적이 있으면 어디서든 켜지 않는다.
 */
export type AnalyticsChoice = "granted" | "denied";

export const ANALYTICS_CONSENT_KEY = "openmake-analytics-consent";

/** `Europe/` 로 시작하지 않는 유럽(EU·EEA·영국·스위스의 섬과 해외 영토) 시간대. Atlantic/Faeroe 는 Faroe 의 옛 표기다 */
const EUROPEAN_TIME_ZONES: ReadonlySet<string> = new Set([
  "Atlantic/Canary", "Atlantic/Madeira", "Atlantic/Azores", "Atlantic/Reykjavik", "Atlantic/Faroe", "Atlantic/Faeroe", "Atlantic/Jan_Mayen",
  "Asia/Nicosia", "Asia/Famagusta", "Arctic/Longyearbyen", "Africa/Ceuta",
  "America/Cayenne", "America/Martinique", "America/Guadeloupe", "America/Marigot", "America/St_Barthelemy", "America/Miquelon",
  "Indian/Reunion", "Indian/Mayotte", "Indian/Kerguelen", "Pacific/Noumea", "Pacific/Wallis", "Pacific/Tahiti",
]);

export function mustAskForAnalytics(locale: string, timeZone: string | undefined): boolean {
  return locale === "de" || (timeZone !== undefined && (timeZone.startsWith("Europe/") || EUROPEAN_TIME_ZONES.has(timeZone)));
}

export interface AnalyticsState {
  /** 지금 통계를 보낸다 */
  running: boolean;
  /** 아직 고르지 않았고 먼저 물어야 한다 */
  asking: boolean;
}

export function analyticsState(choice: AnalyticsChoice | null, mustAsk: boolean): AnalyticsState {
  return { running: choice === "granted" || (choice === null && !mustAsk), asking: choice === null && mustAsk };
}

/** `_ga` 쿠키를 지우는 `document.cookie` 값들 — GA 는 쿠키를 가장 넓은 도메인에 두므로 이 호스트와 그 위 도메인마다 지운다 */
export function gaCookieDeletions(cookies: string, hostname: string): string[] {
  const names = new Set(cookies.split(";").map((c) => c.split("=", 1)[0].trim()).filter((name) => name.startsWith("_ga")));
  const labels = hostname.split(".");
  const domains = labels.slice(0, -1).map((_, i) => `; domain=.${labels.slice(i).join(".")}`);
  return [...names].flatMap((name) => ["", ...domains].map((domain) => `${name}=; max-age=0; path=/${domain}`));
}
