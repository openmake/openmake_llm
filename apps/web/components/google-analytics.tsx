"use client";

import Script from "next/script";
import { usePathname, useSearchParams } from "next/navigation";
import { useEffect, useRef } from "react";
import { GA_MEASUREMENT_IDS, useAnalyticsState } from "@/lib/analytics";

/** 화면을 가르는 값과 캠페인 표시만 남긴다. 나머지에는 공유 링크의 token, 설치 화면의 서버 주소처럼 보내면 안 되는 값이 있다 */
const SENT_QUERY = /^(tab|view|utm_[a-z_]+)$/;

/** 통계에 보내는 경로 — 주소의 나머지 값은 뺀다 */
export function gaPagePath(pathname: string, query: string): string {
  const sent = new URLSearchParams([...new URLSearchParams(query)].filter(([key]) => SENT_QUERY.test(key))).toString();
  return sent ? `${pathname}?${sent}` : pathname;
}

/** 앱에 들어오기 전 화면의 주소 — 다른 사이트는 도메인만 남긴다. 주소 전체를 넘겨주는 사이트도 있다 */
export function gaReferrer(referrer: string, origin: string): string {
  if (!referrer) return "";
  const url = new URL(referrer);
  return url.origin === origin ? origin + gaPagePath(url.pathname, url.search) : `${url.origin}/`;
}

// 켜도 되는지와 gtag 명령 큐 부트스트랩('js'→'config')은 lib/analytics.ts 가 맡는다 —
// 여기서는 켜져 있을 때 page_view(켜진 순간의 화면과 SPA 라우트 전환)를 보내고 gtag.js 로더를 넣는다.
export function GoogleAnalytics({ nonce }: { nonce?: string }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const { running } = useAnalyticsState();
  const lastLocation = useRef<string | null>(null);

  useEffect(() => {
    if (!running || !window.gtag) return;

    const pagePath = gaPagePath(pathname, searchParams.toString());
    const pageLocation = window.location.origin + pagePath;
    // gtag.js 는 page_view 가 아닌 이벤트(로그인·머문 시간 등)에 주소창의 값을 그대로 붙인다 — 모든 이벤트가 추린 주소를 쓰게 한다
    window.gtag("set", { page_location: pageLocation, page_referrer: lastLocation.current ?? gaReferrer(document.referrer, window.location.origin) });
    lastLocation.current = pageLocation;
    // config({page_path}) 재호출 방식은 첫 로드에서 부트스트랩 config(send_page_view:false)와
    // 큐에서 병합돼 랜딩 page_view 가 억제된다(2026-08-10 외부 경로 실측) — 명시적 page_view
    // 이벤트로 전송한다. send_to 미지정이라 구성된 두 측정 ID 모두에 전달된다.
    window.gtag("event", "page_view", {
      page_location: pageLocation,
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
