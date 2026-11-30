import { notFound } from "next/navigation";
import { InstallPage } from "@/components/install/install-page";
import { isInstallPlanId } from "@/lib/install-plan";

/** 설치 — 만들어 둔 계획을 확인하거나 결과를 본다 */
export default async function Page({ params }: { params: Promise<{ planId: string }> }) {
  const { planId } = await params;
  if (!isInstallPlanId(planId)) notFound();
  return <InstallPage planId={planId} />;
}
