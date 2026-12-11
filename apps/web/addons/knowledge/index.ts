/**
 * knowledge-runtime add-on (웹) — 사이드바 Knowledge 섹션 + 대화 상단 연결 배너.
 * 목록·상세 페이지는 화면 레지스트리(addons/pages.ts ← pages/index.tsx)에 등록하고 Base 의 catch-all 라우트가 렌더한다.
 * 서버에서 꺼진 경우 useEnabledWebAddons 가 걸러 사이드바 섹션·배너가 사라진다.
 */
import { Library } from "lucide-react";
import type { WebAddon } from "../types";
import { KNOWLEDGE_ADDON_ID } from "./constants";
import { KnowledgeSidebarSection } from "./components/sidebar-section";
import { KnowledgeChatBanner } from "./components/chat-banner";

export const knowledgeAddon: WebAddon = {
  id: KNOWLEDGE_ADDON_ID,
  sidebarSections: [
    {
      id: KNOWLEDGE_ADDON_ID,
      order: 10,
      Component: KnowledgeSidebarSection,
      // 접힌 레일에서는 프로젝트 목록 화면으로 가는 아이콘 하나(섹션 머리의 링크와 같은 곳, 섹션처럼 게스트에겐 숨긴다)
      rail: { href: "/knowledge", Icon: Library, labelKey: "knowledge.sectionTitle", signedInOnly: true },
    },
  ],
  chatContextBanners: [{ order: 10, Component: KnowledgeChatBanner }],
};
