/**
 * 계획 생성기들이 함께 쓰는 것 — 문맥·기본 선택 규칙·원본 읽기.
 *
 * @module install/plan-context
 */
import { parallelBatch } from '../workflow/graph-engine';
import { EXTENSION_INGEST } from '../config/constants';
import { INSTALL_PLAN } from '../config/install';
import { InstallError } from '../errors/install.error';
import type { InstalledMcpServerRow, InstalledSkillRow } from '../runtime-ports/component-stores';
import type { PermissionEvaluation } from '../services/extensions/permission-state';
import type { PackageLookup } from './package-registry';
import type { InstallSource } from './source';
import type { InstallNotice } from './types';

export interface InstalledAgentRow {
    id: string;
    name: string;
    description: string;
    systemPrompt: string;
    active: boolean;
    /** 설치한 내용의 지문(install-record) */
    installedHash: string | null;
    /** 설치한 뒤 사용자가 고쳤다 */
    edited: boolean;
}

/** 바꿀 기존 설치의 구성요소 */
export interface PreviousInstall {
    /** 지난번에 일부러 고르지 않은 구성요소 id */
    deselected: ReadonlySet<string>;
    /** 지난번 설치가 만든 행(구성요소 id → 행 id) — 행이 없어졌으면 사용자가 지운 것이다 */
    installed: ReadonlyMap<string, string>;
    skills: InstalledSkillRow[];
    agents: InstalledAgentRow[];
    mcpServers: InstalledMcpServerRow[];
}

export interface PlanContext {
    source: InstallSource;
    userId: string;
    /** 저장할 확장 이름 */
    extensionName: string;
    permission: PermissionEvaluation;
    previous: PreviousInstall | null;
    /** 실행할 패키지의 버전 확인 */
    packages: PackageLookup;
    /** ISO 시각 — 계획 한 건의 기록 시각 */
    now: string;
    /** `CODE: 메시지` */
    warnings: string[];
    /** 업데이트 확인으로 만들어 보는 계획 — 동봉 파일은 목록으로만 판정하고(내용을 받지 않는다) 저장소·감사에 아무것도 남기지 않는다 */
    probe?: boolean;
}

/**
 * 기본 선택.
 *   새 설치   — 원본이 선언한 것
 *   업데이트 — 쓰고 있던 것은 그대로, 사용자가 지우거나 고르지 않은 것은 그대로 빼고, 새로 생긴 것은 새 설치와 같다
 */
export function defaultSelected(
    ctx: Pick<PlanContext, 'previous'>,
    id: string,
    state: { declared: boolean; blocked: boolean; row: { archived: boolean } | null },
): boolean {
    if (state.blocked) return false;
    const prev = ctx.previous;
    if (!prev) return state.declared;
    if (state.row) return !state.row.archived;
    if (prev.deselected.has(id) || prev.installed.has(id)) return false;
    return state.declared;
}

/** 새 판은 설치할 수 없어 지금 설치된 것을 그대로 둔다는 안내 */
export function keptNotes(state: { blocked: boolean; row: { archived: boolean } | null }): InstallNotice[] {
    return state.blocked && state.row && !state.row.archived
        ? [{ code: 'INSTALLED_ONE_KEPT', message: '새 판은 설치할 수 없어 지금 설치된 것을 그대로 둡니다' }] : [];
}

/** 목록 상한 — 이미 설치된 것은 자르지 않는다(목록에서 빠지면 새 판에서 사라진 것이 된다) */
export function capListed<T>(ctx: Pick<PlanContext, 'previous'>, items: readonly T[], max: number, idOf: (item: T) => string): T[] {
    const installed = (item: T): boolean => ctx.previous?.installed.has(idOf(item)) ?? false;
    let room = max - items.filter(installed).length;
    return items.filter((item) => installed(item) || room-- > 0);
}

/** 조직용 확장을 설치하면 어떻게 되는지 — 적용하면 결과로 바뀐다 */
export const ORG_SCOPE_PREVIEW = { PUBLISH: 'ORG_SCOPE_WILL_PUBLISH', PRIVATE: 'ORG_SCOPE_WILL_STAY_PRIVATE' } as const;

const CODED_RE = /^([A-Z][A-Z0-9_]{2,}):\s*([\s\S]+)$/;
/** 서버마다 `이름: 사유` 를 `; ` 로 이어 적는 알림 */
const PER_SERVER_CODES: ReadonlySet<string> = new Set(['MCP_ENTRIES_SKIPPED', 'MCP_FIELDS_IGNORED']);
const SERVER_NAME_RE = /(?:^|; )([\w@./:-]+): /g;
/** 스킬이 부르는 MCP 서버 안내(mcp-dependency-hint) — 첫 `'이름'` 이 그 서버다 */
const QUOTED_SERVER_CODES: ReadonlySet<string> = new Set(['MCP_SERVER_MISSING', 'MCP_SERVER_IN_PLUGIN_BLOCKED', 'MCP_SERVER_IN_PLUGIN_UNSELECTED']);
const QUOTED_NAME_RE = /'([^']+)'/;

/** `CODE: 메시지` → 알림. 코드가 없으면 NOTICE. 어느 서버의 일인지는 화면 언어와 상관없이 보이게 이름을 따로 싣는다 */
export function toNotice(text: string): InstallNotice {
    const m = CODED_RE.exec(text);
    if (!m) return { code: 'NOTICE', message: text };
    const [code, message] = [m[1], m[2].trim()];
    const quoted = QUOTED_SERVER_CODES.has(code) ? QUOTED_NAME_RE.exec(message)?.[1] : undefined;
    const names = PER_SERVER_CODES.has(code) ? [...new Set([...message.matchAll(SERVER_NAME_RE)].map((n) => n[1]))] : quoted ? [quoted] : [];
    return { code, message, ...(names.length > 0 ? { detail: names.join(', ') } : {}) };
}

/** 원본을 읽지 못한 오류 — 구성요소 하나의 문제가 아니라 계획 전체가 실패해야 한다(일부만 보고 설치하게 두지 않는다) */
const TRANSIENT_CODES: ReadonlySet<string> = new Set(['GITHUB_RATE_LIMITED', 'UPSTREAM_FETCH_FAIL', 'ARCHIVE_FETCH_FAIL', 'OCI_FETCH_FAIL']);

/** 구성요소 하나의 문제면 알림, 원본 전체의 문제면 그대로 던진다 */
export function componentProblem(e: unknown): InstallNotice {
    if (e instanceof InstallError && TRANSIENT_CODES.has(e.installCode)) throw e;
    const message = e instanceof Error ? e.message : String(e);
    const bare = /^[A-Z][A-Z0-9_]{2,}$/.test(message) ? message : null;
    const notice = bare ? { code: bare, message: bare } : toNotice(message);
    if (TRANSIENT_CODES.has(notice.code)) throw e;
    return notice.code === 'NOTICE' ? { code: 'COMPONENT_INVALID', message: notice.message } : notice;
}

/** 구성요소 본문 — 글이 아니면 그 구성요소만 막는다(NUL 은 DB 에 담기지 않는다) */
export async function readBody(ctx: Pick<PlanContext, 'source'>, path: string): Promise<string> {
    const text = await ctx.source.files.read(path, EXTENSION_INGEST.markdownMaxBytes);
    if (text.includes('\0')) throw new Error('COMPONENT_INVALID: 텍스트 파일이 아닙니다');
    return text;
}

/** 동시에 읽되 하나라도 던지면 그 오류를 그대로 던진다(parallelBatch 는 실패를 null 로 바꾼다) */
export async function mapConcurrent<T, R>(items: readonly T[], fn: (item: T) => Promise<R>): Promise<R[]> {
    const settled = await parallelBatch([...items], async (item): Promise<{ ok: true; value: R } | { ok: false; error: unknown }> => {
        try { return { ok: true, value: await fn(item) }; } catch (error) { return { ok: false, error }; }
    }, { concurrency: INSTALL_PLAN.FETCH_CONCURRENCY });
    return settled.map((r) => {
        if (!r) throw new Error('UPSTREAM_FETCH_FAIL: 원본을 읽지 못했습니다');
        if (!r.ok) throw r.error;
        return r.value;
    });
}
