/**
 * 주인이 아직 확인하지 않은 보안 알림 — 서버가 남이 먼저 만든 계정의 자격증명·실행 통로를 닫고 적어 둔 것
 * (apps/api/src/data/account-protection-notice.ts, GET /api/users/me/preferences 의 accountProtectionNotice).
 * 화면 문구로 바꾸는 일만 한다. 띄우고 치우는 것은 components/account-protection-notice.tsx.
 */

export interface AccountProtectionNotice {
  at: string;
  revokedApiKeys: number;
  closed: Record<string, number>;
  review: Record<string, number | boolean>;
}

/** 서버 설정값 → 알림. 모양이 다르면(옛 서버·손상) 없는 것으로 본다 */
export function parseAccountProtectionNotice(value: unknown): AccountProtectionNotice | null {
  if (typeof value !== "object" || value === null) return null;
  const v = value as Partial<AccountProtectionNotice>;
  if (typeof v.at !== "string" || typeof v.closed !== "object" || !v.closed || typeof v.review !== "object" || !v.review) return null;
  return { at: v.at, revokedApiKeys: Number(v.revokedApiKeys) || 0, closed: v.closed, review: v.review };
}

/** 문구 열쇠 → 합칠 closed 키. 주인이 다시 켤 일이 없는 것(작업 승인·대화별 허용·도구 서버 로그인·공유 미리보기)은 화면에 싣지 않는다 */
const CLOSED_ITEMS = {
  schedules: ["schedules"],
  triggers: ["triggers"],
  tasks: ["tasks"],
  toolServers: ["toolServers"],
  externalKeys: ["externalKeys"],
  shares: ["conversationShares", "taskShares", "artifactPublications"],
  pushDevices: ["webPushSubscriptions", "mobilePushTokens"],
} as const;

/** 대화를 시작하면 저절로 쓰이는 것 — 모르는 내용이 있으면 답에 바로 영향을 준다 */
const APPLIED_ITEMS = ["assignedSkills", "customInstructions", "memories"] as const;
/** 주인이나 모델이 골라야 쓰이는 것 */
const OPTIONAL_ITEMS = ["skills", "extensions", "agents", "taskTemplates"] as const;

type ItemKey = keyof typeof CLOSED_ITEMS | (typeof APPLIED_ITEMS)[number] | (typeof OPTIONAL_ITEMS)[number];
type Translate = (key: "removed" | "closed" | "applied" | "optional" | "separator" | `item.${ItemKey}`, values?: Record<string, string | number>) => string;

/** 둘째 줄 문구 — 없앤 것, 끈 것, 살펴볼 것을 수와 함께(0 인 것은 싣지 않는다) */
export function accountProtectionDetail(notice: AccountProtectionNotice, t: Translate): string {
  const list = (counts: ReadonlyArray<readonly [ItemKey, number]>): string =>
    counts.filter(([, count]) => count > 0).map(([key, count]) => t(`item.${key}`, { count })).join(t("separator"));
  const review = (keys: readonly ItemKey[]): string => list(keys.map((key) => [key, Number(notice.review[key] ?? 0)] as const));

  const closed = list((Object.keys(CLOSED_ITEMS) as Array<keyof typeof CLOSED_ITEMS>).map((key) =>
    [key, CLOSED_ITEMS[key].reduce((sum, name) => sum + (notice.closed[name] ?? 0), 0)] as const));
  const applied = review(APPLIED_ITEMS);
  const optional = review(OPTIONAL_ITEMS);
  return [
    t("removed", { apiKeys: notice.revokedApiKeys }),
    closed && t("closed", { items: closed }),
    applied && t("applied", { items: applied }),
    optional && t("optional", { items: optional }),
  ].filter(Boolean).join(" ");
}
