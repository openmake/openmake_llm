"use client";

import { useEffect, useMemo, useSyncExternalStore } from "react";
import { useLocale, useTranslations } from "next-intl";
import { CircleAlert, CircleCheck } from "lucide-react";
import { ToastViewport, useToast } from "@astryxdesign/core/Toast";
import { InternationalizationProvider } from "@astryxdesign/core/i18n";
import { connectToastHost, localizeNetworkFailure, type ToastRequest } from "@/lib/toast";
import { TOAST_ACTION_HIDE_MS, TOAST_MOBILE_BOTTOM_INSET_PX, TOAST_INSET_PX, TOAST_MAX_VISIBLE } from "@/lib/constants/workspace-shell";
import { cn } from "@/lib/utils";

/** 데스크톱(lg) 여부 — 모바일에서는 아래 탭바(52px) 위로 띄운다. matchMedia 가 없는 환경(시험)은 데스크톱 */
const DESKTOP_QUERY = "(min-width: 1024px)";
function subscribeDesktop(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") return () => {};
  const mql = window.matchMedia(DESKTOP_QUERY);
  mql.addEventListener("change", onChange);
  return () => mql.removeEventListener("change", onChange);
}
function readDesktop(): boolean {
  return typeof window === "undefined" || typeof window.matchMedia !== "function" || window.matchMedia(DESKTOP_QUERY).matches;
}

/** `notify()` 를 받아 Astryx 토스트로 띄운다 — ToastViewport 안에 있어야 useToast 가 그 뷰포트를 쓴다 */
function ToastBridge() {
  const showToast = useToast();
  // 서버에 닿지 못한 요청의 브라우저 원문("Failed to fetch" 등)은 화면 언어의 안내로 — 모든 토스트가 여기를 지난다
  const networkFailure = useTranslations("toast")("networkFailure");
  useEffect(
    () =>
      connectToastHost((received: ToastRequest) => {
        const request = localizeNetworkFailure(received, networkFailure);
        const tone = request.tone ?? "info";
        let dismiss = () => {};
        const action = request.action;
        dismiss = showToast({
          uniqueID: request.id,
          type: tone === "error" ? "error" : "info",
          // 되돌리기가 있는 알림은 누를 틈을 조금 더 준다(error 는 Astryx 기본대로 닫을 때까지 남는다)
          ...(action && tone !== "error" ? { autoHideDuration: TOAST_ACTION_HIDE_MS } : {}),
          body: (
            <span className="flex min-w-0 items-start gap-2.5" data-toast-tone={tone}>
              {tone === "success" && <CircleCheck className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />}
              {tone === "error" && <CircleAlert className="mt-0.5 h-4 w-4 shrink-0" aria-hidden />}
              <span className="min-w-0">
                <span className="block">{request.message}</span>
                {request.detail && <span className="block text-[13px] opacity-85">{request.detail}</span>}
              </span>
            </span>
          ),
          endContent: action ? (
            <button
              type="button"
              onClick={() => {
                dismiss();
                action.onAction();
              }}
              className={cn(
                "inline-flex h-8 shrink-0 items-center rounded-md px-2.5 text-sm font-medium text-inherit transition-colors pointer-coarse:h-11",
                "hover:bg-[color-mix(in_srgb,currentColor_14%,transparent)]",
                "outline-none focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-current",
              )}
            >
              {action.label}
            </button>
          ) : undefined,
        });
      }),
    [showToast, networkFailure],
  );
  return null;
}

/**
 * 워크스페이스 토스트 자리 — 시안 v2 의 어두운 토스트(Astryx Toast, 반전 바탕).
 * Astryx 의 두 문구(닫기 단추·알림 영역 이름)는 앱 번역으로 덮는다 — 앱은 Astryx 번역 묶음을 싣지 않는다.
 * 시안은 화면 아래 가운데지만 Astryx 뷰포트는 네 모서리만 있어 오른쪽 아래에 둔다.
 */
export function ToastHost() {
  const locale = useLocale();
  const t = useTranslations("toast");
  const isDesktop = useSyncExternalStore(subscribeDesktop, readDesktop, () => true);
  const overrides = useMemo(
    () => ({ [locale]: { "@astryx.toast.dismiss": t("dismiss"), "@astryx.toast.viewport": t("region") } }),
    [locale, t],
  );
  return (
    <InternationalizationProvider locale={locale} overrides={overrides}>
      <ToastViewport
        position="bottomEnd"
        maxVisible={TOAST_MAX_VISIBLE}
        inset={{ bottom: isDesktop ? TOAST_INSET_PX : TOAST_MOBILE_BOTTOM_INSET_PX, end: TOAST_INSET_PX }}
      >
        <ToastBridge />
      </ToastViewport>
    </InternationalizationProvider>
  );
}
