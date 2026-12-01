/**
 * 설치 — 주소(또는 카탈로그·공유 확장·설치된 확장)에서 계획을 만들고, 확인한 계획을 적용하고, 연결까지 확인한다.
 * 화면·채팅 도구·조직 배포가 모두 이 문으로 들어온다.
 *
 * @module install/service
 */
import type { Pool } from 'pg';
import { UNVERSIONED } from '../config/install';
import { getPool } from '../data/models/unified-database';
import { ExtensionCatalogRepository } from '../data/repositories/extension-catalog-repository';
import { UserExtensionRepository, type UserExtensionRow } from '../data/repositories/user-extension-repository';
import { InstallError, sourceReadError, toInstallError } from '../errors/install.error';
import type { McpServerConnection } from '../runtime-ports/tool-runtime';
import { clearAddonStateCache } from '../services/addon/addon-state';
import { getAuditService } from '../services/AuditService';
import { parseGitUrl } from '../schemas/git-ingest.schema';
import { resolveNamedInstall } from '../services/extensions/named-install';
import { assertExtensionSourceAllowed } from '../services/extensions/source-policy';
import { createLogger } from '../utils/logger';
import { applyInstallPlan, type AppliedInstall, type ApplyRequest } from './apply';
import { connectServers, describeServers, settleConnections } from './connect';
import { describeAddress, parseInstallAddress } from './address';
import { installSourceDeps } from './fetchers';
import { readInstallRecord } from './install-record';
import { buildInstallPlan } from './plan';
import { InstallPlanRepository, type StoredInstallPlan } from './plan-repository';
import { assertIngestEnabled } from './policy';
import { resolveInstallSource } from './resolve';
import { isChoices, SOURCE_SCHEMES, sourceKindOf, type InstallSource, type SourceDeps, type SourceRequest, type UploadedFile } from './source';
import { templateUrl } from './template-source';
import { uploadUrl } from './upload-source';
import type { InstallChoices, PlanComponent, StoredSourceRequest } from './types';

const logger = createLogger('InstallService');

/** 저장된 확장에서 원본을 되찾는 데 쓰는 값 */
export type StoredExtension = Pick<UserExtensionRow, 'name' | 'manifest' | 'source_url' | 'source_path' | 'tracking_ref'>;

/** 설치할 것 — 하나만 준다 */
export interface InstallTarget {
    /** 사람이 입력한 주소 */
    address?: string;
    /** 등록된 카탈로그 원본 + 그 안의 플러그인 이름 */
    catalogId?: string;
    /** 공유된 확장(갤러리·조직 배포) */
    shared?: StoredExtension;
    /** 설치된 확장의 업데이트 */
    extensionId?: string;
    /** 관리자가 등록한 카탈로그 항목 — 이름과 실행 인자를 정한다 */
    template?: { id: string; name: string; args?: Readonly<Record<string, string | number | boolean>> };
    /** 올린 스킬 파일 */
    file?: UploadedFile;
    /** 후보 목록에서 고른 이름·경로 */
    choice?: string;
    path?: string;
    ref?: string;
    /** 비공개 원본 접근용 — 저장하지 않는다 */
    accessToken?: string;
}

export interface InstallActor { userId: string; isAdmin: boolean }

export type CreatedPlan = { kind: 'plan'; stored: StoredInstallPlan } | { kind: 'choices'; choices: InstallChoices };

export interface UpdateCheck {
    updateAvailable: boolean;
    currentRef: string;
    latestRef: string;
    /** 새 판의 버전 — 적혀 있지 않으면 null */
    latestVersion: string | null;
    currentVersion: string;
}

/** 설치 기록에 남은 원본 — 이 기록이 없는 설치는 저장된 주소·경로로 되찾는다 */
function requestOfRow(row: StoredExtension): StoredSourceRequest {
    const record = readInstallRecord(row.manifest);
    return record.request ?? {
        url: row.source_url, ref: row.tracking_ref, path: row.source_path, choice: record.declaredName ?? row.name, catalogSubpath: null, pinEntrySha: false,
    };
}

export class InstallService {
    constructor(
        private readonly pool: Pool = getPool(),
        private readonly deps: (actor: InstallActor) => SourceDeps = installSourceDeps,
    ) {}

    private async sourceRequest(target: InstallTarget, actor: InstallActor): Promise<SourceRequest> {
        const base = {
            ...actor,
            ...(target.choice ? { choice: target.choice } : {}),
            ...(target.path ? { path: target.path } : {}),
            ...(target.ref ? { ref: target.ref } : {}),
            ...(target.accessToken ? { accessToken: target.accessToken } : {}),
        };
        if (target.extensionId) {
            const row = await this.installedRow(target.extensionId, actor.userId);
            const { address, config } = readInstallRecord(row.manifest);
            return { ...requestOfRow(row), ...base, address: address ?? row.source_url, ...(config ? { config } : {}) };
        }
        if (target.shared) {
            // 공유한 사람의 권한이 아니라 설치하는 사람의 권한으로 다시 읽는다
            return { ...requestOfRow(target.shared), ...base, isAdmin: false, address: readInstallRecord(target.shared.manifest).address ?? target.shared.source_url };
        }
        if (target.catalogId) {
            const source = await new ExtensionCatalogRepository(this.pool).getById(target.catalogId);
            if (!source || !source.enabled) throw new InstallError('CATALOG_SOURCE_NOT_FOUND', '카탈로그 원본을 찾지 못했습니다');
            return { ...base, isAdmin: false, url: source.url, address: target.choice ? `${target.choice}@${source.alias ?? source.name ?? source.url}` : source.url, catalogSubpath: source.source_subpath ?? null };
        }
        if (target.template) {
            const { id, name, args = {} } = target.template;
            const url = templateUrl(id, Object.fromEntries(Object.entries(args).map(([k, v]) => [k, String(v)])));
            return { ...base, url, address: templateUrl(id, {}), choice: name };
        }
        if (target.file) {
            const url = uploadUrl(target.file);
            return { ...base, url, address: url, file: target.file };
        }
        return this.addressRequest(target.address ?? '', base);
    }

    private async installedRow(extensionId: string, userId: string): Promise<UserExtensionRow> {
        const row = await new UserExtensionRepository(this.pool).getByIdForUser(extensionId, userId, false);
        if (!row || row.status !== 'active') throw new InstallError('EXTENSION_NOT_FOUND', '설치된 확장을 찾지 못했습니다');
        return row;
    }

    /** 사람이 넣은 주소 → 원본 요청. 저장되는 주소는 정식 표기다(설정 원문·자격증명은 남기지 않는다) */
    private async addressRequest(input: string, base: Omit<SourceRequest, 'url' | 'address'>): Promise<SourceRequest> {
        const a = parseInstallAddress(input);
        const address = describeAddress(a);
        switch (a.kind) {
            case 'unsupported': throw new InstallError(a.code, a.message);
            case 'git': return { ...base, url: a.url, address, ref: base.ref ?? a.ref, within: a.path, tail: a.tail };
            case 'package': return { ...base, url: `${SOURCE_SCHEMES[a.registryType]}${a.identifier}`, address, ref: base.ref ?? a.version };
            case 'registry': return { ...base, url: `${SOURCE_SCHEMES.registry}${a.name}`, address };
            case 'config': return { ...base, url: `${SOURCE_SCHEMES.config}${a.config.name}`, address, config: a.config };
            case 'named': {
                const named = await resolveNamedInstall(a.ref, new ExtensionCatalogRepository(this.pool));
                return { ...base, isAdmin: false, url: named.gitUrl, address, choice: named.plugin, catalogSubpath: named.catalogSubpath, pinEntrySha: true };
            }
            default: return { ...base, url: a.url, address };
        }
    }

    /** 원본을 읽는다 — 아무것도 저장하지 않는다 */
    async resolve(target: InstallTarget, actor: InstallActor): Promise<InstallSource | InstallChoices> {
        try {
            const req = await this.sourceRequest(target, actor);
            assertIngestEnabled(req.url);
            return await resolveInstallSource(this.deps(actor), req);
        } catch (e) {
            throw toInstallError(e);
        }
    }

    /** 설치된 확장의 새 판이 있는지 원본에서 확인한다 */
    async checkUpdate(extensionId: string, actor: InstallActor, accessToken?: string): Promise<UpdateCheck> {
        const row = await this.installedRow(extensionId, actor.userId);
        const target: InstallTarget = { extensionId, ...(accessToken ? { accessToken } : {}) };
        const latest = { updateAvailable: false, currentRef: row.source_ref, latestRef: row.source_ref, latestVersion: null, currentVersion: row.version };
        if (await this.isCurrentCommit(row, await this.sourceRequest(target, actor), actor)) return latest;
        const source = await this.resolve(target, actor);
        if (isChoices(source)) throw new InstallError('INSTALL_CHOICE_REQUIRED', '원본이 바뀌어 어느 것인지 고를 수 없습니다 — 다시 설치하세요');
        if (source.commit === row.source_ref) return latest;
        const { version } = source.manifest;
        return { ...latest, updateAvailable: true, latestRef: source.commit, latestVersion: version === UNVERSIONED ? null : version };
    }

    /** 저장소의 최신 커밋이 설치한 커밋 그대로면 더 읽지 않는다 */
    private async isCurrentCommit(row: UserExtensionRow, req: SourceRequest, actor: InstallActor): Promise<boolean> {
        const repo = sourceKindOf(req.url) === 'git' && req.url === row.source_url ? parseGitUrl(req.url) : null;
        if (!repo) return false;
        try {
            await assertExtensionSourceAllowed({ url: req.url, ref: req.ref, path: req.catalogSubpath, userId: actor.userId, action: 'update-check' });
            const latest = await this.deps(actor).fetcherFactory({ ...(req.accessToken ? { accessToken: req.accessToken } : {}) }).resolveRef(repo.owner, repo.repo, req.ref ?? 'HEAD');
            return latest === row.source_ref;
        } catch (e) {
            throw toInstallError(sourceReadError(e, req.url));
        }
    }

    /** 원본을 읽어 계획을 만든다 — 아무것도 설치하지 않는다 */
    async createPlan(target: InstallTarget, actor: InstallActor): Promise<CreatedPlan> {
        try {
            const deps = this.deps(actor);
            const req = await this.sourceRequest(target, actor);
            assertIngestEnabled(req.url);
            const source = await resolveInstallSource(deps, req);
            if (isChoices(source)) return { kind: 'choices', choices: source };
            const plan = await buildInstallPlan(this.pool, source, {
                userId: actor.userId, packages: deps.packages, ...(target.extensionId ? { extensionId: target.extensionId } : {}),
            });
            return { kind: 'plan', stored: await new InstallPlanRepository(this.pool).create(actor.userId, plan) };
        } catch (e) {
            throw toInstallError(e);
        }
    }

    /** 만든 사람의 계획 — 확인 전에 시간이 지났으면 거절한다 */
    async getPlan(planId: string, userId: string): Promise<StoredInstallPlan> {
        const stored = await new InstallPlanRepository(this.pool).getForUser(planId, userId);
        if (!stored) throw new InstallError('INSTALL_PLAN_NOT_FOUND', '설치 계획을 찾지 못했습니다');
        if (stored.status === 'ready' && stored.expiresAt.getTime() <= Date.now()) {
            throw new InstallError('INSTALL_PLAN_EXPIRED', '설치 계획이 만료됐습니다 — 주소를 다시 확인하세요');
        }
        return stored;
    }

    async getComponent(planId: string, userId: string, componentId: string): Promise<PlanComponent> {
        const component = (await this.getPlan(planId, userId)).plan?.components.find((c) => c.id === componentId);
        if (!component) throw new InstallError('INSTALL_SELECTION_INVALID', '계획에 없는 구성요소입니다');
        return component;
    }

    async discardPlan(planId: string, userId: string): Promise<boolean> {
        return new InstallPlanRepository(this.pool).discard(planId, userId);
    }

    async applyPlan(req: ApplyRequest): Promise<AppliedInstall> {
        const applied = await applyInstallPlan(this.pool, req);
        clearAddonStateCache();
        const { result } = applied;
        logger.info(`확장 ${result.mode === 'install' ? '설치' : '업데이트'}: ${result.extensionId} "${result.name}" ${result.version} (user=${req.userId}, skills=${result.skills.length}, agents=${result.agents.length}, mcp=${result.mcpServers.length})`);
        await getAuditService().logAudit({
            action: result.mode === 'install' ? 'extension.installed' : 'extension.updated',
            userId: req.userId,
            resourceType: 'extension',
            resourceId: result.extensionId,
            details: {
                name: result.name, version: result.version, source: applied.source, planId: applied.planId, confirmed: req.activate !== false,
                skills: result.skills.length, agents: result.agents.length, mcpServers: result.mcpServers.map((s) => s.name), removed: result.removed.length,
            },
        }).catch((e) => logger.warn(`설치 감사 기록 실패(설치는 유지): ${e instanceof Error ? e.message : String(e)}`));
        await settleConnections(req.userId, applied);
        return applied;
    }

    /**
     * 사용자 확인 없이 들어오는 설치(조직 배포) — 기본 선택을 저장만 하고 스킬·에이전트·MCP 서버는 각자 승인한다.
     * 이미 쓰고 있는 설치는 건드리지 않는다.
     */
    async installForApproval(target: InstallTarget, actor: InstallActor): Promise<{ extensionId: string }> {
        const created = await this.createPlan(target, actor);
        if (created.kind === 'choices') throw new InstallError('INSTALL_CHOICE_REQUIRED', '설치할 플러그인을 하나로 고를 수 없습니다');
        const { id, plan } = created.stored;
        if (plan?.existing) {
            await this.discardPlan(id, actor.userId);
            return { extensionId: plan.existing.extensionId };
        }
        return (await this.applyPlan({ userId: actor.userId, planId: id, activate: false })).result;
    }

    async connections(stored: StoredInstallPlan): Promise<McpServerConnection[]> {
        return describeServers(stored.userId, (stored.result?.mcpServers ?? []).map((s) => s.id));
    }

    async reconnect(stored: StoredInstallPlan): Promise<McpServerConnection[]> {
        const states = await this.connections(stored);
        await connectServers(stored.userId, states.filter((s) => s.state === 'failed' || s.state === 'off').map((s) => s.id));
        return this.connections(stored);
    }
}
