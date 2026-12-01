/**
 * 설치 API 호출 — 계획 만들기·읽기·적용·연결. 응답 모양과 판정은 lib/install-plan.ts.
 */
import type { ApiRequestOptions } from "@openmake/api-client";
import type { ApiSuccess } from "@openmake/shared-types";
import { ApiClient } from "@/lib/api-client";
import type { AppliedPlan, ApplyBody, ComponentContent, CreatedPlan, InstallChoice, InstallPlanView, InstallTarget } from "@/lib/install-plan";

const PLANS = "/api/install/plans";
const planUrl = (planId: string) => `${PLANS}/${encodeURIComponent(planId)}`;

export interface PlanOptions {
  /** 후보 목록에서 고른 것 */
  choice?: InstallChoice;
  /** 비공개 원본 접근용 — 저장하지 않는다 */
  accessToken?: string;
}

/** 원본을 읽어 계획을 만든다 — 아무것도 설치하지 않는다 */
export async function createInstallPlan(target: InstallTarget, options: PlanOptions = {}): Promise<CreatedPlan> {
  const { choice, accessToken } = options;
  const picked = choice ? (choice.path ? { path: choice.path } : { choice: choice.name }) : {};
  const extra = { ...picked, ...(accessToken ? { accessToken } : {}) };
  const res =
    "endpoint" in target
      ? await ApiClient.post<ApiSuccess<CreatedPlan>>(target.endpoint, extra)
      : await ApiClient.post<ApiSuccess<CreatedPlan>>(PLANS, { ...target, ...extra });
  return res.data;
}

export async function getInstallPlan(planId: string, options?: ApiRequestOptions): Promise<InstallPlanView> {
  const res = await ApiClient.get<ApiSuccess<{ plan: InstallPlanView }>>(planUrl(planId), options);
  return res.data.plan;
}

export async function getInstallComponent(planId: string, componentId: string): Promise<ComponentContent> {
  const res = await ApiClient.get<ApiSuccess<{ component: ComponentContent }>>(
    `${planUrl(planId)}/component?componentId=${encodeURIComponent(componentId)}`,
  );
  return res.data.component;
}

export async function applyInstallPlan(planId: string, body: ApplyBody): Promise<AppliedPlan> {
  const res = await ApiClient.post<ApiSuccess<{ plan: AppliedPlan }>>(`${planUrl(planId)}/apply`, body);
  return res.data.plan;
}

export async function reconnectInstall(planId: string): Promise<AppliedPlan> {
  const res = await ApiClient.post<ApiSuccess<{ plan: AppliedPlan }>>(`${planUrl(planId)}/reconnect`, {});
  return res.data.plan;
}

/** 확인하지 않은 계획 버리기 — 실패해도 서버가 시간이 지나면 지운다 */
export async function discardInstallPlan(planId: string): Promise<void> {
  try {
    await ApiClient.del(planUrl(planId));
  } catch {
    /* 남아도 만료로 지워진다 */
  }
}

/** 로그인이 필요한 서버 — 로그인 주소를 받아 온다. 이미 로그인돼 있으면 null */
export async function startServerSignIn(signInPath: string): Promise<string | null> {
  const res = await ApiClient.post<ApiSuccess<{ authorized: boolean; authorizationUrl: string | null }>>(signInPath, {});
  return res.data.authorizationUrl;
}
