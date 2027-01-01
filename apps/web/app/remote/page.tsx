/**
 * 폰에서 보기 — PC 의 OpenMake Code 를 폰에서 보고 답하는 화면. 로그인 없이 열리고, 계정 API 를 부르지 않는다.
 *
 * PC 의 QR 을 찍으면 `/remote#omk1.…` 이 열린다. `#` 뒤는 서버로 오지 않고, 화면이 읽은 즉시 주소에서 지운다.
 * 이 경로만의 틀(분석·로그인 확인이 없는 레이아웃, 강제 CSP)은 lib/remote-route.ts 와 proxy.ts 가 정한다.
 */
import type { Metadata } from "next";
import { NextIntlClientProvider } from "next-intl";
import { getLocale } from "next-intl/server";
import en from "@/messages/en.json";
import ko from "@/messages/ko.json";
import { RemoteViewer } from "./viewer";
import "./remote.css";

/** 이 화면은 한국어와 영어로만 보인다. 다른 언어의 글은 아직 쓰지 않는다 */
const textOf = async () => ((await getLocale()) === "ko" ? { locale: "ko", remote: ko.remote } : { locale: "en", remote: en.remote });

export async function generateMetadata(): Promise<Metadata> {
  const { remote } = await textOf();
  return { title: `${remote.title} · OpenMake Code`, robots: { index: false, follow: false }, referrer: "no-referrer" };
}

export default async function RemotePage() {
  const { locale, remote } = await textOf();
  return (
    <NextIntlClientProvider locale={locale} messages={{ remote }}>
      <div className="omk-remote" lang={locale}>
        <RemoteViewer />
      </div>
    </NextIntlClientProvider>
  );
}
