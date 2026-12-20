/**
 * 설치 계획 만들기 — 원본을 읽어 무엇이 어떻게 설치되는지 전부 정한다. DB 는 읽기만 한다 — 동봉 파일 내용(내용 해시 저장소)만 넣는다.
 *
 * @module install/plan
 */
import type { Pool } from 'pg';
import { detectUnsupportedComponents } from '../agents/git-ingest/repo-scanner';
import { buildMcpDependencyHints } from '../agents/git-ingest/mcp-dependency-hint';
import { getComponentStore } from '../addon-host/addon-data';
import { EXTENSION_INGEST } from '../config/constants';
import { INSTALL_PLAN } from '../config/install';
import { UserExtensionRepository, type UserExtensionRow } from '../data/repositories/user-extension-repository';
import { InstallError } from '../errors/install.error';
import { parseGitUrl } from '../schemas/git-ingest.schema';
import { evaluatePermissionState } from '../services/extensions/permission-state';
import { activeOrgFor } from '../services/org/membership-cache';
import { createLogger } from '../utils/logger';
import { InstallBlobRepository } from './blob-repository';
import { agentHash, readInstallRecord } from './install-record';
import { planAgents } from './plan-agents';
import { bundleBlobs } from './plan-bundle';
import type { PackageLookup } from './package-registry';
import { ORG_SCOPE_PREVIEW, toNotice, type InstalledAgentRow, type PlanContext, type PreviousInstall } from './plan-context';
import { planMcpServers } from './plan-mcp';
import { planSkills } from './plan-skills';
import { hasDerivedName, isShareableSource, type InstallSource } from './source';
import { adaptSuperpowersSessionStart } from './superpowers-session-start';
import type { InstallNotice, InstallPlan, PlanComponent } from './types';

const logger = createLogger('InstallPlan');

const EXTENSION_NAME_MAX = 80;
/** 이름이 겹칠 때 붙이는 번호의 상한 */
const NAME_SUFFIX_MAX = 50;

/** 같은 원본인가 — 저장소는 owner/repo, 그 밖은 주소 */
function sameSource(row: UserExtensionRow, source: InstallSource): boolean {
    // 같은 템플릿을 이름을 달리해 여러 번 설치한다
    if (source.kind === 'template') return row.source_url === source.url && readInstallRecord(row.manifest).request?.choice === source.request.choice;
    if (source.kind !== 'git') return row.source_url === source.url;
    const parsed = parseGitUrl(row.source_url);
    return !!parsed && parsed.owner.toLowerCase() === source.owner.toLowerCase() && parsed.repo.toLowerCase() === source.repo.toLowerCase();
}

/**
 * 같은 원본·같은 이름의 설치. 이 앱이 이름을 짓는 원본(원격 주소·패키지·레지스트리)은 이름 짓는 규칙이나 서버가 밝히는 이름이
 * 바뀌면 이름이 달라진다 — 그때는 같은 원본(고른 항목까지 같은)의 설치가 하나뿐일 때 그것을 쓴다. 새 행을 만들지 않는다.
 */
function findExisting(rows: readonly UserExtensionRow[], source: InstallSource): UserExtensionRow | null {
    const same = rows.filter((r) => sameSource(r, source));
    const byName = same.find((r) => (readInstallRecord(r.manifest).declaredName ?? r.name) === source.manifest.name);
    if (byName || !hasDerivedName(source.kind)) return byName ?? null;
    const sameChoice = same.filter((r) => (readInstallRecord(r.manifest).request?.choice ?? null) === (source.request.choice ?? null));
    return sameChoice.length === 1 ? sameChoice[0] : null;
}

/** 이 계획으로 새로 들어오는 구성요소 */
const isAddition = (c: PlanComponent): boolean => c.change === 'new' && c.selected && !c.blocked;

/**
 * 이미 이 판인가 — 붙여 넣은 설정은 판이 없어 내용으로 본다. 같은 커밋이어도 전에 들일 수 없던 구성요소(지금은 지원하는 MCP 서버 등)가
 * 새로 골라져 있으면 업데이트다 — 그래야 다시 설치·업데이트에서 그것이 추가된다.
 */
function isCurrent(row: UserExtensionRow, source: InstallSource, components: readonly PlanComponent[]): boolean {
    if (source.kind === 'config') return components.every((c) => c.change === 'same');
    return row.source_ref === source.commit && !components.some(isAddition);
}

/** 다른 원본이 이름을 쓰고 있으면 구분을 붙인다 — 설치를 막지 않는다 */
function freeExtensionName(source: InstallSource, taken: ReadonlySet<string>): string {
    const base = source.manifest.name;
    if (!taken.has(base)) return base;
    const owner = source.owner.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
    const withOwner = owner ? `${base}-${owner}`.slice(0, EXTENSION_NAME_MAX) : base;
    if (!taken.has(withOwner)) return withOwner;
    for (let n = 2; n <= NAME_SUFFIX_MAX; n++) {
        const suffix = `-${n}`;
        const name = `${withOwner.slice(0, EXTENSION_NAME_MAX - suffix.length)}${suffix}`;
        if (!taken.has(name)) return name;
    }
    throw new InstallError('EXTENSION_NAME_TAKEN', `"${base}" 이름으로 설치할 수 없습니다 — 같은 이름의 확장이 너무 많습니다`);
}

/** 설치했던 구성요소를 모두 지웠다 — 확장 이름만 남았으므로 다시 설치하는 것은 새 설치와 같다 */
const isEmptied = (p: PreviousInstall): boolean => p.skills.length === 0 && p.mcpServers.length === 0 && p.agents.length === 0;

async function loadPrevious(pool: Pool, row: UserExtensionRow): Promise<PreviousInstall> {
    const record = readInstallRecord(row.manifest);
    const agents = await pool.query<{ id: string; name: string; description: string | null; system_prompt: string; is_active: boolean }>(
        `SELECT id, name, description, system_prompt, is_active FROM user_agents WHERE extension_id = $1`, [row.id]);
    return {
        deselected: new Set(record.deselected),
        installed: record.installed,
        skills: await getComponentStore('skills', pool).listInstalled(row.id),
        mcpServers: await getComponentStore('mcpServers', pool).listInstalled(row.id),
        agents: agents.rows.map((a): InstalledAgentRow => {
            const content = { description: a.description ?? '', systemPrompt: a.system_prompt };
            const installedHash = record.agentHashes.get(a.id) ?? null;
            return { id: a.id, name: a.name, ...content, active: a.is_active, installedHash, edited: installedHash !== null && installedHash !== agentHash(content) };
        }),
    };
}

/** 쓰고 있지만 새 판에는 없는 것 */
function removalsOf(previous: PreviousInstall | null, components: readonly PlanComponent[]): InstallPlan['removals'] {
    if (!previous) return [];
    const listed = new Set(components.map((c) => c.existingId));
    return [
        ...previous.skills.filter((r) => r.status !== 'archived').map(({ id, name }) => ({ kind: 'skill' as const, id, name })),
        ...previous.agents.filter((r) => r.active).map(({ id, name }) => ({ kind: 'agent' as const, id, name })),
        ...previous.mcpServers.filter((r) => r.status !== 'archived').map(({ id, name }) => ({ kind: 'mcp' as const, id, name })),
    ].filter((r) => !listed.has(r.id));
}

function removalNotices(removals: InstallPlan['removals']): InstallNotice[] {
    const names = removals.map((r) => r.name).join(', ');
    return names ? [{ code: 'COMPONENTS_WILL_BE_REMOVED', message: `새 판에 없어 적용하면 지워집니다: ${names}`, detail: names }] : [];
}

/** DB(jsonb)가 받지 않는 글자를 뺀다 — NUL, 긴 글을 자르다 반쪽만 남은 이모지 */
const storable = (_key: string, value: unknown): unknown => (typeof value === 'string' ? value.replace(/[\0\p{Surrogate}]/gu, '') : value);

export interface PlanRequest {
    userId: string;
    /** 이 설치를 바꾸는 계획(업데이트) — 없으면 같은 원본·같은 이름의 설치를 찾는다 */
    extensionId?: string;
    packages: PackageLookup;
}

/** 조직용 확장의 새 설치 — 공개할 조직과, 설치 전에 알릴 것 */
async function organizationOf(source: InstallSource, userId: string): Promise<{ publishOrgId: string | null; warning: string }> {
    if (!isShareableSource(source.url, source.request.url, source.address)) {
        return { publishOrgId: null, warning: 'ORG_SCOPE_NOT_SHAREABLE: 조직용 확장이지만 주소에 값(`?…`)이 들어 있어 조직에 공개하지 않습니다' };
    }
    const publishOrgId = (await activeOrgFor(userId))?.orgId ?? null;
    return {
        publishOrgId,
        warning: publishOrgId
            ? `${ORG_SCOPE_PREVIEW.PUBLISH}: 조직용 확장입니다 — 설치하면 활성 조직의 확장 갤러리에 공개됩니다`
            : `${ORG_SCOPE_PREVIEW.PRIVATE}: 조직용 확장이지만 활성 조직이 없습니다 — 나만 쓰는 확장으로 설치됩니다`,
    };
}

export async function buildInstallPlan(pool: Pool, source: InstallSource, req: PlanRequest): Promise<InstallPlan> {
    const { plan, ctx } = await assemblePlan(pool, source, req, false);
    const json = JSON.stringify(plan, storable);
    if (Buffer.byteLength(json) > INSTALL_PLAN.MAX_BYTES) {
        throw new InstallError('INSTALL_PLAN_TOO_LARGE', '원본이 너무 커서 한 번에 설치할 수 없습니다 — 저장소의 하위 폴더 주소로 나눠 설치하세요');
    }
    // 동봉 파일 내용은 계획 본문이 아니라 내용 해시 저장소에 — 적용이 원본을 다시 읽지 않고 이것을 쓴다
    await new InstallBlobRepository(pool).put(await bundleBlobs(ctx));
    return JSON.parse(json) as InstallPlan;
}

/**
 * 업데이트 확인 — 설치된 확장을 이 원본(같은 판)으로 다시 설치하면 새로 들어오는 구성요소 수. 전에 들일 수 없던 것(지금은
 * 지원하는 MCP 서버 등)이 여기 잡힌다. 계획을 만들어 보기만 한다: 동봉 파일은 목록으로만 판정하고 아무것도 저장하지 않는다.
 */
export async function countAddedComponents(pool: Pool, source: InstallSource, req: PlanRequest & { extensionId: string }): Promise<number> {
    const { plan } = await assemblePlan(pool, source, req, true);
    return plan.mode === 'update' ? plan.components.filter(isAddition).length : 0;
}

async function assemblePlan(pool: Pool, source: InstallSource, req: PlanRequest, probe: boolean): Promise<{ plan: InstallPlan; ctx: PlanContext }> {
    const repo = new UserExtensionRepository(pool);
    const rows = await repo.listActiveForUser(req.userId, EXTENSION_INGEST.maxPerUser * 4);
    const existing = req.extensionId ? rows.find((r) => r.id === req.extensionId) ?? null : findExisting(rows, source);
    if (req.extensionId && !existing) throw new InstallError('EXTENSION_NOT_FOUND', '설치된 확장을 찾지 못했습니다');

    const permission = evaluatePermissionState({
        state: existing ? existing.permission_state ?? 'legacy_unreviewed' : null,
        granted: existing?.permissions_granted ?? null,
        requested: source.addonPermissions ?? null,
    });
    const installed = existing ? await loadPrevious(pool, existing) : null;
    const emptied = !req.extensionId && installed !== null && isEmptied(installed);
    const ctx: PlanContext = {
        source,
        userId: req.userId,
        extensionName: existing?.name ?? freeExtensionName(source, new Set(rows.map((r) => r.name))),
        permission,
        previous: emptied ? null : installed,
        packages: req.packages,
        now: new Date().toISOString(),
        warnings: [...source.warnings],
        ...(probe ? { probe } : {}),
    };
    if (permission.blocked.length > 0) ctx.warnings.push(`PERMISSION_REVIEW_REQUIRED: ${permission.blocked.join(', ')} — 이전에 승인한 범위보다 넓어 재승인 전까지 막힙니다`);
    const organization = !existing && source.addonScope === 'organization' ? await organizationOf(source, req.userId) : null;
    if (organization) ctx.warnings.push(organization.warning);
    const skills = await planSkills(ctx);
    const coveredHooks = await adaptSuperpowersSessionStart(source, skills);
    const unsupported = detectUnsupportedComponents(source.files.entries.filter((entry) => !coveredHooks.has(entry.path)), source.files.root, source.manifest.raw);
    if (unsupported.length > 0) ctx.warnings.push(`UNSUPPORTED_COMPONENTS: ${unsupported.join(', ')} — 이 환경에 대응 개념이 없어 설치되지 않습니다`);

    const agents = await planAgents(ctx);
    const mcpServers = await planMcpServers(ctx);
    const components: PlanComponent[] = [...skills, ...agents, ...mcpServers];
    if (components.length === 0) throw new InstallError('NO_COMPONENTS', '이 원본에서 설치할 수 있는 스킬·에이전트·MCP 서버를 찾지 못했습니다');

    try {
        const names = await getComponentStore('mcpServers', pool).listActiveNamesForUser?.(req.userId) ?? [];
        ctx.warnings.push(...await buildMcpDependencyHints(source.files, {
            bodies: skills.filter((s) => s.selected).map((s) => s.content),
            serverNames: [...names, ...mcpServers.filter((m) => m.selected && !m.blocked).map((m) => m.name)],
            plugin: {
                name: source.manifest.name,
                servers: mcpServers.map((m) => ({ key: m.serverKey, selected: m.selected, ...(m.blocked ? { blocked: m.blocked } : {}) })),
            },
        }));
    } catch (e) {
        logger.warn(`MCP 의존 안내 실패(계획은 계속): ${e instanceof Error ? e.message : String(e)}`);
    }

    const removals = removalsOf(ctx.previous, components);
    const plan: InstallPlan = {
        version: 1,
        source: {
            kind: source.kind, address: source.address, url: source.url, commit: source.commit,
            path: source.path, trackingRef: source.trackingRef, request: source.request,
        },
        extension: {
            name: ctx.extensionName,
            declaredName: source.manifest.name,
            version: source.manifest.version,
            description: source.manifest.description ?? '',
        },
        components,
        removals,
        permissions: {
            requested: permission.requested, granted: permission.granted, blocked: permission.blocked,
            state: permission.next, reviewedNow: permission.reviewedNow,
        },
        existing: existing ? {
            extensionId: existing.id,
            version: existing.version,
            commit: existing.source_ref,
            updatedAt: new Date(existing.updated_at).toISOString(),
            permissionState: existing.permission_state ?? 'legacy_unreviewed',
            permissionsGranted: existing.permissions_granted ?? null,
        } : null,
        mode: !existing || emptied ? 'install' : isCurrent(existing, source, components) ? 'current' : 'update',
        publishOrgId: organization?.publishOrgId ?? null,
        manifest: source.manifest.raw,
        notices: [...removalNotices(removals), ...ctx.warnings.map(toNotice)],
    };
    return { plan, ctx };
}
