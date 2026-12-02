import { ExtensionsWorkspace } from "@/components/extensions/extensions-workspace";
import { readExtensionLocation } from "@/lib/extensions-workspace";

export default async function ExtensionsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  return <ExtensionsWorkspace {...readExtensionLocation(await searchParams)} />;
}
