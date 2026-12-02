import { redirect } from "next/navigation";
import { extensionWorkspacePath } from "@/lib/extensions-workspace";
import type { WebAddonPage } from "../../types";

export const skillRuntimePages: readonly WebAddonPage[] = [
  { path: "skill-library", render: ({ segments }) => (segments.length === 0 ? redirect(extensionWorkspacePath({ type: "skill" })) : null) },
];
