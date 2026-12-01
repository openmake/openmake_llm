/** 확장 탭이 쓰는 서버 응답 모양 */
import type { ExtensionDeploymentMode, ExtensionOrgDeployment } from "./components/extension-deployment-badge";

export type ExtensionVisibility = "private" | "shared" | "organization";

export interface UserExtension {
  id: string;
  name: string;
  version: string;
  description: string | null;
  source_url: string;
  source_ref: string;
  visibility?: ExtensionVisibility;
  created_at?: string;
  /** 설치 기록 — 원본의 종류와 설치할 때의 안내(가져오지 못한 구성요소 등) */
  manifest?: { sourceKind?: string; warnings?: string[] };
  /** 권한 상태 (190) — lib/extension-permission-state 가 분류한다 */
  permission_state?: string | null;
  permissions_granted?: string[] | null;
  permissions_requested?: string[] | null;
  /** 조직 배포 모드(§8-1) — 배포로 설치된 행에만 온다(서버 플래그 OFF 면 없음) */
  org_deployment?: ExtensionOrgDeployment;
}

export interface GalleryExtension extends UserExtension {
  owned: boolean;
  /** 조직 배포 모드(§8-1) — 활성 조직 공개 항목에만 온다 */
  deployment_mode?: ExtensionDeploymentMode;
}

export interface CatalogPlugin {
  name: string;
  description?: string;
  version?: string;
  /** 동기화 시점 사전 판정 — false 면 설치 구성요소(스킬/MCP) 없음 → UI 미노출 */
  installable?: boolean;
  /** 마켓플레이스 분류 (marketplace.json category) — 카테고리 필터용 */
  category?: string;
  /** 설명 한국어 번역 (동기화 후단 배치) — ko 로케일에서 우선 노출, 없으면 원문 */
  description_ko?: string;
  /** 플러그인 루트에 MCP 정의가 있는가(동기화 시 트리로 판정) — 없으면 미상 */
  hasMcp?: boolean;
}

export interface CatalogSource {
  id: string;
  url: string;
  name: string;
  description: string | null;
  plugins: CatalogPlugin[];
  last_synced_at?: string;
}

export interface ExtensionComponents {
  skills: Array<{ id: string; name: string; status: string }>;
  mcpServers: Array<{ id: string; name: string; status: string; enabled: boolean }>;
  /** agents/*.md → Custom Agent (Phase 2, 103) */
  agents?: Array<{ id: string; name: string; status: string }>;
}
