/**
 * 파일이 없는 설치 원본 — npm·PyPI 패키지, 원격 MCP 주소, 공식 레지스트리 이름, 붙여 넣은 설정. 매니페스트를 만들어
 * 저장소와 같은 모양으로 돌려준다.
 *
 * 버전·주소는 이 시점의 값으로 고정하고, 설정 안의 환경변수 값은 매니페스트 원문에 남기지 않는다(입력 칸으로만 옮긴다).
 *
 * @module install/serverless-source
 */
import { createHash } from 'crypto';
import type { ExtensionManifest } from '../agents/git-ingest/extension-manifest-validator';
import { UNVERSIONED } from '../config/install';
import { SERVER_INFO_VERSION } from '../config/install-server-name';
import { InstallError } from '../errors/install.error';
import { parseGitUrl } from '../schemas/git-ingest.schema';
import { assertExtensionSourceAllowed } from '../services/extensions/source-policy';
import type { UserConfigEntry } from '../tool-contract/env-placeholder';
import { declObject, declText, isPinnedVersion } from '../utils/mcp-server-declaration';
import { synthesizeManifest } from './declared';
import { documentedEnv, pastedEnv } from './env-inputs';
import {
    isSamePackage, pinLaunchArgs, serverKeyOfPackage, serverKeyOfServerInfo, serverKeyOfUrl, type LaunchPackage, type LaunchServer,
} from './launch-command';
import type { PackageInfo } from './package-registry';
import { extractLaunchDeclarations } from './repo-declarations';
import { planServerJson } from './server-json';
import { SOURCE_SCHEMES, sourceKindOf, storedRequest, type InstallSource, type SourceDeps, type SourceRequest } from './source';
import type { InstallChoices } from './types';

export const digest = (text: string): string => createHash('sha256').update(text).digest('hex').slice(0, 40);

interface Built {
    owner: string;
    repo: string;
    commit: string;
    path: string;
    manifest: ExtensionManifest;
    warnings?: string[];
}

export function sourceOf(req: SourceRequest, b: Built): InstallSource {
    return {
        kind: sourceKindOf(req.url), address: req.address, url: req.url, commit: b.commit, path: b.path, trackingRef: req.ref ?? null,
        request: storedRequest(req), owner: b.owner, repo: b.repo,
        files: { entries: [], root: '', read: async (path) => { throw new Error(`FILE_NOT_FOUND: ${path}`); } },
        manifest: b.manifest, isDeclared: () => true, servers: [], addonPermissions: undefined, addonScope: undefined, warnings: b.warnings ?? [],
    };
}

// ── 패키지 ─────────────────────────────────────────────────────────────────────

/** 이 패키지를 띄우는 명령 — 배포자가 설명에 적은 것이 있으면 그것, 없으면 실행 파일 이름으로 */
function launchOf(pkg: LaunchPackage, info: PackageInfo, documented: LaunchServer | null): LaunchServer {
    const { identifier } = pkg;
    if (pkg.registryType === 'pypi') {
        return documented?.command ? { command: documented.command, args: documented.args } : { command: 'uvx', args: [identifier] };
    }
    const bins = info.bins ?? [];
    if (bins.length === 0) throw new InstallError('PACKAGE_NOT_RUNNABLE', `${identifier} 은(는) 실행 파일이 없는 패키지입니다`);
    const own = identifier.split('/').pop() ?? identifier;
    const bin = bins.find((b) => b === own) ?? bins[0];
    return { command: 'npx', args: bins.length === 1 || bin === own ? ['-y', identifier] : ['-y', '-p', identifier, bin] };
}

/** 배포자가 설명(README)에 적은 실행 설정 — 환경변수와 PyPI 실행 이름을 여기서 얻는다 */
function documentedLaunch(readme: string | null, pkg: LaunchPackage): LaunchServer | null {
    const hit = extractLaunchDeclarations({ readme, repo: '' }).find((d) => d.registry && isSamePackage(d.registry, pkg));
    return hit && 'command' in hit.server ? hit.server : null;
}

export async function resolvePackageSource(deps: SourceDeps, req: SourceRequest): Promise<InstallSource> {
    const registryType = req.url.startsWith(SOURCE_SCHEMES.npm) ? 'npm' : 'pypi';
    const pkg: LaunchPackage = { registryType, identifier: req.url.slice(SOURCE_SCHEMES[registryType].length), version: req.ref ?? null };
    const label = `${registryType}:${pkg.identifier}${pkg.version ? `@${pkg.version}` : ''}`;
    await assertExtensionSourceAllowed({ url: req.url, ref: req.ref, userId: req.userId, action: 'install' });
    const found = await deps.packages(pkg);
    if (found.status === 'missing') throw new InstallError('PACKAGE_NOT_FOUND', `배포된 패키지를 찾지 못했습니다: ${label}`);
    if (found.status === 'unavailable') throw new InstallError('PACKAGE_LOOKUP_FAILED', `패키지를 확인하지 못했습니다: ${label} — 잠시 뒤 다시 시도하세요`);
    const { info } = found;
    if (!info.mcp) throw new InstallError('PACKAGE_NOT_MCP', `${label} 은(는) MCP 서버가 아닙니다 — MCP 서버 패키지나 GitHub 저장소 주소를 넣으세요`);

    const documented = documentedLaunch(await deps.packageReadme(pkg), pkg);
    const launch = launchOf(pkg, info, documented);
    const args = pinLaunchArgs(launch, pkg, info.version);
    if (!args) throw new InstallError('PACKAGE_NOT_RUNNABLE', `${label} 을(를) 실행하는 방법을 정하지 못했습니다`);
    const { env, userConfig } = documentedEnv(documented?.env);
    const key = serverKeyOfPackage(pkg.identifier);
    return sourceOf(req, {
        owner: registryType, repo: pkg.identifier, commit: info.version, path: registryType === 'npm' ? 'package.json' : 'pyproject.toml',
        manifest: synthesizeManifest({
            name: key, version: info.version.slice(0, 40), ...(info.description ? { description: info.description } : {}),
            mcpServers: { [key]: { command: launch.command, args, ...(Object.keys(env).length > 0 ? { env } : {}) } },
            ...(Object.keys(userConfig).length > 0 ? { userConfig } : {}),
        }),
        warnings: info.deprecated ? [`PACKAGE_DEPRECATED: 배포자가 더 쓰지 말라고 표시한 패키지입니다 — ${info.deprecated}`] : [],
    });
}

// ── 원격 주소 ──────────────────────────────────────────────────────────────────

/** 서버가 밝힌 판 — 매니페스트 버전으로 받을 수 있는 것만(길면 빌드 꼬리 `+…` 를 떼 본다). 아니면 null */
function serverVersionOf(raw: string | undefined): string | null {
    const fits = (v: string): boolean => v.length <= SERVER_INFO_VERSION.MAX_CHARS && SERVER_INFO_VERSION.RE.test(v);
    if (!raw) return null;
    if (fits(raw)) return raw;
    const core = raw.split('+')[0];
    return fits(core) ? core : null;
}

/**
 * 원격 주소 — 이름은 서버가 initialize 응답에 밝힌 이름(쓸 수 없으면 주소)에서, 판은 서버가 밝힌 판에서 짓는다.
 * 고정 커밋은 주소의 해시라 서버의 이름·판이 바뀌어도 업데이트로 보지 않는다.
 */
export async function resolveRemoteSource(deps: SourceDeps, req: SourceRequest): Promise<InstallSource> {
    await assertExtensionSourceAllowed({ url: req.url, userId: req.userId, action: 'install' });
    const { state, serverInfo } = await deps.probeRemote(req.url);
    const { host } = new URL(req.url);
    if (state === 'unreachable') throw new InstallError('REMOTE_UNREACHABLE', `${host} 에 연결하지 못했습니다 — 주소를 확인하세요`);
    if (state === 'other') throw new InstallError('REMOTE_NOT_MCP', `${host} 은(는) MCP 서버 주소가 아닙니다 — MCP 서버 주소나 GitHub 저장소 주소를 넣으세요`);
    const key = serverKeyOfServerInfo(serverInfo?.name) ?? serverKeyOfUrl(req.url);
    const version = serverVersionOf(serverInfo?.version) ?? UNVERSIONED;
    return sourceOf(req, {
        owner: host, repo: key, commit: digest(req.url), path: 'mcp.json',
        manifest: synthesizeManifest({ name: key, version, mcpServers: { [key]: { type: 'http', url: req.url } } }),
    });
}

// ── 공식 레지스트리 ────────────────────────────────────────────────────────────

export async function resolveRegistrySource(deps: SourceDeps, req: SourceRequest): Promise<InstallSource | InstallChoices> {
    const name = req.url.slice(SOURCE_SCHEMES.registry.length);
    await assertExtensionSourceAllowed({ url: req.url, userId: req.userId, action: 'install' });
    const server = await deps.registryServer(name);
    if (!server) throw new InstallError('REGISTRY_SERVER_NOT_FOUND', `MCP 레지스트리에서 찾지 못했습니다: ${name}`);
    const repository = parseGitUrl(declText(declObject(server.repository)?.url) ?? '');
    const repo = repository ? `${repository.owner}/${repository.repo}` : name.replace(/^io\.github\./, '');
    const plan = await planServerJson(JSON.stringify(server), { packages: deps.packages, repo, choice: req.choice ?? undefined });
    if (plan.kind === 'choices') return { name: plan.name, choices: plan.choices };
    if (plan.kind === 'unsupported') throw new InstallError('NO_EXTENSION_FOUND', `${name} 은(는) 이 환경에서 설치할 수 없습니다 — ${plan.reason}`);
    const version = declText(server.version, 100);
    return sourceOf(req, {
        owner: repository?.owner ?? name.split('/')[0], repo: repository?.repo ?? name.split('/').pop() ?? name,
        commit: isPinnedVersion(version) ? version : digest(JSON.stringify(server)),
        path: `server.json${plan.choice ? `#${plan.choice}` : ''}`,
        manifest: synthesizeManifest(plan.manifest), warnings: plan.warnings,
    });
}

// ── 붙여 넣은 설정 ─────────────────────────────────────────────────────────────

/** 저장되는 원문에서 환경변수 값을 뺀다 */
function withoutValues(servers: Record<string, LaunchServer>): Record<string, LaunchServer> {
    return Object.fromEntries(Object.entries(servers).map(([key, s]) => [key, s.env
        ? { ...s, env: Object.fromEntries(Object.keys(s.env).map((k) => [k, `\${${k}}`])) }
        : s]));
}

/** 예시로 적힌 값을 입력 칸으로 바꾼다 */
function withInputs(servers: Record<string, LaunchServer>): { mcpServers: Record<string, LaunchServer>; userConfig: Record<string, UserConfigEntry> } {
    const userConfig: Record<string, UserConfigEntry> = {};
    const mcpServers = Object.fromEntries(Object.entries(servers).map(([name, s]) => {
        if (!s.env) return [name, s];
        const filled = pastedEnv(s.env);
        // 같은 입력을 여러 서버가 쓰면 하나라도 꼭 필요한 쪽을 따른다
        for (const [key, entry] of Object.entries(filled.userConfig)) userConfig[key] = { ...entry, required: entry.required === true || userConfig[key]?.required === true };
        return [name, { ...s, env: filled.env }];
    }));
    return { mcpServers, userConfig };
}

export async function resolveConfigSource(req: SourceRequest): Promise<InstallSource> {
    const { config } = req;
    // 설정은 만든 사람의 것이다 — 공유된 확장에서는 다시 읽지 않는다
    if (!config) throw new InstallError('SOURCE_NOT_STORED', '붙여 넣은 설정으로 설치한 확장입니다 — 설정을 직접 붙여 넣어 설치하세요');
    await assertExtensionSourceAllowed({ url: req.url, userId: req.userId, action: 'install' });
    const masked = withoutValues(config.servers);
    const manifest = synthesizeManifest({ name: config.name, version: UNVERSIONED, ...withInputs(config.servers) });
    return sourceOf(req, {
        owner: 'config', repo: config.name, commit: digest(JSON.stringify(masked)), path: 'mcp.json',
        manifest: { ...manifest, raw: { name: manifest.name, version: manifest.version, mcpServers: masked } },
        warnings: config.warnings,
    });
}
