/**
 * 설치 계획 — 서버(`/api/install`)가 돌려주는 모양과 화면 판정(선택·입력·문구·링크).
 * 요청은 lib/install-api.ts, 화면은 components/install/. 여기는 순수 함수만 둔다(단위 테스트가 직접 읽는다).
 */

export type InstallComponentKind = "skill" | "agent" | "mcp";
export type InstallChange = "new" | "changed" | "same";
export type InstallMode = "install" | "update" | "current";

export interface InstallNotice {
  code: string;
  message: string;
  /** 언어와 상관없이 덧붙일 값(도구 이름·날짜·주소 등) */
  detail?: string;
}

interface ComponentBase {
  id: string;
  name: string;
  description: string;
  selected: boolean;
  change: InstallChange;
  notes: InstallNotice[];
  /** 있으면 고를 수 없다 */
  blocked?: InstallNotice;
}

export interface InstallSkill extends ComponentBase {
  kind: "skill";
  path: string;
  fromCommand: boolean;
  bytes: number;
  assets: string[];
}

export interface InstallAgent extends ComponentBase {
  kind: "agent";
  path: string;
  storedName: string;
  bytes: number;
}

export interface InstallInput {
  key: string;
  title?: string;
  description?: string;
  sensitive: boolean;
  required: boolean;
  /** 이미 값이 있다 — 비워 두어도 된다 */
  satisfied: boolean;
  /** 비워 두면 쓰는 값 */
  defaultValue?: string;
}

export interface InstallMcpServer extends ComponentBase {
  kind: "mcp";
  transport: "stdio" | "streamable-http";
  command: string | null;
  args: string[];
  url: string | null;
  sandboxNetwork: "full" | "none";
  inputs: InstallInput[];
}

export type InstallComponent = InstallSkill | InstallAgent | InstallMcpServer;

export interface ReadyPlan {
  id: string;
  status: "ready";
  expiresAt: string;
  mode: InstallMode;
  source: { kind: string; address: string; url: string; commit: string; path: string };
  extension: { name: string; version: string; description: string };
  existing: { extensionId: string; version: string; commit: string } | null;
  permissions: { requested: string[] | null; blocked: string[]; state: string };
  components: InstallComponent[];
  maxSelected: Record<InstallComponentKind, number>;
  notices: InstallNotice[];
}

export type ConnectionState = "connected" | "connecting" | "failed" | "needs_sign_in" | "off" | "disabled";

export interface InstallConnection {
  id: string;
  name: string;
  state: ConnectionState;
  toolCount?: number;
  /** failed — 사유 코드(`install.connection.reason.*`)와 서버가 남긴 원문 */
  errorCode?: string;
  error?: string;
  /** needs_sign_in — 여기에 POST 하면 로그인 주소를 돌려준다 */
  signInPath?: string;
  /** disabled — 켤 수 있는 화면 */
  managePath?: string;
}

export interface InstalledItem {
  id: string;
  name: string;
  change: InstallChange;
}

export interface AppliedPlan {
  id: string;
  status: "applied";
  address: string;
  appliedAt: string | null;
  result: {
    extensionId: string;
    name: string;
    version: string;
    mode: InstallMode;
    skills: InstalledItem[];
    agents: InstalledItem[];
    mcpServers: InstalledItem[];
    removed: { kind: InstallComponentKind; name: string }[];
    notices: InstallNotice[];
  };
  connections: InstallConnection[];
}

export type InstallPlanView = ReadyPlan | AppliedPlan;

export interface InstallChoice {
  name: string;
  description?: string;
  /** 있으면 이름 대신 이 경로로 다시 부른다(매니페스트가 여럿인 저장소) */
  path?: string;
}

export interface InstallChoices {
  name: string;
  choices: InstallChoice[];
}

export type CreatedPlan = { plan: ReadyPlan } | { choices: InstallChoices };

export interface ComponentContent {
  id: string;
  kind: InstallComponentKind;
  name: string;
  content: string;
  assets: { relPath: string; content: string }[];
}

/** 설치할 것 — 무엇으로 계획을 만들지 */
export type InstallTarget =
  | { address: string }
  | { catalogId: string; plugin?: string }
  | { extensionId: string }
  /** 관리자가 등록한 카탈로그 항목 — 이름은 도구 이름 앞에 붙는다 */
  | { template: { id: string; name: string; args?: Record<string, string> } }
  /** 올린 스킬 파일 */
  | { file: { name: string; content: string } }
  /** 같은 응답을 주는 다른 계획 API — 그 기능을 가진 화면이 경로를 준다 */
  | { endpoint: string };

/** 구성요소 id → { 키: 값 } */
export type InstallValues = Record<string, Record<string, string>>;

/* ── 링크 ───────────────────────────────────────────────── */

export const INSTALL_PATH = "/install";
const PLAN_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isInstallPlanId(value: string): boolean {
  return PLAN_ID_RE.test(value);
}

export function installPlanPath(planId: string): string {
  return `${INSTALL_PATH}/${planId}`;
}

/** 주소를 칸에 채워 여는 설치 화면 */
export function installAddressPath(address?: string): string {
  return address ? `${INSTALL_PATH}?address=${encodeURIComponent(address)}` : INSTALL_PATH;
}

/**
 * `/install/<계획 id>` 링크면 그 id. 절대 주소는 이 화면과 같은 출처일 때만 — 다른 사이트의 같은 모양 주소는 링크로 남긴다.
 */
export function installPlanIdFromHref(href: string | undefined, origin: string | undefined): string | null {
  if (!href) return null;
  let path = href;
  if (!href.startsWith("/")) {
    if (!origin || !href.startsWith(`${origin}/`)) return null;
    path = href.slice(origin.length);
  }
  const m = /^\/install\/([^/?#]+)\/?(?:[?#].*)?$/.exec(path);
  return m && isInstallPlanId(m[1]) ? m[1].toLowerCase() : null;
}

/* ── 선택 ───────────────────────────────────────────────── */

export const COMPONENT_KINDS: readonly InstallComponentKind[] = ["skill", "agent", "mcp"];

export function componentsOf<K extends InstallComponentKind>(
  plan: Pick<ReadyPlan, "components">,
  kind: K,
): Extract<InstallComponent, { kind: K }>[] {
  return plan.components.filter((c): c is Extract<InstallComponent, { kind: K }> => c.kind === kind);
}

export function defaultSelection(plan: Pick<ReadyPlan, "components">): Set<string> {
  return new Set(plan.components.filter((c) => c.selected && !c.blocked).map((c) => c.id));
}

export interface SelectionCount {
  kind: InstallComponentKind;
  total: number;
  selected: number;
  max: number;
}

export function selectionCounts(plan: Pick<ReadyPlan, "components" | "maxSelected">, selected: ReadonlySet<string>): SelectionCount[] {
  return COMPONENT_KINDS.map((kind) => {
    const all = componentsOf(plan, kind) as InstallComponent[];
    return { kind, total: all.length, selected: all.filter((c) => selected.has(c.id)).length, max: plan.maxSelected[kind] };
  }).filter((c) => c.total > 0);
}

/** 종류별로 한 번에 고를 수 있는 수를 넘은 것 */
export function overLimit(counts: readonly SelectionCount[]): SelectionCount[] {
  return counts.filter((c) => c.selected > c.max);
}

/** 업데이트에서 선택을 풀면 지워지는 것(이미 설치된 구성요소) */
export function willBeRemoved(plan: Pick<ReadyPlan, "components" | "mode">, selected: ReadonlySet<string>): InstallComponent[] {
  if (plan.mode === "install") return [];
  return plan.components.filter((c) => c.change !== "new" && c.selected && !selected.has(c.id));
}

/** `differs` — 원본은 같은 판인데 설치된 내용이 다르다(설치한 뒤 고쳤거나 예전 설치기가 쓴 내용) */
export type PlanState = InstallMode | "differs";

/** 계획이 지금 무엇을 하는가 — 화면의 이름표와 버튼이 쓴다 */
export function planState({ mode, components }: Pick<ReadyPlan, "mode" | "components">): PlanState {
  return mode === "current" && components.some((c) => c.selected && c.change === "changed") ? "differs" : mode;
}

/* ── 입력 ───────────────────────────────────────────────── */

export interface MissingInput {
  componentId: string;
  key: string;
}

/** 고른 MCP 서버의 빈 필수 칸 */
export function missingInputs(plan: Pick<ReadyPlan, "components">, selected: ReadonlySet<string>, values: InstallValues): MissingInput[] {
  return componentsOf(plan, "mcp")
    .filter((c) => selected.has(c.id))
    .flatMap((c) =>
      c.inputs
        .filter((i) => i.required && !i.satisfied && (values[c.id]?.[i.key] ?? "").trim() === "")
        .map((i) => ({ componentId: c.id, key: i.key })),
    );
}

export interface ApplyBody {
  select: string[];
  env: InstallValues;
}

/** 적용 요청 — 고른 것과, 고른 서버의 채운 칸만 보낸다 */
export function applyBody(plan: Pick<ReadyPlan, "components">, selected: ReadonlySet<string>, values: InstallValues): ApplyBody {
  const env: InstallValues = {};
  for (const c of componentsOf(plan, "mcp")) {
    if (!selected.has(c.id)) continue;
    const filled = c.inputs
      .map((i): [string, string] => [i.key, (values[c.id]?.[i.key] ?? "").trim()])
      .filter(([, v]) => v !== "");
    if (filled.length > 0) env[c.id] = Object.fromEntries(filled);
  }
  return { select: plan.components.filter((c) => selected.has(c.id)).map((c) => c.id), env };
}

/** 저장할 수 있는 상태인가 — 하나 이상 고르고, 상한 안이고, 필수 칸이 찼다 */
export function canApply(plan: ReadyPlan, selected: ReadonlySet<string>, values: InstallValues): boolean {
  return (
    selected.size > 0 &&
    overLimit(selectionCounts(plan, selected)).length === 0 &&
    missingInputs(plan, selected, values).length === 0
  );
}

/* ── 한꺼번에 업데이트 ──────────────────────────────────── */

/**
 * 한꺼번에 업데이트하지 않고 업데이트 화면에서 사람이 보게 남기는 사유.
 * - permissions: 전에 승인한 것보다 넓은 권한을 요청한다
 * - removals: 새 판에 없어 지워지는 구성요소가 있다
 * - servers: 새로 실행되거나 실행 방법이 바뀐 MCP 서버가 있다
 * - inputs: 채워야 하는 값이 비어 있다
 * - selection: 고를 것이 없거나 한 번에 고를 수 있는 수를 넘는다
 */
export type BulkReviewReason = "permissions" | "removals" | "servers" | "inputs" | "selection";

/** 계획을 기본 선택 그대로 적용해도 되는가 — 아니면 사람이 볼 사유. 버튼 하나로 승인하는 것은 바뀐 스킬·에이전트 내용까지다 */
export function bulkUpdateReview(plan: ReadyPlan): BulkReviewReason | null {
  const selected = defaultSelection(plan);
  if (plan.permissions.blocked.length > 0) return "permissions";
  if (plan.notices.some((n) => n.code === "COMPONENTS_WILL_BE_REMOVED") || willBeRemoved(plan, selected).length > 0) return "removals";
  if (componentsOf(plan, "mcp").some((c) => selected.has(c.id) && c.change !== "same")) return "servers";
  if (missingInputs(plan, selected, {}).length > 0) return "inputs";
  if (selected.size === 0 || overLimit(selectionCounts(plan, selected)).length > 0) return "selection";
  return null;
}

/* ── 다시 만들기 ────────────────────────────────────────── */

/** 주소로 적을 수 없는 원본 — 붙여 넣은 설정, 카탈로그에서 고른 값, 올린 파일 */
const ADDRESSLESS_KINDS: ReadonlySet<string> = new Set(["config", "template", "upload"]);

/** 서버가 원본을 다시 읽을 수 있는가 — 올린 파일은 저장하지 않는다 */
export function canRefetch(sourceKind: string | undefined): boolean {
  return sourceKind !== "upload";
}

/**
 * 같은 원본으로 계획을 다시 만드는 대상. 주소만으로 되찾을 수 없는 원본은 다시 만들 수 없다(null — 처음부터 다시).
 */
export function replanTarget(plan: ReadyPlan): InstallTarget | null {
  if (!canRefetch(plan.source.kind)) return null;
  if (plan.mode !== "install" && plan.existing) return { extensionId: plan.existing.extensionId };
  return ADDRESSLESS_KINDS.has(plan.source.kind) ? null : { address: plan.source.address };
}

/** 이 코드면 계획을 다시 만들어야 한다 */
const REPLAN_CODES: ReadonlySet<string> = new Set(["INSTALL_PLAN_STALE", "INSTALL_PLAN_EXPIRED", "INSTALL_PLAN_NOT_FOUND"]);

export function needsReplan(code: string | null): boolean {
  return code !== null && REPLAN_CODES.has(code);
}

/* ── 오류·알림 문구 ─────────────────────────────────────── */

export interface InstallFailure {
  code: string | null;
  message: string;
  missing: MissingInput[];
}

interface ErrorBody {
  /** `{ code, message }` — 코드만 문자열로 싣고 문구를 바깥에 두는 응답도 있다 */
  error?: { code?: unknown; message?: unknown; details?: { missing?: unknown } } | string | null;
  message?: unknown;
}

function missingOf(details: unknown): MissingInput[] {
  const list = (details as { missing?: unknown } | undefined)?.missing;
  if (!Array.isArray(list)) return [];
  return list.filter(
    (m): m is MissingInput =>
      typeof (m as MissingInput | null)?.componentId === "string" && typeof (m as MissingInput | null)?.key === "string",
  );
}

const stringOrNull = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** 요청 실패 → 코드·문구. 서버의 답이 아니면(네트워크·앞단 프록시의 오류 화면) code 는 null, 문구는 비어 있다 */
export function installFailure(e: unknown): InstallFailure {
  const body = (e as { body?: unknown } | null)?.body as ErrorBody | null | undefined;
  const error = typeof body?.error === "object" ? body.error : null;
  return {
    code: stringOrNull(error?.code) ?? stringOrNull(body?.error),
    message: stringOrNull(error?.message) ?? stringOrNull(body?.message) ?? "",
    missing: missingOf(error?.details),
  };
}

/** 서버 문구의 언어 — 이 언어에서는 서버 문장이 더 자세하므로 그대로 쓴다 */
const SERVER_MESSAGE_LOCALE = "ko";
const SERVER_TEXT_RE = /[가-힣]/;
/** 실패 사유로 보일 만한 서버 문장 — 원본 조회 오류에는 문장이 아닌 조각(`500 /repos/…`·`토큰 교환 403`)도 온다 */
const SERVER_SENTENCE_RE = /[가-힣](?:니다|세요)/;
/** 서버 문구 앞에 붙은 코드(`EXTENSION_SOURCE_BLOCKED: …`) */
const CODE_PREFIX_RE = /^[A-Z][A-Z0-9_]+:\s*/;

/** 문구에 끼울 값 — 상세가 실리지 않은 알림도 같은 문구를 쓴다 */
export function codeValues(detail = ""): { detail: string; has: "detail" | "none" } {
  return { detail, has: detail ? "detail" : "none" };
}

export interface CodeTranslator {
  (key: string, values: ReturnType<typeof codeValues>): string;
  has(key: string): boolean;
}

/** 서버 문구 — 실패 사유는 코드가 없을 수 있다 */
export type CodedMessage = Omit<InstallNotice, "code"> & { code: string | null };

function serverOrTranslated(t: CodeTranslator, locale: string, { code, message, detail }: CodedMessage, usable: RegExp): string {
  const known = code !== null && /^[A-Z][A-Z0-9_]*$/.test(code) && t.has(code);
  if (known && !(locale === SERVER_MESSAGE_LOCALE && usable.test(message))) return t(code, codeValues(detail));
  return message.trim() || code || "";
}

/** 코드가 붙은 문구 — 아는 코드는 번역하고, 모르면 서버 문구. `t` 는 `install.codes` 네임스페이스 */
export function codedText(t: CodeTranslator, locale: string, item: CodedMessage): string {
  return serverOrTranslated(t, locale, item, SERVER_TEXT_RE);
}

/** 요청 실패의 문구 — 서버 문구는 문장일 때만 쓴다 */
export function failureText(t: CodeTranslator, locale: string, failure: InstallFailure): string {
  return serverOrTranslated(t, locale, { code: failure.code, message: failure.message.replace(CODE_PREFIX_RE, "") }, SERVER_SENTENCE_RE);
}

export interface NoticeGroup {
  code: string;
  items: InstallNotice[];
}

/**
 * 같은 안내는 한 줄로 — 딸린 파일이 많은 원본은 같은 안내가 수십 개 온다.
 * 모르는 코드는 문구가 제각각일 수 있어 묶지 않는다.
 */
export function groupNotices(notices: readonly InstallNotice[], isKnown: (code: string) => boolean): NoticeGroup[] {
  const groups: NoticeGroup[] = [];
  const byCode = new Map<string, NoticeGroup>();
  for (const n of notices) {
    const same = isKnown(n.code) ? byCode.get(n.code) : undefined;
    if (same) {
      same.items.push(n);
      continue;
    }
    const group = { code: n.code, items: [n] };
    groups.push(group);
    byCode.set(n.code, group);
  }
  return groups;
}

/** 설치 기록에 글로 남은 안내(`CODE: 문구`) */
export function parseNotice(text: string): InstallNotice {
  const m = /^([A-Z][A-Z0-9_]+): ([\s\S]+)$/.exec(text);
  return m ? { code: m[1], message: m[2] } : { code: "NOTICE", message: text };
}

/* ── 연결 ───────────────────────────────────────────────── */

export function anyConnecting(connections: readonly InstallConnection[]): boolean {
  return connections.some((c) => c.state === "connecting");
}

/** 다시 연결해 볼 만한 것이 있는가 — 꺼 둔 것은 켜야 붙는다 */
export function canReconnect(connections: readonly InstallConnection[]): boolean {
  return connections.some((c) => c.state === "failed" || c.state === "off");
}

/* ── 표시 ───────────────────────────────────────────────── */

/** 사람이 열어 볼 수 있는 주소만 링크로 만든다 */
export function sourceHref(address: string): string | null {
  return /^https:\/\/[^\s]+$/i.test(address) ? address : null;
}

const COMMIT_SHORT = 7;

/** 커밋·내용 해시는 앞 7자만, 버전 표기는 그대로 */
export function shortRevision(commit: string): string {
  return /^[0-9a-f]{12,}$/i.test(commit) ? commit.slice(0, COMMIT_SHORT) : commit;
}

/** 버전을 적지 않은 원본에 서버가 채우는 값 */
const NO_VERSION = "0.0.0";

export function versionLabel(version: string): string {
  return version === NO_VERSION ? "" : version;
}

/** 이 종류의 리비전은 내용에서 계산한 값이라 사람이 알아볼 것이 없다 */
const COMPUTED_REVISION_KINDS: ReadonlySet<string> = new Set(["remote", "config", "template", "upload"]);

/** 원본의 어느 시점인가 — 버전과 같은 값이면 되풀이하지 않는다 */
export function revisionLabel({ source, extension, existing, mode }: Pick<ReadyPlan, "source" | "extension" | "existing" | "mode">): string {
  if (!source.commit || COMPUTED_REVISION_KINDS.has(source.kind)) return "";
  const revision = shortRevision(source.commit);
  if (existing && mode === "update") return `${shortRevision(existing.commit)} → ${revision}`;
  return revision === extension.version ? "" : revision;
}

/** 설치된 확장의 버전과 리비전 — 목록 한 줄에 쓴다 */
export function installedLabels(ext: { version: string; source_ref: string; manifest?: { sourceKind?: string } }): { version: string; revision: string } {
  const revision = COMPUTED_REVISION_KINDS.has(ext.manifest?.sourceKind ?? "") ? "" : shortRevision(ext.source_ref);
  return { version: versionLabel(ext.version), revision: revision === ext.version ? "" : revision };
}

/** 남에게 공개할 수 있는 확장인가 — 올린 파일은 되찾을 수 없고, 붙여 넣은 설정과 주소의 `?…` 에는 접속 값이 있을 수 있어 서버도 거절한다 */
export function isShareable(ext: { source_url: string }): boolean {
  return !/^(config|upload):/.test(ext.source_url) && !ext.source_url.includes("?");
}

/** MCP 서버가 실제로 하는 일 한 줄 */
export function launchLine(server: Pick<InstallMcpServer, "transport" | "command" | "args" | "url">): string {
  return server.transport === "stdio" ? [server.command ?? "", ...server.args].join(" ").trim() : server.url ?? "";
}

const KB = 1024;

export function formatSize(bytes: number): string {
  if (bytes < KB) return `${bytes} B`;
  const kb = bytes / KB;
  return kb < KB ? `${kb.toFixed(kb < 10 ? 1 : 0)} KB` : `${(kb / KB).toFixed(1)} MB`;
}
