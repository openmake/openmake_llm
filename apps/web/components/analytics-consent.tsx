"use client";

import { useEffect } from "react";
import { usePathname } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { Button } from "@/components/ui/primitives";
import { chooseAnalytics, decideAnalytics, followOtherTabs, useAnalyticsState } from "@/lib/analytics";
import { EXTERNAL_LINKS, policyUrl } from "@/lib/external-links";
import { cn } from "@/lib/utils";

/**
 * 방문 통계 동의 — 먼저 물어야 하는 방문자(lib/analytics-consent)에게만 뜬다. 두 단추는 같은 모양이다(한쪽을 권하지 않는다).
 * 넓은 화면에서는 오른쪽 위에 뜬다. 휴대폰에서는 채팅 입력칸과 머리줄 단추를 가리지 않게 머리줄 아래에 뜨고,
 * 로그인·가입 화면은 위쪽이 입력칸이라 덮지 않고 화면 위에 이어 붙인다. 통계 ID 가 없는 서버에서는 뜨지 않는다.
 */
export function AnalyticsConsent() {
  const t = useTranslations("analyticsConsent");
  const title = useTranslations("settings.analytics")("title");
  const locale = useLocale();
  const pathname = usePathname() ?? "";
  const { asking } = useAnalyticsState();
  useEffect(() => decideAnalytics(locale), [locale]);
  useEffect(followOtherTabs, []);

  const privacy = policyUrl(EXTERNAL_LINKS.privacy, locale);
  const onForm = /^\/(login|register)(\/|$)/.test(pathname);
  return (
    <div aria-live="polite">
      {asking && (
        <section
          aria-label={title}
          className={cn(
            "z-40 rounded-xl border border-border-strong bg-surface p-4 shadow-2 sm:fixed sm:inset-x-auto sm:right-4 sm:top-4 sm:m-0 sm:max-h-[calc(100dvh-2rem)] sm:w-96 sm:overflow-y-auto",
            onForm ? "m-3 mb-0" : "fixed inset-x-3 top-14 max-h-[calc(100dvh-4.5rem)] overflow-y-auto",
          )}
        >
          <p className="text-xs leading-relaxed text-fg-2">
            {t("text")}
            {privacy && (
              <>
                {" "}
                <a href={privacy} target="_blank" rel="noopener noreferrer" className="font-medium text-fg underline underline-offset-2">{t("privacy")}</a>
              </>
            )}
          </p>
          <div className="mt-3 grid grid-cols-2 gap-2">
            <Button variant="outline" onClick={() => chooseAnalytics("granted")}>{t("allow")}</Button>
            <Button variant="outline" onClick={() => chooseAnalytics("denied")}>{t("deny")}</Button>
          </div>
        </section>
      )}
    </div>
  );
}
