"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { PageBody, PageHeader } from "@/components/ui/primitives";
import { INSTALL_PATH, installAddressPath, installPlanPath } from "@/lib/install-plan";
import { loginHref } from "@/lib/login-return";
import { useAppStore } from "@/lib/store";
import { InstallFlow } from "./install-flow";

/** 주소창만 바꾼다 — 화면(고른 것·입력한 값)은 그대로 두고, 새로고침하면 그 계획이 다시 열린다 */
const showPath = (path: string) => window.history.replaceState(null, "", path);

/** 설치 페이지 — 주소 입력(/install) 또는 만들어 둔 계획(/install/<id>) */
export function InstallPage({ planId, initialAddress }: { planId?: string; initialAddress?: string }) {
  const t = useTranslations("install");
  const signedOut = useAppStore((s) => s.authResolved && !s.auth.currentUser);
  const here = planId ? installPlanPath(planId) : installAddressPath(initialAddress);
  return (
    <>
      <PageHeader title={t("title")} description={t("description")} />
      <PageBody>
        <div className="mx-auto w-full max-w-2xl rounded-xl border border-border bg-surface p-5 [--install-inset:1.5rem]">
          {signedOut ? (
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
    </>
  );
}
