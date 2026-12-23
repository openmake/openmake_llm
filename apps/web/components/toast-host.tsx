"use client";

import { useCallback, useEffect, useLayoutEffect, useMemo, useState } from "react";
import { usePathname } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { Check, CircleAlert } from "lucide-react";
import { ToastViewport, useToast } from "@astryxdesign/core/Toast";
import { InternationalizationProvider } from "@astryxdesign/core/i18n";
import { connectToastHost, localizeNetworkFailure, type ToastRequest } from "@/lib/toast";
import { TOAST_ACTION_HIDE_MS, TOAST_BOTTOM_GAP_PX, TOAST_MAX_VISIBLE } from "@/lib/constants/workspace-shell";
import { samePlacement, toastPlacement, type ToastBox, type ToastPlacement } from "@/lib/toast-placement";
import { cn } from "@/lib/utils";

/** 토스트가 가운데 설 본문 열(워크스페이스 레이아웃의 <main>) */
export const TOAST_MAIN_SELECTOR = "[data-workspace-main]";
/** 아래에 붙어 있으면 토스트가 비켜 설 요소(탭바·대화 중 입력창) — 화면 폭과 상관없다. display:contents 감싸개면 자식들의 사각형을 쓴다 */
export const TOAST_CLEARANCE_SELECTOR = "[data-toast-clearance]";

/** 보이는 사각형 — 상자가 없는 요소(display:contents 감싸개)는 자식들을 합친다. 그려지지 않으면(display:none 등) null */
function boxOf(el: Element | null): ToastBox | null {
  if (!el) return null;
  const parts = el.getClientRects().length > 0 ? [el.getBoundingClientRect()] : [...el.children].map((child) => child.getBoundingClientRect());
  const drawn = parts.filter((r) => r.width > 0 && r.height > 0);
  if (drawn.length === 0) return null;
  return {
    top: Math.min(...drawn.map((r) => r.top)),
    bottom: Math.max(...drawn.map((r) => r.bottom)),
    left: Math.min(...drawn.map((r) => r.left)),
    right: Math.max(...drawn.map((r) => r.right)),
  };
}

function measurePlacement(): ToastPlacement {
  return toastPlacement({
    viewportWidth: window.innerWidth,
    viewportHeight: window.innerHeight,
    main: boxOf(document.querySelector(TOAST_MAIN_SELECTOR)),
    clearances: [...document.querySelectorAll(TOAST_CLEARANCE_SELECTOR)].map(boxOf).filter((b): b is ToastBox => b !== null),
  });
}

/** `notify()` 를 받아 Astryx 토스트로 띄운다 — ToastViewport 안에 있어야 useToast 가 그 뷰포트를 쓴다 */
function ToastBridge({ onBeforeShow }: { onBeforeShow: () => void }) {
  const showToast = useToast();
  // 서버에 닿지 못한 요청의 브라우저 원문("Failed to fetch" 등)은 화면 언어의 안내로 — 모든 토스트가 여기를 지난다
  const networkFailure = useTranslations("toast")("networkFailure");
  useEffect(
    () =>
      connectToastHost((received: ToastRequest) => {
        // 띄우기 직전에 자리를 다시 잰다(입력창 높이·사이드바 접힘이 바뀌었을 수 있다) — 같은 틱이라 첫 그림부터 새 자리
        onBeforeShow();
        const request = localizeNetworkFailure(received, networkFailure);
        const tone = request.tone ?? "info";
        let dismiss = () => {};
        const action = request.action;
        dismiss = showToast({
          uniqueID: request.id,
          onHide: (reason) => { if (reason === "manual") request.onClose?.(); },
          type: tone === "error" ? "error" : "info",
          // 되돌리기가 있는 알림은 누를 틈을 조금 더 준다(error 는 Astryx 기본대로 닫을 때까지 남는다)
          ...(action && tone !== "error" ? { autoHideDuration: TOAST_ACTION_HIDE_MS } : {}),
          body: (
            <span className="flex min-w-0 items-start gap-2.5" data-toast-tone={tone}>
              {/* 시안 .x-toast — 원 없는 ✓ 15px(`I('check', 15)`) */}
              {tone === "success" && <Check data-toast-icon="check" className="mt-0.5 h-[15px] w-[15px] shrink-0" aria-hidden />}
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
                // 시안 .x-toast 되돌리기(.x-btn.ghost.sm, 26px · 13px) — 터치는 44px
                "inline-flex h-[26px] shrink-0 items-center rounded-md px-2.5 text-[13px] font-medium text-inherit transition-colors pointer-coarse:h-11",
                "hover:bg-[color-mix(in_srgb,currentColor_14%,transparent)]",
                // outline-solid — outline-none 이 둔 선 모양(none)을 포커스 때 되살린다(components/sidebar/styles.ts FOCUS_RING 참고)
                "outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-current",
              )}
            >
              {action.label}
            </button>
          ) : undefined,
        });
      }),
    [showToast, networkFailure, onBeforeShow],
  );
  return null;
}

/**
 * 워크스페이스 토스트 자리 — 시안 v2 의 어두운 토스트(Astryx Toast, 반전 바탕).
 * Astryx 의 두 문구(닫기 단추·알림 영역 이름)는 앱 번역으로 덮는다 — 앱은 Astryx 번역 묶음을 싣지 않는다.
 *
 * 가로 자리는 시안 `.x-toast` 처럼 본문 열(사이드바를 뺀 <main>)의 가운데다(`lib/toast-placement`).
 * Astryx 뷰포트는 네 모서리 정렬만 있어서, 뷰포트의 양옆을 본문 열에 맞추고(layerInset) 줄을 가운데로 세운다
 * (`app/globals.css` 의 `[data-toast-id]`). 세로는 화면 폭과 상관없이, 아래에 붙은 탭바·입력창이 있으면 그 위로 띄워
 * 입력창·전송 단추·모델 칩을 가리지 않고, 없으면 본문 열 아래 22px 이다.
 * 쌓임은 Astryx 기본 — 새 토스트가 아래, 앞의 것은 위로 밀린다(시안은 한 장만 그린다).
 */
export function ToastHost() {
  const locale = useLocale();
  const t = useTranslations("toast");
  const pathname = usePathname();
  const [placement, setPlacement] = useState<ToastPlacement>({ start: 0, end: 0, bottom: TOAST_BOTTOM_GAP_PX });
  const remeasure = useCallback(() => {
    const next = measurePlacement();
    setPlacement((prev) => (samePlacement(prev, next) ? prev : next));
  }, []);

  // 본문 열·비켜 설 요소의 크기가 바뀌면(사이드바 접기, 입력창이 여러 줄로 늘어남, 창 크기) 다시 잰다. 화면을 옮기면 요소가 바뀐다
  useLayoutEffect(() => {
    remeasure();
    window.addEventListener("resize", remeasure);
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(() => remeasure()) : null;
    const clearances = [...document.querySelectorAll(TOAST_CLEARANCE_SELECTOR)];
    const watchSizes = () => {
      if (!observer) return;
      observer.disconnect();
      const main = document.querySelector(TOAST_MAIN_SELECTOR);
      if (main) observer.observe(main);
      for (const el of clearances) {
        for (const target of el.getClientRects().length > 0 ? [el] : [...el.children]) observer.observe(target);
      }
    };
    watchSizes();
    // 상자 없는 감싸개 안의 것이 생기거나 사라지면(입력창 머리의 컨텍스트 줄 — 답이 오면 생긴다) 새 자식을 지켜보고 다시 잰다.
    // 감싸개의 바로 아래 자식만 본다(스트리밍처럼 안쪽 글자가 바뀌는 것은 부르지 않는다)
    const children = typeof MutationObserver === "function"
      ? new MutationObserver(() => {
          watchSizes();
          remeasure();
        })
      : null;
    if (children) for (const el of clearances) children.observe(el, { childList: true });
    return () => {
      window.removeEventListener("resize", remeasure);
      observer?.disconnect();
      children?.disconnect();
    };
  }, [remeasure, pathname]);

  const overrides = useMemo(
    () => ({ [locale]: { "@astryx.toast.dismiss": t("dismiss"), "@astryx.toast.viewport": t("region") } }),
    [locale, t],
  );
  // 뷰포트 자체의 아래 여백(Astryx: --spacing-4 + 안전 영역)을 빼서 토스트 아래 끝이 정확히 placement.bottom 에 오게 한다
  const layerInset = useMemo(
    () => ({
      blockEnd: `calc(${placement.bottom}px - var(--spacing-4) - env(safe-area-inset-bottom, 0px))`,
      inlineStart: placement.start,
      inlineEnd: placement.end,
    }),
    [placement],
  );
  return (
    <InternationalizationProvider locale={locale} overrides={overrides}>
      <ToastViewport position="bottomEnd" maxVisible={TOAST_MAX_VISIBLE} layerInset={layerInset}>
        <ToastBridge onBeforeShow={remeasure} />
      </ToastViewport>
    </InternationalizationProvider>
  );
}
