"use client";

/**
 * 채팅 상단 Knowledge 배너 — 열린 대화가 Space 에 연결돼 있으면 얇은 표시줄을 보인다(표시일 뿐, 권한 근거 아님).
 * 서버 GET /api/knowledge/bindings/:sessionId 로 판정하고, 세션이 없으면 조회 자체를 건너뛴다.
 * 게스트(로그인 사용자 없음)는 조회하지 않는다 — Knowledge 는 회원 전용(requireAuth)이라 401 → refresh 401 →
 * 로그인 화면 이동으로 첫 답변 전에 채팅이 끊겼다(운영 1.173.5 게스트 4/4). 회원의 조회 실패도 화면을 옮기지
 * 않는다(api.getBinding — 보호 API 의 401·회원 만료 안내는 채팅·사이드바 등 본 호출이 그대로 맡는다).
 */
import Link from "next/link";
import { BookOpen } from "lucide-react";
import { useQuery } from "@tanstack/react-query";
import { useTranslations } from "next-intl";
import { useAppStore } from "@/lib/store";
import { knowledgeApi } from "../api";
import { qk } from "../constants";

export function KnowledgeChatBanner({ sessionId }: { sessionId: string | null }) {
  const t = useTranslations("knowledge");
  const signedIn = useAppStore((s) => !!s.auth.currentUser);
  const { data } = useQuery({
    queryKey: sessionId ? qk.binding(sessionId) : ["knowledge", "binding", "none"],
    queryFn: () => knowledgeApi.getBinding(sessionId!),
    enabled: !!sessionId && signedIn,
    retry: false,
  });

  const space = data?.space;
  if (!space) return null;

  return (
    <div className="flex items-center gap-2 border-b border-border bg-accent-soft/40 px-5 py-1.5 text-xs text-fg-2">
      <BookOpen className="h-3.5 w-3.5 shrink-0 text-accent" />
      <Link href={`/knowledge/${space.id}`} className="font-medium text-accent hover:underline">
        <span className="mr-1">{space.icon || "📚"}</span>
        {space.name}
      </Link>
      <span className="truncate text-muted">{t("banner.text")}</span>
    </div>
  );
}
