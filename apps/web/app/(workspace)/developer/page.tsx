"use client";

import { useEffect, useState } from "react";
import { useTranslations } from "next-intl";
import { ScrollText, KeyRound, MessageSquare } from "lucide-react";
import {
  PageHeader,
  PageBody,
  PageFrame,
  Card,
  CardHeader,
  CardTitle,
  CardContent,
} from "@/components/ui/primitives";
import NextLink from "next/link";
import { Link } from "@astryxdesign/core/Link";
import { developerQuickStartCommands } from "@openmake/shared-types";
import { DeveloperTabs } from "@/components/hub-tabs";

const FALLBACK_ORIGIN = "https://your-instance.example.com";

export default function DeveloperPage() {
  const t = useTranslations("developer");

  const [origin, setOrigin] = useState(FALLBACK_ORIGIN);
  useEffect(() => {
    if (typeof window !== "undefined") setOrigin(window.location.origin);
  }, []);
  const examples = developerQuickStartCommands(origin);
  const steps = [
    { id: "apiKey", href: "/api-access", code: "export OPENMAKE_API_KEY='YOUR_OPENMAKE_API_KEY'" },
    { id: "models", code: examples.models },
    { id: "chatCompletion", code: examples.chatCompletion },
    { id: "streaming", code: examples.streaming },
  ] as const;

  return (
    // 쪽 틀 wide(1120) — 개발자 허브(문서 · API 접근 · 데스크톱 앱) 탭끼리 같은 폭이라 머리가 움직이지 않는다.
    <PageFrame width="wide">
      <PageHeader
        title={t("pageTitle")}
        description={t("pageDescription")}
      />
      <DeveloperTabs />

      <PageBody className="space-y-6">
          {/* API 기본 정보 */}
          <Card>
            <CardHeader className="flex items-center gap-2">
              <ScrollText className="h-4 w-4 text-accent" />
              <CardTitle>{t("apiInfo.title")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div>
                <p className="mb-1 text-xs font-medium text-fg-2">Base URL</p>
                <pre className="rounded-md bg-surface-2 p-3 text-xs text-fg-2 overflow-x-auto font-mono">
                  {`${origin}/api/v1`}
                </pre>
              </div>
              <div>
                <p className="mb-1 text-xs font-medium text-fg-2">{t("apiInfo.apiVersionLabel")}</p>
                <pre className="rounded-md bg-surface-2 p-3 text-xs text-fg-2 overflow-x-auto font-mono">
                  {t("apiInfo.versionBlock")}
                </pre>
              </div>
              <p className="text-sm text-fg-2">
                {t.rich("apiInfo.description", {
                  code: (chunks) => (
                    <code className="rounded bg-surface-2 px-1 py-0.5 font-mono text-xs">
                      {chunks}
                    </code>
                  ),
                })}
              </p>
              <Link href="/api/openapi.json" hasUnderline>{t("openApiReference")}</Link>
            </CardContent>
          </Card>

          {/* 인증 방식 */}
          <Card>
            <CardHeader className="flex items-center gap-2">
              <KeyRound className="h-4 w-4 text-accent" />
              <CardTitle>{t("auth.title")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-4">
              <div>
                <p className="mb-2 text-sm font-medium text-fg">{t("auth.apiKeyTitle")}</p>
                <p className="mb-2 text-sm text-fg-2">
                  {t.rich("auth.apiKeyDesc", {
                    code: (chunks) => (
                      <code className="rounded bg-surface-2 px-1 py-0.5 font-mono text-xs">
                        {chunks}
                      </code>
                    ),
                  })}
                </p>
                <pre className="rounded-md bg-surface-2 p-3 text-xs text-fg-2 overflow-x-auto font-mono">
                  {`Authorization: Bearer omk_live_xxxxxxxxxxxxxxxx`}
                </pre>
              </div>
              <div>
                <p className="mb-2 text-sm font-medium text-fg">{t("auth.jwtTitle")}</p>
                <p className="mb-2 text-sm text-fg-2">
                  {t("auth.jwtDesc")}
                </p>
              </div>
            </CardContent>
          </Card>

          {/* Quick Start */}
          <Card>
            <CardHeader className="flex items-center gap-2">
              <MessageSquare className="h-4 w-4 text-accent" />
              <CardTitle>{t("quickStart")}</CardTitle>
            </CardHeader>
            <CardContent className="space-y-6">
              {steps.map((s, index) => (
                <div key={s.id}>
                  <div className="mb-2 flex items-center gap-2">
                    <span className="flex h-5 w-5 items-center justify-center rounded-full bg-accent-soft text-xs font-bold text-accent">
                      {index + 1}
                    </span>
                    <p className="text-sm font-semibold text-fg">{t(`steps.${s.id}.title`)}</p>
                  </div>
                  <p className="mb-2 text-sm text-fg-2">{t(`steps.${s.id}.description`)}</p>
                  {"href" in s && (
                    <div className="mb-2"><Link as={NextLink} href={s.href} hasUnderline>{t("manageApiKey")}</Link></div>
                  )}
                  {s.code && (
                    <pre className="rounded-md bg-surface-2 p-3 text-xs text-fg-2 overflow-x-auto font-mono">
                      {s.code}
                    </pre>
                  )}
                </div>
              ))}
            </CardContent>
          </Card>
      </PageBody>
    </PageFrame>
  );
}
