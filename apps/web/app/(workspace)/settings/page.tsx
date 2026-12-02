import { redirect } from "next/navigation";
import { legacyExtensionSettingsPath } from "@/lib/extensions-workspace";
import SettingsScreen from "./settings-screen";

export default async function SettingsRoute({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const query = await searchParams;
  if (query.tab === "interface") {
    const next = new URLSearchParams({ tab: "general" });
    for (const [key, value] of Object.entries(query)) {
      if (key === "tab" || value === undefined) continue;
      for (const entry of Array.isArray(value) ? value : [value]) next.append(key, entry);
    }
    redirect(`/settings?${next}`);
  }
  const destination = legacyExtensionSettingsPath(query);
  if (destination) redirect(destination);
  return <SettingsScreen />;
}
