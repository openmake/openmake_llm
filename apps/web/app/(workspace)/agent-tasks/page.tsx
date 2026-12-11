"use client";

/**
 * 에이전트 작업 목록 — 화면 본체는 components/agent-tasks/task-list-screen.
 *
 * 작업 상세는 쪽(`/agent-tasks/<id>`)이다. 예전 주소 `?task=<id>`(알림·히스토리·승인함·데스크톱 앱 링크)로 들어오면
 * 새 주소로 바꿔 넘긴다 — 뒤로 가기에 옛 주소가 남지 않게 replace.
 */
import { Suspense, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { LoaderCircle } from "lucide-react";
import { AgentTasksListScreen } from "@/components/agent-tasks/task-list-screen";
import { agentTaskPath } from "@/components/agent-tasks/task-model";

function legacyTaskParam(params: URLSearchParams | null): string | null {
  // 라우터 문맥이 없는 곳(시험)에서는 주소창을 직접 읽는다
  const source = params ?? (typeof window !== "undefined" ? new URLSearchParams(window.location.search) : null);
  const id = source?.get("task")?.trim();
  return id ? id : null;
}

function AgentTasksRoute() {
  const params = useSearchParams();
  const router = useRouter();
  const t = useTranslations("agentTasks");
  const legacy = params ? legacyTaskParam(params) : null;

  useEffect(() => {
    const id = legacyTaskParam(params);
    if (id) router.replace(agentTaskPath(id));
  }, [params, router]);

  if (legacy) {
    return (
      <div className="grid flex-1 place-items-center" role="status">
        <LoaderCircle className="h-5 w-5 animate-spin text-muted" aria-hidden />
        <span className="sr-only">{t("loading")}</span>
      </div>
    );
  }
  return <AgentTasksListScreen />;
}

export default function AgentTasksPage() {
  return (
    <Suspense fallback={null}>
      <AgentTasksRoute />
    </Suspense>
  );
}
