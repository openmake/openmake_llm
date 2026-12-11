"use client";

/**
 * 조직 배포 모드 배지(§8-1) — 갤러리 조직 항목(`deployment_mode`)·설치 목록 행(`org_deployment.mode`)에 붙는다.
 * default_off(갤러리에만)는 배지를 그리지 않는다. 서버 플래그가 꺼져 있으면 필드가 오지 않아 아무것도 그리지 않는다.
 */
import { StatusBadge } from "@/components/ui/primitives";
import { useTranslations } from "next-intl";

export type ExtensionDeploymentMode = "default_off" | "default_on" | "required";

export interface ExtensionOrgDeployment {
  mode: ExtensionDeploymentMode;
  removable: boolean;
  organizations?: Array<{ id: string; name: string; mode: ExtensionDeploymentMode }>;
}

export function DeploymentModeBadge({ mode }: { mode?: ExtensionDeploymentMode | null }) {
  const t = useTranslations("extensions.deployment");
  if (mode !== "required" && mode !== "default_on") return null;
  return <StatusBadge tone={mode === "required" ? "warning" : "accent"} label={t(mode === "required" ? "required" : "defaultOn")} />;
}
