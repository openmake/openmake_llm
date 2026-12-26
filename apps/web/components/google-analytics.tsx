"use client";

import Script from "next/script";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect } from "react";
import { GA_MEASUREMENT_IDS, useAnalyticsState } from "@/lib/analytics";

/** page_view 경로 — 공유 페이지(/shared/…)는 query 의 token 이 유일한 비밀이라 경로만 보낸다. */
export function gaPagePath(pathname: string, query: string): string {
  if (pathname.startsWith("/shared/") || !query) return pathname;
  return `${pathname}?${query}`;
}

// 켜도 되는지와 gtag 명령 큐 부트스트랩('js'→'config')은 lib/analytics.ts 가 맡는다 —
// 여기서는 켜져 있을 때 page_view(켜진 순간의 화면과 SPA 라우트 전환)를 보내고 gtag.js 로더를 넣는다.
export function GoogleAnalytics({ nonce }: { nonce?: string }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { running } = useAnalyticsState();

  useEffect(() => {
    if (!running || !window.gtag) return;

    const pagePath = gaPagePath(pathname, searchParams.toString());
    // config({page_path}) 재호출 방식은 첫 로드에서 부트스트랩 config(send_page_view:false)와
    // 큐에서 병합돼 랜딩 page_view 가 억제된다(2026-08-10 외부 경로 실측) — 명시적 page_view
    // 이벤트로 전송한다. send_to 미지정이라 구성된 두 측정 ID 모두에 전달된다.
    window.gtag("event", "page_view", {
      page_location: window.location.origin + pagePath,
      page_path: pagePath,
      page_title: document.title,
    });
  }, [running, pathname, searchParams]);

  if (!running) return null;

  return (
    <Script
      nonce={nonce}
      src={`https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_IDS[0]}`}
      strategy="afterInteractive"
    />
  );
}
