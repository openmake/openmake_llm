/**
 * 설치 적용 — 확인한 계획을 한 트랜잭션으로 저장한다. 하나라도 실패하면 아무것도 바뀌지 않는다(옛 판이 그대로 남는다).
 *
 * 원본을 다시 읽지 않는다. 계획을 만든 뒤 설치 상태가 바뀌었으면 INSTALL_PLAN_STALE 로 거절하고 계획을 다시 만들게 한다.
 *
 * @module install/apply
 */
import { createHash } from 'crypto';
import type { Pool, PoolClient } from 'pg';
import { getComponentStore } from '../addon-host/addon-data';
import { EXTENSION_INGEST } from '../config/constants';
import { INSTALL_INPUT_MAX_CHARS, INSTALL_PLAN } from '../config/install';
import { AddonStateRepository, type AddonSource } from '../data/repositories/addon-state-repository';
import { UserExtensionRepository, type UserExtensionRow } from '../data/repositories/user-extension-repository';
import { withTransaction, type TransactionClient } from '../data/retry-wrapper';
import { InstallError, InstallInputMissingError, type MissingInput } from '../errors/install.error';
import type { InstalledMcpBundle, InstalledSkillInput } from '../runtime-ports/component-stores';
import { bundleDigest, isSafeBundlePath, isSha256 } from '../runtime-ports/mcp-bundle';
import { allowsNetwork, evaluateStored } from '../services/extensions/permission-state';
import { activeOrgFor } from '../services/org/membership-cache';
import { publicSourceUrl } from '../services/extensions/source-policy';
import { isEnvPlaceholder } from '../tool-contract/env-placeholder';
import { decryptToken } from '../utils/token-crypto';
import { archiveAgents, insertAgent, lockLinkedAgents, replaceAgent } from './agent-store';
import { InstallBlobRepository } from './blob-repository';
import { buildInstallRecord } from './install-record';
import { isSameTarget } from './mcp-target';
import { ORG_SCOPE_PREVIEW } from './plan-context';
import { InstallPlanRepository, type StoredInstallPlan } from './plan-repository';
import { recheckPolicies } from './policy';
import type {
    InstallComponentKind, InstallNotice, InstallPlan, InstallResult, InstallSourceKind, PlanAgent, PlanComponent, PlanMcpServer, PlanSkill,
} from './types';

export interface ApplyRequest {
    userId: string;
    planId: string;
    /** 고른 구성요소 id — 없으면 계획의 기본 선택 */
    select?: readonly string[];
    /** 구성요소 id → { 키: 값 } */
    env?: Readonly<Record<string, Readonly<Record<string, string>>>>;
    /** false 면 저장만 하고 사용자가 승인함에서 켠다(사용자 확인 없이 들어온 설치) */
    activate?: boolean;
}

export interface AppliedInstall {
    planId: string;
    /** 설치한 원본 — 남에게 보일 수 있는 표기 */
    source: string;
    result: InstallResult;
    /** 지금 켜져 있어야 하는 MCP 서버 */
    activeServerIds: string[];
    /** 연결을 닫고 다시 띄울 서버(설정이 바뀜) */
    changedServerIds: string[];
    /** 회수한 서버 */
    removedServerIds: string[];
}

const STATE_SOURCE: Readonly<Record<InstallSourceKind, AddonSource>> = {
    git: 'git', archive: 'zip', internal: 'marketplace', local: 'local', oci: 'oci', package: 'git', remote: 'git', registry: 'git', config: 'git',
    template: 'marketplace', upload: 'zip',
};

const stale = (why: string): InstallError => new InstallError('INSTALL_PLAN_STALE', `${why} — 설치 내용을 다시 확인하세요`);

/** 계획 행 → 적용할 계획. 이미 적용했거나 시간이 지났으면 거절 */
function readyPlan(stored: StoredInstallPlan | null): InstallPlan {
    if (!stored) throw new InstallError('INSTALL_PLAN_NOT_FOUND', '설치 계획을 찾지 못했습니다');
    if (stored.status === 'applied' || !stored.plan) throw new InstallError('INSTALL_PLAN_APPLIED', '이미 적용한 설치 계획입니다');
    if (stored.expiresAt.getTime() <= Date.now()) throw new InstallError('INSTALL_PLAN_EXPIRED', '설치 계획이 만료됐습니다 — 주소를 다시 확인하세요');
    return stored.plan;
}

/** 고른 것 — 없는 것·막힌 것·상한을 넘는 것은 거절한다 */
function chooseComponents(plan: InstallPlan, select: readonly string[] | undefined): Set<string> {
    const byId = new Map(plan.components.map((c) => [c.id, c]));
    const ids = new Set(select ?? plan.components.filter((c) => c.selected).map((c) => c.id));
    const count: Record<InstallComponentKind, number> = { skill: 0, agent: 0, mcp: 0 };
    for (const id of ids) {
        const c = byId.get(id);
        if (!c) throw new InstallError('INSTALL_SELECTION_INVALID', `계획에 없는 구성요소입니다: ${id}`);
        if (c.blocked) throw new InstallError(c.blocked.code, `"${c.name}" 은(는) 설치할 수 없습니다: ${c.blocked.message}`);
        count[c.kind] += 1;
    }
    if (ids.size === 0) throw new InstallError('INSTALL_SELECTION_EMPTY', '설치할 구성요소를 하나 이상 고르세요');
    for (const [kind, n] of Object.entries(count) as Array<[InstallComponentKind, number]>) {
        const max = INSTALL_PLAN.MAX_SELECTED[kind];
        if (n > max) throw new InstallError('INSTALL_SELECTION_TOO_LARGE', `한 번에 ${max}개까지 고를 수 있습니다(${kind} ${n}개)`);
    }
    return ids;
}

interface ServerEnv {
    env: Record<string, string>;
    sensitiveKeys: string[];
    keepEnvKeys: string[];
    /** 이번에 넣은 값이 있다 */
    entered: boolean;
}

/**
 * 저장할 접속 값 — 선언 값 + 붙여 넣은 값 + 이번 입력. 저장된 값을 이어 쓸 키는 이름만 넘긴다.
 * 승인 대기로 들어가는 설치(`forApproval`)는 빈 칸을 자리표시자로 남겨 승인할 때 채우게 한다.
 */
function collectEnv(
    plan: InstallPlan, selected: ReadonlySet<string>, given: ApplyRequest['env'] = {}, forApproval = false,
): Map<string, ServerEnv> {
    const out = new Map<string, ServerEnv>();
    const missing: MissingInput[] = [];
    const servers = plan.components.filter((c): c is PlanMcpServer => c.kind === 'mcp' && selected.has(c.id));
    const known = new Map(servers.map((s) => [s.id, new Set(s.inputs.map((i) => i.key))]));
    for (const [componentId, values] of Object.entries(given)) {
        const keys = known.get(componentId);
        const bad = keys ? Object.keys(values).filter((k) => !keys.has(k)) : [];
        if (!keys && !plan.components.some((c) => c.id === componentId)) throw new InstallError('INSTALL_INPUT_INVALID', `계획에 없는 구성요소입니다: ${componentId}`);
        if (bad.length > 0) throw new InstallError('INSTALL_INPUT_INVALID', `입력 칸에 없는 값입니다: ${bad.join(', ')}`);
    }
    for (const s of servers) {
        const values = given[s.id] ?? {};
        const keep = new Set(s.keepEnvKeys);
        const env: Record<string, string> = { ...s.env, ...Object.fromEntries(Object.entries(s.sealedEnv).map(([k, v]) => [k, decryptToken(v)])) };
        const sensitiveKeys = new Set(Object.keys(s.sealedEnv));
        let entered = false;
        for (const input of s.inputs) {
            const value = (values[input.key] ?? '').trim();
            if (value.length > INSTALL_INPUT_MAX_CHARS) throw new InstallError('INSTALL_INPUT_INVALID', `${input.key} 값이 너무 깁니다`);
            if (value !== '' && !isEnvPlaceholder(value)) {
                env[input.key] = value;
                entered = true;
                keep.delete(input.key);
                if (input.sensitive) sensitiveKeys.add(input.key); else sensitiveKeys.delete(input.key);
            } else if (forApproval && input.required && !input.satisfied) {
                env[input.key] = `\${${input.key}}`;
            } else if (input.required && !input.satisfied) {
                missing.push({ componentId: s.id, key: input.key });
            } else if (input.defaultValue !== undefined && !keep.has(input.key)) {
                env[input.key] = input.defaultValue;
                if (input.sensitive) sensitiveKeys.add(input.key);
            }
        }
        out.set(s.id, { env, sensitiveKeys: [...sensitiveKeys], keepEnvKeys: [...keep], entered });
    }
    if (missing.length > 0) throw new InstallInputMissingError(missing);
    return out;
}

interface WriteContext {
    client: PoolClient;
    plan: InstallPlan;
    selected: ReadonlySet<string>;
    env: ReadonlyMap<string, ServerEnv>;
    userId: string;
    extensionId: string;
    activate: boolean;
    /** 구성요소 id → 저장한 행 id */
    rowIds: Map<string, string>;
    result: InstallResult;
    servers: Pick<AppliedInstall, 'activeServerIds' | 'changedServerIds' | 'removedServerIds'>;
}

const chosen = <K extends PlanComponent['kind']>(ctx: WriteContext, kind: K): Array<Extract<PlanComponent, { kind: K }>> =>
    ctx.plan.components.filter((c): c is Extract<PlanComponent, { kind: K }> => c.kind === kind && ctx.selected.has(c.id));

/** 새 판을 설치할 수 없는 것 — 지금 설치된 행을 그대로 두고 기록에만 남긴다 */
function keepBlocked(ctx: WriteContext, kind: InstallComponentKind, rows: ReadonlyMap<string, unknown>): string[] {
    const kept: string[] = [];
    for (const c of ctx.plan.components) {
        if (c.kind !== kind || !c.blocked || !c.existingId || !rows.has(c.existingId)) continue;
        ctx.rowIds.set(c.id, c.existingId);
        kept.push(c.existingId);
    }
    return kept;
}

/** 지울 행 — 선택을 푼 것과 새 판에서 사라진 것. 확인 화면에 나온 것만 지운다 */
function removedRows<R extends { id: string }>(ctx: WriteContext, kind: InstallComponentKind, rows: ReadonlyMap<string, R>): R[] {
    const ids = [
        ...ctx.plan.components.filter((c) => c.kind === kind && !c.blocked && !ctx.selected.has(c.id)).map((c) => c.existingId),
        ...ctx.plan.removals.filter((r) => r.kind === kind).map((r) => r.id),
    ];
    return ids.flatMap((id) => (id !== null && rows.has(id) ? [rows.get(id)!] : []));
}

async function writeSkills(ctx: WriteContext): Promise<void> {
    const store = getComponentStore('skills', ctx.client);
    const rows = new Map((await store.listInstalled(ctx.extensionId)).map((r) => [r.id, r]));
    for (const c of chosen(ctx, 'skill')) {
        const row = c.existingId ? rows.get(c.existingId) : undefined;
        if (c.existingId && !row) throw stale(`스킬 "${c.name}" 이(가) 그 사이 없어졌습니다`);
        let id: string;
        if (!row) id = (await store.insertInstalled(skillInput(ctx, c))).id;
        else {
            id = row.id;
            // 그대로인 스킬은 쓰지 않는다 — 수정 이력을 늘리지 않는다
            if (c.change !== 'same' || row.status !== 'active') await store.replaceInstalled(id, skillInput(ctx, c, row.status === 'active'), ctx.userId);
        }
        ctx.rowIds.set(c.id, id);
        ctx.result.skills.push({ id, name: c.name, change: c.change });
    }
    keepBlocked(ctx, 'skill', rows);
    const gone = removedRows(ctx, 'skill', rows).filter((r) => r.status !== 'archived');
    await store.removeByIds(gone.map((r) => r.id));
    ctx.result.removed.push(...gone.map((r) => ({ kind: 'skill' as const, name: r.name })));
}

function skillInput(ctx: WriteContext, c: PlanSkill, alreadyActive = false): InstalledSkillInput {
    return {
        extensionId: ctx.extensionId, componentId: c.id, name: c.name, description: c.description, content: c.content, category: c.category,
        createdBy: ctx.userId, status: ctx.activate ? 'active' : 'draft', manifestMeta: c.manifestMeta, manifest: c.manifest,
        ...(c.sessionStart && ctx.activate && !alreadyActive ? { assignToOwner: true as const } : {}),
        toolBindings: c.toolBindings,
        assets: c.assets.map((a) => ({ relPath: a.relPath, contentType: a.contentType, content: Buffer.from(a.content) })),
    };
}

async function writeAgents(ctx: WriteContext): Promise<void> {
    const rows = new Map((await lockLinkedAgents(ctx.client, ctx.extensionId)).map((r) => [r.id, r]));
    const input = (c: PlanAgent) => ({
        extensionId: ctx.extensionId, userId: ctx.userId, name: c.storedName, description: c.description, systemPrompt: c.systemPrompt, approved: ctx.activate,
    });
    for (const c of chosen(ctx, 'agent')) {
        const row = c.existingId ? rows.get(c.existingId) : undefined;
        if (c.existingId && !row) throw stale(`에이전트 "${c.name}" 이(가) 그 사이 없어졌습니다`);
        const saved = !row ? await insertAgent(ctx.client, input(c))
            : c.change === 'same' && row.approved ? { id: row.id, name: row.name }
                : await replaceAgent(ctx.client, row, input(c));
        ctx.rowIds.set(c.id, saved.id);
        ctx.result.agents.push({ id: saved.id, name: saved.name, change: c.change });
    }
    keepBlocked(ctx, 'agent', rows);
    const gone = removedRows(ctx, 'agent', rows).filter((r) => r.active);
    await archiveAgents(ctx.client, gone.map((r) => r.id), { unlink: true });
    ctx.result.removed.push(...gone.map((r) => ({ kind: 'agent' as const, name: r.name })));
}

/**
 * 계획을 만들 때 받아 둔 동봉 파일 — 원본을 다시 읽지 않는다. 내용 해시 저장소에서 꺼내 해시·지문을 다시 확인한다.
 * 그 사이 정리돼 없으면 낡은 계획이다(계획을 다시 만들면 다시 받는다).
 */
async function loadBundle(client: PoolClient, c: PlanMcpServer): Promise<InstalledMcpBundle | null> {
    const b = c.bundle;
    if (!b) return null;
    if (!b.files.every((f) => isSafeBundlePath(f.path) && isSha256(f.sha256)) || bundleDigest(b.files) !== b.digest || !b.files.some((f) => f.path === b.script)) {
        throw stale(`MCP 서버 "${c.name}" 의 동봉 파일 목록이 맞지 않습니다`);
    }
    const blobs = await new InstallBlobRepository(client).getMany(b.files.map((f) => f.sha256));
    const files = b.files.map((f) => ({ ...f, content: blobs.get(f.sha256) }));
    if (files.some((f) => !f.content || f.content.length !== f.size)) throw stale(`MCP 서버 "${c.name}" 의 동봉 파일이 정리됐습니다`);
    return { digest: b.digest, script: b.script, fileCount: b.fileCount, totalBytes: b.totalBytes, files: files as InstalledMcpBundle['files'] };
}

async function writeServers(ctx: WriteContext): Promise<void> {
    const store = getComponentStore('mcpServers', ctx.client);
    const rows = new Map((await store.listInstalled(ctx.extensionId)).map((r) => [r.id, r]));
    for (const c of chosen(ctx, 'mcp')) {
        const row = c.existingId ? rows.get(c.existingId) : undefined;
        if (c.existingId && !row) throw stale(`MCP 서버 "${c.name}" 이(가) 그 사이 없어졌습니다`);
        const values = ctx.env.get(c.id) ?? { env: {}, sensitiveKeys: [], keepEnvKeys: [], entered: false };
        // 그대로인 서버는 쓰지 않는다. 쓰는 경우에만 저장된 계획의 템플릿을 재검사하고 동봉 파일을 꺼낸다.
        const replacing = row && (c.change !== 'same' || values.entered || row.status !== 'active');
        const input = {
            extensionId: ctx.extensionId, userId: ctx.userId, serverKey: c.serverKey, transportType: c.transport,
            command: c.command, args: c.transport === 'stdio' ? c.args : null, url: c.url,
            env: values.env, sensitiveKeys: values.sensitiveKeys, sandboxNetwork: c.sandboxNetwork, manifestMeta: c.manifestMeta, catalogTemplateId: c.catalogTemplateId,
            activate: ctx.activate,
            bundle: !row || replacing ? await loadBundle(ctx.client, c) : null,
        };
        if ((!row || replacing) && c.catalogTemplateId !== null && !await store.lockInstallableCatalogTemplate(c.catalogTemplateId)) {
            throw new InstallError('TEMPLATE_NOT_FOUND', '설치 계획을 만든 뒤 카탈로그 항목이 제거되거나 비활성화됐습니다');
        }
        if (row && replacing) {
            const sameTarget = isSameTarget(row, c);
            if (!sameTarget && values.keepEnvKeys.length > 0) throw stale(`MCP 서버 "${c.name}" 이(가) 그 사이 바뀌었습니다`);
            const saved = await store.replaceInstalled(row.id, { ...input, keepEnvKeys: values.keepEnvKeys, sameTarget });
            if (saved.launchChanged) ctx.servers.changedServerIds.push(row.id);
        }
        const name = row?.name ?? await store.claimName(ctx.userId, c.nameCandidates);
        const id = row?.id ?? (await store.insertInstalled({ ...input, name })).id;
        // 사용자가 꺼 둔 서버는 꺼진 채로 둔다 — 띄우지 않는다
        if (ctx.activate && (!row || row.status !== 'active' || row.enabled || row.offByPermission)) ctx.servers.activeServerIds.push(id);
        ctx.rowIds.set(c.id, id);
        ctx.result.mcpServers.push({ id, name, change: c.change });
    }
    const kept = keepBlocked(ctx, 'mcp', rows);
    const { state, granted, requested } = ctx.plan.permissions;
    // 네트워크 권한이 없는 판 — 그대로 둔 서버도 권한을 거둔 것과 같이 막고 끊는다
    if (kept.length > 0 && !allowsNetwork(evaluateStored({ permission_state: state, permissions_granted: granted, permissions_requested: requested }))) {
        await store.restrictNetworkForExtension(ctx.extensionId);
        ctx.servers.changedServerIds.push(...kept);
    }
    const gone = removedRows(ctx, 'mcp', rows).filter((r) => r.status !== 'archived');
    await store.removeByIds(gone.map((r) => r.id));
    ctx.servers.removedServerIds.push(...gone.map((r) => r.id));
    ctx.result.removed.push(...gone.map((r) => ({ kind: 'mcp' as const, name: r.name })));
}

/** 계획을 만들 때 본 설치 그대로인가 — 아니면 낡은 계획이다 */
async function lockExisting(client: PoolClient, plan: InstallPlan, userId: string): Promise<UserExtensionRow | null> {
    const r = await client.query<UserExtensionRow>(
        `SELECT * FROM user_extensions WHERE user_id = $1 AND status = 'active' FOR UPDATE`, [userId]);
    if (!plan.existing) {
        if (r.rows.some((x) => x.name === plan.extension.name)) throw stale(`"${plan.extension.name}" 이름의 확장이 그 사이 설치됐습니다`);
        if (r.rows.length >= EXTENSION_INGEST.maxPerUser) {
            throw new InstallError('EXTENSION_LIMIT_EXCEEDED', `확장은 ${EXTENSION_INGEST.maxPerUser}개까지 설치할 수 있습니다 — 쓰지 않는 확장을 제거하세요`);
        }
        return null;
    }
    const { extensionId, commit, updatedAt, permissionState } = plan.existing;
    const row = r.rows.find((x) => x.id === extensionId);
    if (!row) throw stale('바꿀 확장이 그 사이 제거됐습니다');
    if (row.source_ref !== commit || new Date(row.updated_at).toISOString() !== updatedAt || row.permission_state !== permissionState) {
        throw stale('설치된 확장이 그 사이 바뀌었습니다');
    }
    return row;
}

async function writeExtension(client: PoolClient, plan: InstallPlan, existing: UserExtensionRow | null, userId: string): Promise<string> {
    if (existing) return existing.id;
    const { source, extension, permissions } = plan;
    const row = await new UserExtensionRepository(client as unknown as Pool).insert({
        userId, name: extension.name, version: extension.version, description: extension.description,
        sourceUrl: source.url, sourceRef: source.commit, sourcePath: source.path, sourceHash: sourceHash(userId, plan), trackingRef: source.trackingRef,
        manifest: {},
        permission: { state: permissions.state, granted: permissions.granted, requested: permissions.requested, reviewedBy: permissions.reviewedNow ? userId : null },
    });
    return row.id;
}

/** 같은 사용자·같은 원본·같은 커밋 설치의 지문 */
function sourceHash(userId: string, { source }: InstallPlan): string {
    return `sha256:${createHash('sha256').update(JSON.stringify({ uid: userId, url: source.url, sha: source.commit, path: source.path })).digest('hex')}`;
}

/** 설치 기록을 마감한다 — 업데이트는 권한 상태까지 같은 문장으로 바꾼다 */
async function finishExtension(client: PoolClient, plan: InstallPlan, extensionId: string, manifest: Record<string, unknown>, userId: string): Promise<void> {
    const { source, extension, permissions, existing } = plan;
    if (!existing) {
        await client.query(`UPDATE user_extensions SET manifest = $2::jsonb WHERE id = $1`, [extensionId, JSON.stringify(manifest)]);
        return;
    }
    const row = await new UserExtensionRepository(client as unknown as Pool).updateAfterReinstall(extensionId, {
        version: extension.version, description: extension.description, sourceRef: source.commit, sourcePath: source.path,
        sourceHash: sourceHash(userId, plan), trackingRef: source.trackingRef, manifest,
        permission: { state: permissions.state, granted: permissions.granted, requested: permissions.requested, reviewedBy: permissions.reviewedNow ? userId : null },
        expected: { state: existing.permissionState, granted: existing.permissionsGranted },
    });
    if (!row) throw stale('권한 승인 상태가 그 사이 바뀌었습니다');
}

const ORG_PUBLISHED: InstallNotice = { code: 'ORG_SCOPE_PUBLISHED', message: '활성 조직의 확장 갤러리에 공개했습니다' };
const ORG_NONE: InstallNotice = { code: 'ORG_SCOPE_NO_ACTIVE_ORG', message: '조직용 확장이지만 활성 조직이 없거나 바뀌어 나만 쓰는 확장으로 설치했습니다' };
const ORG_PREVIEW_CODES: ReadonlySet<string> = new Set(Object.values(ORG_SCOPE_PREVIEW));

async function write(client: PoolClient, req: ApplyRequest, selected: ReadonlySet<string>, env: ReadonlyMap<string, ServerEnv>, publishOrgId: string | null): Promise<AppliedInstall> {
    const { userId, planId } = req;
    // 같은 사용자의 설치는 한 번에 하나 — 이름·상한 판정이 겹치지 않게
    await client.query(`SELECT pg_advisory_xact_lock(hashtext('extension-install:' || $1))`, [userId]);
    const plans = new InstallPlanRepository(client);
    const plan = readyPlan(await plans.getForUser(planId, userId, { lock: true }));
    const existing = await lockExisting(client, plan, userId);
    const extensionId = await writeExtension(client, plan, existing, userId);
    const ctx: WriteContext = {
        client, plan, selected, env, userId, extensionId, activate: req.activate !== false, rowIds: new Map(),
        result: {
            extensionId, name: plan.extension.name, version: plan.extension.version, mode: plan.mode,
            skills: [], agents: [], mcpServers: [], removed: [], notices: plan.notices.filter((n) => !ORG_PREVIEW_CODES.has(n.code)),
        },
        servers: { activeServerIds: [], changedServerIds: [], removedServerIds: [] },
    };
    await writeSkills(ctx);
    await writeAgents(ctx);
    await writeServers(ctx);
    if (plan.notices.some((n) => ORG_PREVIEW_CODES.has(n.code))) {
        const published = publishOrgId !== null
            && await new UserExtensionRepository(client as unknown as Pool).setVisibility(extensionId, userId, 'organization', publishOrgId) !== null;
        ctx.result.notices.push(published ? ORG_PUBLISHED : ORG_NONE);
    }
    await finishExtension(client, plan, extensionId, buildInstallRecord(plan, selected, ctx.rowIds, ctx.result), userId);
    await new AddonStateRepository(client as unknown as Pool).upsertDiscovered({
        addonId: `ext:${extensionId}`, name: plan.extension.name, version: plan.extension.version, kind: 'extension', source: STATE_SOURCE[plan.source.kind],
    });
    await plans.markApplied(planId, { extensionId, result: ctx.result });
    return { planId, source: publicSourceUrl(plan.source.url), result: ctx.result, ...ctx.servers };
}

/** 저장 계층이 "그 행이 없다" 고 던지는 것 — 계획을 만든 뒤 지워졌다 */
const MISSING_ROW_RE = /^(?:SKILL_NOT_FOUND|MCP_SERVER_NOT_FOUND)\b/;
const UNIQUE_VIOLATION = '23505';

export async function applyInstallPlan(pool: Pool, req: ApplyRequest): Promise<AppliedInstall> {
    const plan = readyPlan(await new InstallPlanRepository(pool).getForUser(req.planId, req.userId));
    const selected = chooseComponents(plan, req.select);
    const env = collectEnv(plan, selected, req.env, req.activate === false);
    await recheckPolicies(plan, selected, req.userId);
    // 본 조직에만 공개한다 — 그 사이 활성 조직이 바뀌었으면 공개하지 않는다
    const publishOrgId = plan.publishOrgId && (await activeOrgFor(req.userId))?.orgId === plan.publishOrgId ? plan.publishOrgId : null;
    try {
        return await withTransaction(pool, (client: TransactionClient) => write(client as unknown as PoolClient, req, selected, env, publishOrgId));
    } catch (e) {
        if (e instanceof Error && MISSING_ROW_RE.test(e.message)) throw stale('설치된 구성요소가 그 사이 바뀌었습니다');
        if ((e as { code?: string }).code === UNIQUE_VIOLATION) throw stale('같은 이름의 구성요소가 그 사이 생겼습니다');
        throw e;
    }
}
