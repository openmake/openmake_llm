/**
 * mcp-runtime add-on (웹) — MCP 카탈로그·확장 워크스페이스의 커넥터·확장 설치분 MCP 서버 승인 섹션·관리자 MCP 모니터링/카탈로그 (2026-10-18).
 * 서버의 MCP 런타임·저장(`mcp_servers` 등)을 소유한 add-on 과 같은 id 라, 서버에서 꺼지면 `useEnabledWebAddons` 가
 * 진입점(확장 워크스페이스·승인 섹션·배지 합산·관리자 탭·바로가기)을 함께 걷는다. 화면은 pages/index.tsx → addons/pages.ts.
 */
import { Boxes, Server } from "lucide-react";
import { ApiClient } from "@/lib/api-client";
import { extensionWorkspacePath } from "@/lib/extensions-workspace";
import type { ExtensionWorkspacePanelProps, WebAddon } from "../types";
import { ConnectorsSection } from "./components/connectors-section";
import { McpDrafts } from "./components/mcp-drafts";
import { McpCatalogPanel } from "./pages/mcp-catalog-page";

function McpWorkspacePanel(props: ExtensionWorkspacePanelProps) {
  return props.view === "discover" ? <McpCatalogPanel {...props} /> : <ConnectorsSection {...props} />;
}

export const mcpRuntimeAddon: WebAddon = {
  id: "mcp-runtime",
  // 관리자 허브 — 모니터링은 평가(60)와 감사 로그(70) 사이, 카탈로그는 알림(80)과 모델 역할(90) 사이(종전 자리)
  hubTabs: [
    { hub: "admin", href: "/admin/mcp-monitoring", labelKey: "nav.items.mcpMonitoring", order: 65 },
    { hub: "admin", href: "/admin/mcp-catalog", labelKey: "nav.items.mcpCatalogAdmin", order: 85 },
  ],
  // 승인함 — 스킬(20) 다음, Custom Agent(40) 앞. 승인 후 연결되어야 채팅에서 도구로 쓰인다
  approvalSections: [
    {
      id: "mcp",
      order: 30,
      Icon: Server,
      titleKey: "approvals.mcp.title",
      hintKey: "approvals.mcp.hint",
      Component: McpDrafts,
      async countPending() {
        const r = await ApiClient.get<{ data: unknown[] }>("/api/mcp/servers/drafts", { redirectOnUnauthorized: false });
        return r.data?.length ?? 0;
      },
    },
  ],
  extensionWorkspace: { type: "mcp", views: ["installed", "discover"], Component: McpWorkspacePanel },
  // 관리자 대시보드 — 시스템(10) 앞
  adminQuickLinks: [
    { href: extensionWorkspacePath({ view: "discover", source: "templates" }), order: 5, titleKey: "admin.quickLinks.models.title", descKey: "admin.quickLinks.models.desc", Icon: Boxes },
  ],
};
