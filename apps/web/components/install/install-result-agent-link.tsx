"use client";

import NextLink from "next/link";
import { Link } from "@astryxdesign/core/Link";
import { customAgentPath } from "@/lib/workspace-targets";
import { z } from "@/lib/zod";

const CATALOG_ID = "openmake.cc:install-result";

// 설치 결과가 여는 A2UI 표면. 링크 대상은 등록된 내부 경로로 고정한다.
const agentLinkSurface = z.strictObject({
  version: z.literal("1.0"),
  createSurface: z.strictObject({
    surfaceId: z.string(),
    catalogId: z.literal(CATALOG_ID),
    dataModel: z.strictObject({ label: z.string(), agentId: z.string().min(1).max(200) }),
    components: z.tuple([z.strictObject({
      id: z.literal("root"),
      component: z.literal("CustomAgentsLink"),
      label: z.strictObject({ "@path": z.literal("/label") }),
      href: z.literal("/custom-agents"),
    })]),
  }),
});

function AgentLinkSurface({ message }: { message: z.infer<typeof agentLinkSurface> }) {
  const parsed = agentLinkSurface.safeParse(message);
  if (!parsed.success) return null;
  const { dataModel, components: [link] } = parsed.data.createSurface;
  const bindings = { "/label": dataModel.label };
  return <Link as={NextLink} href={customAgentPath(dataModel.agentId)} hasUnderline>{bindings[link.label["@path"]]}</Link>;
}

export function InstallResultAgentLink({ planId, agentId, label }: { planId: string; agentId: string; label: string }) {
  return (
    <AgentLinkSurface message={{
      version: "1.0",
      createSurface: {
        surfaceId: `install-result-agents-${planId}-${agentId}`,
        catalogId: CATALOG_ID,
        dataModel: { label, agentId },
        components: [{
          id: "root",
          component: "CustomAgentsLink",
          label: { "@path": "/label" },
          href: "/custom-agents",
        }],
      },
    }} />
  );
}
