import { redirect } from "next/navigation";
import { legacyExtensionSettingsPath } from "@/lib/extensions-workspace";
import SettingsScreen from "./settings-screen";

export default async function SettingsRoute({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const destination = legacyExtensionSettingsPath(await searchParams);
  if (destination) redirect(destination);
  return <SettingsScreen />;
}
