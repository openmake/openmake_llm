import { redirect } from "next/navigation";
import { legacyExtensionPath } from "@/lib/extensions-workspace";
import type { WebAddonPage } from "../../types";

export const skillRuntimePages: readonly WebAddonPage[] = [
  { path: "skill-library", render: ({ segments, searchParams }) => (segments.length === 0 ? redirect(legacyExtensionPath(searchParams, { type: "skill" })) : null) },
];
