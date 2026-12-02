/** 확장 워크스페이스의 플러그인 관리·카탈로그·게시 기여. */
import type { WebAddon } from "../types";
import { ExtensionsSection } from "./components/extensions-section";

export const extensionCurationAddon: WebAddon = {
  id: "extension-curation",
  extensionWorkspace: { type: "plugin", views: ["installed", "discover", "create"], Component: ExtensionsSection },
};
