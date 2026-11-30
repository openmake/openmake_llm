/**
 * 저장소 원본 — 주소가 가리키는 저장소(또는 아카이브)를 열고, 그 안에서 설치 단위 하나를 정한다.
 *
 * 판정 순서: 마켓플레이스 → 매니페스트(plugin.json·gemini-extension.json) → 선언(server.json·표준 자리 스킬) → 하위 매니페스트 →
 * 하위 server.json → 나머지(저장소가 적어 둔 실행 방법·다른 자리 스킬·선언되지 않은 구성요소). 하나로 정해지지 않으면
 * 고를 목록을 돌려준다 — 추측하지 않는다.
 *
 * @module install/repository
 */
import { catalogRootPrefix, underPrefix } from '../agents/git-ingest/catalog-snapshot';
import { hasInstallableComponents, isSynthesizedManifestPath, resolveUnderRoot, rootOfSynthesizedPath, synthesizedManifestPath } from '../agents/git-ingest/extension-discovery';
import { parseMarketplaceFile, validateExtensionManifest } from '../agents/git-ingest/extension-manifest-validator';
import type { GitFetcher, TreeEntry } from '../agents/git-ingest/git-fetcher';
import { nonGitPseudoRepo } from '../agents/git-ingest/internal-bundle-fetcher';
import { isLocalSourceUrl } from '../agents/git-ingest/local-directory-fetcher';
import { isEnabledOciSourceUrl } from '../agents/git-ingest/oci-reference';
import { resolveExtensionRoot, scanForExtensionManifests, scanForMarketplaceManifests } from '../agents/git-ingest/repo-scanner';
import { EXTENSION_INGEST } from '../config/constants';
import { EXTENSION_SOURCE_LIMITS } from '../config/extension-source';
import { IGNORED_SOURCE_DIR_RE, TREE_REF_MAX_SEGMENTS } from '../config/install-source';
import { UNVERSIONED } from '../config/install';
import { InstallError, sourceReadError } from '../errors/install.error';
import { parseGitUrl } from '../schemas/git-ingest.schema';
import { assertExtensionSourceAllowed } from '../services/extensions/source-policy';
import { createLogger } from '../utils/logger';
import { loadBundledAddonManifest } from './addon-manifest';
import { choiceLabel } from './answer';
import { DECLARED_UNIT_BASENAME, declaredUnit, hasFile, readRepoFile, SERVER_JSON, synthesizeManifest, type DeclaredOptions, type Repo, type Unit } from './declared';
import { sourceKindOf, storedRequest, type InstallSource, type SourceDeps, type SourceFiles, type SourceRequest } from './source';
import type { InstallChoices } from './types';

const logger = createLogger('InstallSource');

type Found = { repo: Repo; unit: Unit } | InstallChoices;
const isList = (f: object): f is InstallChoices => 'choices' in f;

const SERVER_PATH_RE = /^((?:.*\/)?)server\.json(?:#([a-z0-9-]+))?$/;
const SKILL_FILE_RE = /^((?:.*\/)?)SKILL\.md$/i;
const MANIFEST_FILE_RE = /(^|\/)(?:plugin|gemini-extension)\.json$/;
const startsWithCode = (e: unknown, code: string): boolean => e instanceof Error && e.message.startsWith(code);

// ── 저장소 열기 ────────────────────────────────────────────────────────────────

/** `/tree/` 뒤의 조각에서 브랜치·태그를 가른다 — 기본 브랜치면 따로 고정하지 않는다 */
async function splitTail(fetcher: GitFetcher, owner: string, repo: string, tail: readonly string[]): Promise<{ ref: string | null; rest: string[] }> {
    if (/^[0-9a-f]{40}$/i.test(tail[0])) return { ref: tail[0], rest: tail.slice(1) };
    const main = await fetcher.getDefaultBranch(owner, repo);
    const width = main.split('/').length;
    if (tail.slice(0, width).join('/') === main) return { ref: null, rest: tail.slice(width) };
    for (let n = 1; n <= Math.min(tail.length, TREE_REF_MAX_SEGMENTS); n++) {
        const ref = tail.slice(0, n).join('/');
        try {
            await fetcher.resolveRef(owner, repo, ref);
            return { ref, rest: tail.slice(n) };
        } catch (e) {
            if (!startsWithCode(e, 'REPO_NOT_FOUND')) throw e;
        }
    }
    throw new InstallError('GIT_REF_NOT_FOUND', `브랜치나 태그를 찾지 못했습니다: ${tail[0]}`);
}

/** 원본 정책 — 네트워크보다 먼저. `/tree/` 주소는 브랜치와 경로의 경계가 아직 확실하지 않아 기본 브랜치·첫 조각 둘 중 하나가 허용되면 연다(위치가 정해진 뒤 다시 검사한다) */
async function assertBeforeOpen(req: SourceRequest): Promise<void> {
    const check = (ref: string | null, path: string | null) => assertExtensionSourceAllowed({ url: req.url, ref, path, userId: req.userId, action: 'install' });
    if (!req.tail?.length) return check(req.ref ?? null, req.catalogSubpath ?? req.within ?? null);
    const rest = req.tail.slice(1).join('/') || null;
    try { await check(null, rest); } catch { await check(req.tail[0], rest); }
}

async function openRepository(deps: SourceDeps, req: SourceRequest): Promise<{ repo: Repo; ref: string | null; within: string | null }> {
    if (isLocalSourceUrl(req.url) && !req.isAdmin) throw new InstallError('LOCAL_SOURCE_ADMIN_ONLY', '로컬 폴더는 관리자만 설치할 수 있습니다');
    const kind = sourceKindOf(req.url);
    if (kind === 'oci' && !isEnabledOciSourceUrl(req.url)) throw new InstallError('OCI_INSTALL_DISABLED', 'OCI 레지스트리에서 설치하는 기능이 꺼져 있습니다');
    await assertBeforeOpen(req);
    const isGit = kind === 'git';
    const parsed = isGit ? parseGitUrl(req.url) : nonGitPseudoRepo(req.url);
    if (!parsed) throw new InstallError('INVALID_GIT_URL', `저장소 주소를 읽을 수 없습니다: ${req.url}`);
    const { owner, repo } = parsed;
    const fetcher = isGit ? deps.fetcherFactory({ accessToken: req.accessToken }) : deps.makeArchiveFetcher(req.url, { accessToken: req.accessToken });
    try {
        const split = isGit && req.tail?.length ? await splitTail(fetcher, owner, repo, req.tail) : { ref: req.ref ?? null, rest: [] };
        const within = split.rest.length > 0 ? split.rest.join('/') : req.within ?? null;
        const sha = await fetcher.resolveRef(owner, repo, split.ref ?? 'HEAD');
        const tree = await fetcher.listTree(owner, repo, sha, EXTENSION_INGEST.maxTreeEntries);
        return {
            repo: { fetcher, owner, repo, url: req.url, sha, trackingRef: isGit ? split.ref : null, entries: tree.entries },
            ref: split.ref, within,
        };
    } catch (e) {
        if (isGit && startsWithCode(e, 'REPO_NOT_FOUND')) {
            const ref = req.ref ? ` (${req.ref})` : '';
            throw new InstallError('REPO_NOT_FOUND', `저장소${req.ref ? '나 브랜치·태그' : ''}를 찾지 못했습니다: ${owner}/${repo}${ref} — 비공개 저장소는 접근 토큰이 필요합니다`);
        }
        throw sourceReadError(e, req.url);
    }
}

/** 저장소 안 위치 → 파일이면 매니페스트·선언 경로, 폴더면 탐색 루트 */
function locateWithin(entries: readonly TreeEntry[], within: string): { path?: string; subpath?: string } {
    const file = entries.find((e) => e.path === within && !e.symlink);
    if (!file) {
        if (entries.some((e) => e.path.startsWith(`${within}/`))) return { subpath: within };
        throw new InstallError('PATH_NOT_FOUND', `저장소에서 찾지 못했습니다: ${within}`);
    }
    const dir = within.split('/').slice(0, -1).join('/').replace(/(^|\/)\.claude-plugin$/, '');
    if (SKILL_FILE_RE.test(within) || SERVER_PATH_RE.test(within) || MANIFEST_FILE_RE.test(within)) return { path: within, subpath: dir };
    // 설정·패키지 파일은 그 폴더를, 문서는 저장소 전체를 가리킨다
    if (/(^|\/)(?:\.?mcp|package|marketplace)\.json$|(^|\/)pyproject\.toml$/.test(within)) return { subpath: dir };
    return {};
}

// ── 설치 단위 찾기 ─────────────────────────────────────────────────────────────

interface ManifestSearch { unit: Unit | null; empty: Unit | null; broken: string[] }

/** 한 폴더의 매니페스트 — 구성요소가 있는 첫 매니페스트를 쓴다(다른 도구용 plugin.json 에 걸려 멈추지 않는다) */
async function manifestAt(repo: Repo, root: string): Promise<ManifestSearch> {
    const out: ManifestSearch = { unit: null, empty: null, broken: [] };
    for (const name of ['.claude-plugin/plugin.json', 'plugin.json', 'gemini-extension.json']) {
        const path = `${root}${name}`;
        if (!hasFile(repo, path)) continue;
        const v = validateExtensionManifest(await readRepoFile(repo, path));
        if (!v.ok) { out.broken.push(`${path}: ${v.errors.join('; ')}`); continue; }
        // Gemini 확장의 .mcp.json 은 구성요소가 아니다(서버는 매니페스트에 적는다)
        const gemini = name === 'gemini-extension.json';
        const unit: Unit = { path, root, manifest: v.manifest, servers: [], warnings: [], isDeclared: (p) => !gemini || !/(^|\/)\.?mcp\.json$/.test(p) };
        if (hasInstallableComponents(repo.entries, root, v.manifest)) return { ...out, unit };
        out.empty ??= unit;
    }
    return out;
}

/** 매니페스트가 없는 마켓플레이스 항목 — 항목에 적힌 값이 매니페스트다. 스킬을 적어 두었으면 그것만 선언된 것으로 본다 */
function entryUnit(root: string, entry: { name: string; description?: string; skills?: string[]; commands?: string[]; mcpServers?: unknown }): Unit {
    const listed = entry.skills?.map((s) => resolveUnderRoot(root, s)).filter((base) => base !== null);
    return {
        path: synthesizedManifestPath(root),
        root,
        manifest: synthesizeManifest({
            name: entry.name, version: UNVERSIONED,
            ...(entry.description ? { description: entry.description } : {}),
            ...(entry.skills ? { skills: entry.skills } : {}),
            ...(entry.commands ? { commands: entry.commands } : {}),
            ...(entry.mcpServers !== undefined ? { mcpServers: entry.mcpServers } : {}),
        }),
        isDeclared: () => true,
        // 스킬을 적어 둔 항목은 그 스킬만의 묶음이다 — 같은 폴더의 다른 스킬은 다른 항목의 것이다
        ...(listed ? { includes: (path: string) => !/(^|\/)SKILL\.md$/i.test(path) || listed.some((base) => base === '' || path === base || path.startsWith(`${base}/`)) } : {}),
        servers: [],
        warnings: [],
    };
}

async function fromMarketplace(deps: SourceDeps, repo: Repo, index: { path: string }, root: string, req: SourceRequest): Promise<Found | null> {
    const parsed = parseMarketplaceFile(await readRepoFile(repo, index.path, EXTENSION_INGEST.marketplaceMaxBytes));
    if (!parsed.ok) return null;
    const { name, plugins } = parsed.marketplace;
    // 하나뿐이면 고를 것이 없다
    const wanted = req.choice ?? (plugins.length === 1 ? plugins[0].name : null);
    if (!wanted) return { name, choices: plugins.map((p) => ({ name: p.name, ...(p.description ? { description: p.description } : {}) })) };
    const entry = plugins.find((p) => p.name === wanted) ?? plugins.find((p) => choiceLabel(p.name) === wanted);
    if (!entry) throw new InstallError('PLUGIN_NOT_IN_MARKETPLACE', `"${wanted}" 은(는) 이 마켓플레이스에 없습니다 — 가능: ${plugins.map((p) => p.name).join(', ')}`);

    if (entry.unsupportedSource) throw new InstallError('PLUGIN_SOURCE_UNSUPPORTED', `"${entry.name}" 은(는) ${entry.unsupportedSource} 패키지로 배포되는 플러그인이라 설치할 수 없습니다`);
    const other = entry.url ? parseGitUrl(entry.url) : null;
    if (entry.url && !other) throw new InstallError('PLUGIN_SOURCE_UNSUPPORTED', `"${entry.name}" 의 원본(${entry.url})은 GitHub 저장소가 아니라 설치할 수 없습니다`);
    const cross = other !== null && `${other.owner}/${other.repo}`.toLowerCase() !== `${repo.owner}/${repo.repo}`.toLowerCase();
    const pinned = (req.pinEntrySha && entry.sha) || entry.ref || null;
    let target = repo;
    if (cross || pinned) {
        // 항목의 실제 원본도 검사한다 — 허용한 카탈로그의 항목이 다른 저장소로 빠져나가지 않게(읽기 전에)
        if (cross) await assertExtensionSourceAllowed({ url: entry.url!, userId: req.userId, action: 'entry' });
        const owner = cross ? other.owner : repo.owner;
        const name2 = cross ? other.repo : repo.repo;
        // 압축 파일 등의 수단은 저장소를 가리지 않는다(무엇을 물어도 그 파일을 준다) — 다른 저장소는 GitHub 에서 읽는다
        const fetcher = cross && sourceKindOf(repo.url) !== 'git' ? deps.fetcherFactory({}) : repo.fetcher;
        const sha = await fetcher.resolveRef(owner, name2, pinned ?? 'HEAD');
        const tree = await fetcher.listTree(owner, name2, sha, EXTENSION_INGEST.maxTreeEntries);
        target = { ...repo, fetcher, owner, repo: name2, url: cross ? `https://github.com/${owner}/${name2}` : repo.url, sha, entries: tree.entries, trackingRef: pinned ?? (cross ? null : repo.trackingRef) };
    }
    const prefix = `${cross ? '' : root}${entry.path ? `${entry.path}/` : ''}`;
    const found = await manifestAt(target, prefix);
    if (!found.unit && found.broken.length > 0) throw new InstallError('INVALID_EXTENSION_MANIFEST', found.broken.join(' / '));
    const unit = found.unit ?? entryUnit(prefix, entry);
    return { repo: target, unit: { ...unit, warnings: [...unit.warnings, ...(found.unit ? [] : ['MANIFEST_SYNTHESIZED: plugin.json 이 없어 마켓플레이스에 적힌 값으로 설치합니다'])] } };
}

const label = (root: string, dir: string): string => dir.slice(root.length).replace(/\/$/, '');
const lastPart = (text: string): string => text.split('/').pop() ?? '';

/** 이름(경로 또는 마지막 조각)으로 하나를 고른다 */
function pickDir(dirs: readonly string[], root: string, choice: string | null): string | null {
    if (dirs.length === 1) return dirs[0];
    if (!choice) return null;
    const ways = [(d: string) => label(root, d), (d: string) => choiceLabel(label(root, d)), (d: string) => lastPart(label(root, d))];
    const matched = ways.map((nameOf) => dirs.filter((d) => nameOf(d) === choice)).find((found) => found.length > 0);
    return matched?.length === 1 ? matched[0] : null;
}

/** 의존성·시험·예시·숨김 폴더 밖인가(.claude-plugin 은 매니페스트 자리다) */
const visibleDir = (rel: string): boolean => {
    const plain = rel.replace(/(^|\/)\.claude-plugin\//, '$1');
    return !IGNORED_SOURCE_DIR_RE.test(plain) && !/(^|\/)\.[^/]+\//.test(plain);
};

/** 하위 폴더의 매니페스트 — 하나면 그것, 여럿이면 고른다 */
async function nestedManifests(repo: Repo, root: string, choice: string | null, broken: string[]): Promise<Found | null> {
    const roots = [...new Set(scanForExtensionManifests(underPrefix(repo.entries, root))
        .filter((c) => visibleDir(c.path.slice(root.length)))
        .map((c) => resolveExtensionRoot(c.path)))]
        .filter((r) => r !== root && r.startsWith(root)).sort();
    if (roots.length === 0) return null;
    const dir = pickDir(roots, root, choice);
    if (dir === null) return { name: repo.repo, choices: roots.slice(0, EXTENSION_SOURCE_LIMITS.MAX_NESTED_SERVERS).map((r) => ({ name: label(root, r) })) };
    const found = await manifestAt(repo, dir);
    broken.push(...found.broken);
    return found.unit ? { repo, unit: found.unit } : null;
}

/** 하위 폴더의 server.json — 여럿이면 `폴더` 또는 `폴더#원격` 으로 고른다 */
async function nestedServers(repo: Repo, root: string, o: DeclaredOptions, notes: string[]): Promise<Found | null> {
    const dirs = repo.entries
        .filter((e) => !e.symlink && e.path.startsWith(root) && e.path.endsWith(`/${SERVER_JSON}`))
        .map((e) => e.path.slice(0, -SERVER_JSON.length))
        .filter((d) => d !== root && visibleDir(d.slice(root.length))).sort();
    if (dirs.length === 0) return null;
    const [dirChoice, remoteChoice] = dirs.length === 1 ? [null, o.choice] : [(o.choice ?? '').split('#')[0] || null, (o.choice ?? '').split('#')[1] ?? null];
    const dir = pickDir(dirs, root, dirChoice);
    if (dir === null) {
        return { name: repo.repo, choices: dirs.slice(0, EXTENSION_SOURCE_LIMITS.MAX_NESTED_SERVERS).map((d) => ({ name: label(root, d), description: `${d}${SERVER_JSON}` })) };
    }
    const unit = await declaredUnit(repo, dir, { ...o, choice: remoteChoice }, notes);
    if (!unit) return null;
    if (!isList(unit)) return { repo, unit };
    return dirs.length > 1 ? { ...unit, choices: unit.choices.map((c) => ({ ...c, name: `${label(root, dir)}#${c.name}` })) } : unit;
}

function notFound(repo: Repo, notes: readonly string[]): InstallError {
    const why = [...new Set(notes)];
    return new InstallError('NO_EXTENSION_FOUND',
        `${repo.owner}/${repo.repo} 에서 설치할 수 있는 것을 찾지 못했습니다 — 플러그인·스킬(SKILL.md)·MCP 서버 선언(server.json, README 의 MCP 설정)을 찾아봤습니다${why.length > 0 ? ` (${why.join('; ')})` : ''}`);
}

/** 폴더 하나에서 설치 단위를 정한다 */
async function findUnit(deps: SourceDeps, repo: Repo, root: string, req: SourceRequest, explicit: boolean): Promise<Found> {
    const indexes = scanForMarketplaceManifests(underPrefix(repo.entries, root), root);
    const own = indexes.filter((m) => /^(?:\.[^/]+\/)?marketplace\.json$/.test(m.path.slice(root.length)));
    if (own.length > 0) {
        const found = await fromMarketplace(deps, repo, own[0], root, req);
        if (found) return found;
    }
    const manifest = await manifestAt(repo, root);
    if (manifest.unit) return { repo, unit: manifest.unit };

    const notes: string[] = [];
    const options = { explicit, choice: req.choice ?? null, packages: deps.packages };
    const strong = await declaredUnit(repo, root, { ...options, pass: 'strong' }, notes);
    if (strong) return isList(strong) ? strong : { repo, unit: strong };

    const nestedIndex = indexes.find((m) => visibleDir(m.path.slice(root.length)));
    if (nestedIndex) {
        const found = await fromMarketplace(deps, repo, nestedIndex, resolveExtensionRoot(nestedIndex.path), req);
        if (found) return found;
    }
    const nested = await nestedManifests(repo, root, req.choice ?? null, manifest.broken)
        ?? await nestedServers(repo, root, { ...options, pass: 'strong' }, notes);
    if (nested) return nested;

    const weak = await declaredUnit(repo, root, { ...options, pass: 'weak' }, notes);
    if (weak) return isList(weak) ? weak : { repo, unit: weak };
    if (manifest.empty) return { repo, unit: manifest.empty };
    if (manifest.broken.length > 0) throw new InstallError('INVALID_EXTENSION_MANIFEST', manifest.broken.join(' / '));
    throw notFound(repo, notes);
}

/** 정해진 경로(후보에서 고른 것·설치 기록)의 설치 단위 */
async function unitAtPath(deps: SourceDeps, repo: Repo, path: string, req: SourceRequest): Promise<Found> {
    const options: DeclaredOptions = { pass: 'weak', explicit: true, choice: req.choice ?? null, packages: deps.packages };
    if (isSynthesizedManifestPath(path)) {
        const root = rootOfSynthesizedPath(path);
        return { repo, unit: entryUnit(root, { name: req.choice ?? (lastPart(root.replace(/\/$/, '')) || repo.repo) }) };
    }
    const server = SERVER_PATH_RE.exec(path);
    const skill = SKILL_FILE_RE.exec(path);
    if (skill && hasFile(repo, path)) {
        const root = skill[1];
        const unit: Unit = {
            path, root, servers: [], warnings: [], isDeclared: (p) => p === path,
            manifest: synthesizeManifest({ name: lastPart(root.replace(/\/$/, '')) || repo.repo, version: UNVERSIONED, skills: ['.'] }),
        };
        return { repo, unit };
    }
    if (server || path.endsWith(DECLARED_UNIT_BASENAME)) {
        const dir = server ? server[1] : path.slice(0, -DECLARED_UNIT_BASENAME.length);
        const notes: string[] = [];
        const unit = await declaredUnit(repo, dir, { ...options, choice: server?.[2] ?? options.choice }, notes);
        if (!unit) throw notFound(repo, notes);
        return isList(unit) ? unit : { repo, unit };
    }
    if (MANIFEST_FILE_RE.test(path) && hasFile(repo, path)) {
        const v = validateExtensionManifest(await readRepoFile(repo, path));
        if (!v.ok) throw new InstallError('INVALID_EXTENSION_MANIFEST', v.errors.join('; '));
        return { repo, unit: { path, root: resolveExtensionRoot(path), manifest: v.manifest, servers: [], warnings: [], isDeclared: () => true } };
    }
    // 저장소가 적어 둔 실행 방법(README.md 등)이나 사라진 매니페스트 — 그 폴더를 다시 판정한다
    const dir = path.includes('/') ? `${path.split('/').slice(0, -1).join('/')}/` : '';
    return findUnit(deps, repo, dir.replace(/(^|\/)\.claude-plugin\/$/, '$1'), req, dir !== '');
}

export async function resolveRepositorySource(deps: SourceDeps, req: SourceRequest): Promise<InstallSource | InstallChoices> {
    const opened = await openRepository(deps, req);
    const located = opened.within ? locateWithin(opened.repo.entries, opened.within) : {};
    // 위치까지 정해진 요청 — 설치 기록에는 이 값이 남는다(업데이트 때 다시 풀지 않는다)
    const settled: SourceRequest = {
        ...req, ref: opened.ref, path: req.path ?? located.path ?? null, catalogSubpath: located.subpath || req.catalogSubpath || null,
    };
    // 적용 직전의 재확인과 같은 값으로 검사한다
    if (opened.within || req.tail?.length) {
        await assertExtensionSourceAllowed({ url: req.url, ref: settled.ref, path: settled.catalogSubpath, userId: req.userId, action: 'install' });
    }
    const root = catalogRootPrefix(settled.catalogSubpath);
    // 정책은 이 폴더를 검사했다 — 고른 경로가 그 밖을 가리키게 두지 않는다
    if (settled.path && !settled.path.startsWith(root)) throw new InstallError('PATH_NOT_FOUND', `${settled.catalogSubpath} 안에 없는 경로입니다: ${settled.path}`);
    const found = settled.path
        ? await unitAtPath(deps, opened.repo, settled.path, settled)
        : await findUnit(deps, opened.repo, root, settled, root !== '' && !!located.subpath);
    if (isList(found)) return found;
    const { repo, unit } = found;
    const { owner, sha } = repo;
    const files: SourceFiles = {
        entries: unit.includes ? repo.entries.filter((e) => unit.includes!(e.path)) : repo.entries,
        root: unit.root, read: (path, maxBytes) => readRepoFile(repo, path, maxBytes),
    };
    const addon = await loadBundledAddonManifest({ ...files, entries: repo.entries });
    logger.info(`설치 원본: ${owner}/${repo.repo}@${sha.slice(0, 7)} ${unit.path}`);
    return {
        kind: sourceKindOf(repo.url),
        address: req.address,
        url: repo.url,
        commit: sha,
        path: unit.path,
        trackingRef: repo.trackingRef,
        request: storedRequest(settled),
        owner,
        repo: repo.repo,
        files,
        manifest: unit.manifest,
        isDeclared: unit.isDeclared,
        servers: unit.servers,
        addonPermissions: addon.addonPermissions,
        addonScope: addon.addonScope,
        warnings: [...unit.warnings],
    };
}
