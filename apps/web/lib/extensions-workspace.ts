export const EXTENSIONS_PATH = "/extensions";

export type ExtensionView = "installed" | "discover" | "create";
export type ExtensionType = "plugin" | "skill" | "mcp";
export type ExtensionSource = "shared" | "curated" | "templates";

interface ExtensionLocation {
  view?: ExtensionView;
  type?: ExtensionType;
  source?: ExtensionSource;
  item?: string;
  edit?: boolean;
}

export function extensionWorkspacePath({ view, type, source, item, edit }: ExtensionLocation = {}): string {
  const query = new URLSearchParams();
  if (view && view !== "installed") query.set("view", view);
  if (type) query.set("type", type);
  if (source) query.set("source", source);
  if (item) query.set("item", item);
  if (edit && item && type === "skill") query.set("action", "edit");
  const search = query.toString();
  return search ? `${EXTENSIONS_PATH}?${search}` : EXTENSIONS_PATH;
}

export function readExtensionLocation(query: Record<string, string | string[] | undefined>) {
  const { view, type, source, item, action } = query;
  return {
    view: view === "discover" || view === "create" ? view : "installed",
    type: type === "plugin" || type === "skill" || type === "mcp" ? type : undefined,
    source: source === "shared" || source === "curated" || source === "templates" ? source : undefined,
    item: typeof item === "string" && item.length <= 200 && item ? item : undefined,
    edit: type === "skill" && action === "edit",
  } satisfies ExtensionLocation;
}

export function legacyExtensionSettingsPath(query: Record<string, string | string[] | undefined>) {
  if (query.tab === "extensions") return extensionWorkspacePath({ type: "plugin" });
  if (query.tab !== "connectors") return null;

  // 기존 OAuth 콜백과 저장된 설치 카드가 모두 이 주소를 쓴다.
  const destination = new URL(extensionWorkspacePath({ type: "mcp" }), "http://localhost");
  for (const name of ["mcpOauth", "server", "reason"]) {
    const value = query[name];
    if (typeof value === "string") destination.searchParams.set(name, value);
  }
  return destination.pathname + destination.search;
}

export function matchesExtensionSearch(query: string, ...values: (string | null | undefined)[]): boolean {
  const search = query.trim().toLowerCase();
  return !search || values.some((value) => value?.toLowerCase().includes(search));
}
