"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { PageBody, PageFrame, PageHeader } from "@/components/ui/primitives";
import { INSTALL_PATH, installAddressPath, installPlanPath } from "@/lib/install-plan";
import { loginHref } from "@/lib/login-return";
import { useAppStore } from "@/lib/store";
import { useAuthBusy } from "@/lib/use-auth-busy";
import { InstallFlow } from "./install-flow";

/** 주소창만 바꾼다 — 화면(고른 것·입력한 값)은 그대로 두고, 새로고침하면 그 계획이 다시 열린다 */
const showPath = (path: string) => window.history.replaceState(null, "", path);

/** 설치 페이지 — 주소 입력(/install) 또는 만들어 둔 계획(/install/<id>) */
export function InstallPage({ planId, initialAddress }: { planId?: string; initialAddress?: string }) {
  const t = useTranslations("install");
  const tBusy = useTranslations("authBusy");
  const busy = useAuthBusy();
  const signedOut = useAppStore((s) => s.authResolved && !s.auth.currentUser);
  const here = planId ? installPlanPath(planId) : installAddressPath(initialAddress);
  return (
    // 쪽 틀 default(960) — 한 열 흐름이라 넓힐 것이 없다. 카드(설치 대화 상자와 같은 672 폭)는 머리와 같은 왼쪽 선에 둔다.
    // --install-inset 은 스크롤 영역(틀)의 아래 여백과 같아야 계획 확인의 고정 단추 줄이 틈 없이 붙는다(틀: 24, lg 28).
    <PageFrame>
      <PageHeader title={t("title")} description={t("description")} />
      <PageBody>
        <div className="w-full max-w-2xl rounded-xl border border-border bg-surface p-5 [--install-inset:1.5rem] lg:[--install-inset:1.75rem]">
          {busy ? <p role="status" className="text-sm text-fg-2">{tBusy("note")}</p> : signedOut ? (
            <p className="text-sm text-fg-2">
              {t("signInFirst")}{" "}
              <Link href={loginHref(here)} className="font-medium text-accent hover:underline">
                {t("connection.signIn")}
              </Link>
            </p>
          ) : (
            <InstallFlow
              planId={planId}
              initialAddress={initialAddress}
              onPlan={(plan) => showPath(installPlanPath(plan.id))}
              onRestart={() => showPath(INSTALL_PATH)}
            />
          )}
        </div>
      </PageBody>
    </PageFrame>
  );
}
