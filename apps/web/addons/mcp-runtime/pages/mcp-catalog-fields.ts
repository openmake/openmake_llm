/**
 * MCP 카탈로그 설치 폼의 순수 함수 — 템플릿 → 입력 필드, 입력값 → 설치할 것.
 * 페이지(mcp-catalog-page.tsx)에서 분리해 tests/web/mcp-catalog-args.test.ts 가 직접 검증한다.
 */

import type { InstallTarget } from "@/lib/install-plan";
import { parseTransportNotice, type TransportNoticeView } from "../transport-notice";
import { parseDeclaredExtensions, type DeclaredExtensionView } from "../declared-extensions";

export type CatalogKind = "server" | "skill";

/** 서버 실행 인자(args_schema) 입력 칸. 접속 값(env)은 설치 확인 화면이 묻는다. */
export interface InstallField {
  key: string;
  title: string;
  description?: string;
  /** schema.required 에 있으면 true — 빈 값이면 다음으로 넘어갈 수 없다. */
  required: boolean;
}

export interface CatalogEntry {
  id: string;
  name: string;
  provider: string;
  description: string;
  toolCount: number;
  kind: CatalogKind;
  installed?: boolean;
  /** 설치 폼에 노출할 args 필드 — 서버 실행 인자(예: Filesystem 의 root_path). 필수 먼저. */
  argFields: InstallField[];
  /** 전송·엔드포인트 퇴역 안내(MCP-3) — 백엔드 플래그가 꺼져 있거나 해당 없으면 null */
  transportNotice: TransportNoticeView | null;
  /** 이 템플릿으로 설치된 서버가 선언한 MCP 확장(MCP-5, 인식만) — 없으면 빈 배열 */
  declaredExtensions: DeclaredExtensionView[];
}

/* ── 백엔드 응답 타입 (GET /api/mcp/catalog) ──────────────── */
interface ApiFieldSchema {
  required?: string[];
  properties?: Record<
    string,
    { title?: string; description?: string }
  >;
}

export interface ApiCatalogTemplate {
  id: string;
  display_name: string;
  description?: string;
  transport_type: "stdio" | "sse" | "streamable-http";
  is_enabled?: boolean;
  args_schema?: ApiFieldSchema;
  /** 전송·엔드포인트 퇴역 안내 (apps/api addons/mcp-runtime/transport-notices.ts) */
  transportNotice?: unknown;
  /** 선언 확장 (apps/api addons/mcp-runtime/extension-awareness.ts) */
  declaredExtensions?: unknown;
}

// 모든 속성을 폼에 노출한다 — required 는 필수 입력이고 앞, 나머지는 선택
function toFields(schema: ApiFieldSchema | undefined): InstallField[] {
  const props = schema?.properties ?? {};
  const required = schema?.required ?? [];
  const toField = (key: string, isRequired: boolean): InstallField => ({
    key,
    title: props[key]?.title || key,
    description: props[key]?.description,
    required: isRequired,
  });
  return [
    ...required.map((key) => toField(key, true)),
    ...Object.keys(props).filter((key) => !required.includes(key)).map((key) => toField(key, false)),
  ];
}

export function mapTemplate(t: ApiCatalogTemplate): CatalogEntry {
  return {
    id: t.id,
    name: t.display_name,
    // 카탈로그 템플릿은 provider/도구수/skill 구분 필드를 제공하지 않음.
    // provider 는 transport_type, 종류는 항상 server 로 표기.
    provider: t.transport_type,
    description: t.description || "",
    toolCount: 0,
    kind: "server",
    argFields: toFields(t.args_schema),
    transportNotice: parseTransportNotice(t.transportNotice),
    declaredExtensions: parseDeclaredExtensions(t.declaredExtensions),
  };
}

/** 필수 필드 중 비어 있는 것이 있으면 true — 설치 버튼 잠금 조건. */
export function hasMissingRequired(fields: InstallField[], draft: Record<string, string>): boolean {
  return fields.some((f) => f.required && !draft[f.key]?.trim());
}

/** 설치할 것 — 빈 칸은 보내지 않는다(선택 항목을 비워 두면 서버 기본값). 필수 누락은 서버가 최종으로 본다. */
export function installTarget(e: CatalogEntry, args: Record<string, string>, name: string): InstallTarget {
  const filled = e.argFields.map((f) => [f.key, args[f.key] ?? ""] as const).filter(([, v]) => v.trim().length > 0);
  return { template: { id: e.id, name, ...(filled.length > 0 ? { args: Object.fromEntries(filled) } : {}) } };
}
