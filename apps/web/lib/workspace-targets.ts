export type ApprovalSection = "tasks" | "skills" | "mcp" | "agents";

export function workspaceTargetId(value: string | null): string | undefined {
  return value && value.length <= 200 ? value : undefined;
}

export function approvalTargetPath(section: ApprovalSection, item: string): string {
  const query = new URLSearchParams({ section, item });
  return `/approvals?${query}#approval-${section}`;
}

export function customAgentPath(id: string): string {
  return `/custom-agents?${new URLSearchParams({ item: id })}`;
}
