/**
 * 매니페스트가 없는 폴더에서 설치할 것 찾기 — server.json · 스킬 · 저장소가 적어 둔 실행 방법.
 *
 * 두 단계다. 확실한 선언(server.json·표준 자리 스킬)만 보는 strong, 나머지까지 보는 weak — 그 사이에 하위 매니페스트를 본다.
 * 배포용으로 선언되지 않은 것(commands·agents·루트 .mcp.json·숨김 폴더 스킬)은 그 저장소의 개발용일 수 있어 보여 주기만 한다.
 *
 * @module install/declared
 */
import { buildSkillDiscoveryPattern, discoverMarkdownComponents, findMcpConfigPath } from '../agents/git-ingest/extension-discovery';
import { validateExtensionManifest, type ExtensionManifest } from '../agents/git-ingest/extension-manifest-validator';
import type { GitFetcher, TreeEntry } from '../agents/git-ingest/git-fetcher';
import { UNVERSIONED } from '../config/install';
import { planServerJson } from './server-json';
import { EXTENSION_INGEST } from '../config/constants';
import { HIDDEN_SKILL_DIRS, IGNORED_SOURCE_DIR_RE } from '../config/install-source';
import { InstallError, sourceReadError } from '../errors/install.error';
import type { PackageLookup } from './package-registry';
import { readDocumentedServers } from './repo-docs';
import type { DeclaredServer } from './source';
import type { InstallChoices } from './types';

export const SERVER_JSON = 'server.json';
/** 매니페스트 파일이 없는 설치 단위의 가상 경로 — 설치 기록에서 같은 판정으로 되돌아온다 */
export const DECLARED_UNIT_BASENAME = '.claude-plugin/detected-skills.json';

/** 연 저장소 */
export interface Repo {
    fetcher: GitFetcher;
    owner: string;
    repo: string;
    /** 구성요소를 읽는 원본 주소 */
    url: string;
    sha: string;
    trackingRef: string | null;
    entries: TreeEntry[];
}

/** 설치 단위 하나 */
export interface Unit {
    /** 매니페스트·선언 경로 — 설치 기록에 남고, 되돌아올 때 이 경로로 찾는다 */
    path: string;
    /** 확장 루트 prefix ('' 또는 'dir/') */
    root: string;
    manifest: ExtensionManifest;
    isDeclared(path: string): boolean;
    /** 이 단위에 드는 파일 — 없으면 루트 아래 전부 */
    includes?(path: string): boolean;
    servers: readonly DeclaredServer[];
    warnings: string[];
}

export const hasFile = (repo: Repo, path: string): boolean => repo.entries.some((e) => e.path === path && !e.symlink);

export const readRepoFile = (repo: Repo, path: string, maxBytes: number = EXTENSION_INGEST.manifestMaxBytes): Promise<string> =>
    repo.fetcher.fetchFile(repo.owner, repo.repo, repo.sha, path, maxBytes).catch((e: unknown) => { throw sourceReadError(e, repo.url); });

/** 바이트 그대로 — 바이트 읽기가 없는 원본(시험용 가짜 등)은 이름을 밝혀 실패한다 */
export const readRepoBytes = (repo: Repo, path: string, maxBytes: number): Promise<Buffer> =>
    (typeof repo.fetcher.fetchBytes === 'function'
        ? repo.fetcher.fetchBytes(repo.owner, repo.repo, repo.sha, path, maxBytes)
        : Promise.reject(new Error(`BYTES_UNSUPPORTED: ${path}`))
    ).catch((e: unknown) => { throw sourceReadError(e, repo.url); });

/** 만들어 낸 매니페스트도 파일과 같은 검증을 지난다 */
export function synthesizeManifest(raw: Record<string, unknown>): ExtensionManifest {
    const v = validateExtensionManifest(JSON.stringify(raw));
    if (!v.ok) throw new InstallError('INVALID_EXTENSION_MANIFEST', v.errors.join('; '));
    return v.manifest;
}

interface SkillSpots {
    /** 매니페스트 `skills` 필드로 더할 폴더(단위 루트 기준) */
    fields: string[];
    strength: 'strong' | 'weak' | 'hidden';
}

const MAX_SKILL_FIELDS = 200;
/** 'a/b/SKILL.md' → 스킬 폴더를 담는 'a' */
const containerOf = (rel: string): string => rel.split('/').slice(0, -2).join('/') || '.';

function pickHidden(files: string[]): string[] {
    const counts = new Map<string, number>();
    for (const f of files) counts.set(containerOf(f), (counts.get(containerOf(f)) ?? 0) + 1);
    const rank = (dir: string) => { const at = HIDDEN_SKILL_DIRS.findIndex((h) => dir === h || dir.endsWith(`/${h}`)); return at < 0 ? HIDDEN_SKILL_DIRS.length : at; };
    const [best] = [...counts.entries()].sort((a, b) => rank(a[0]) - rank(b[0]) || b[1] - a[1] || a[0].localeCompare(b[0]));
    return best ? [best[0]] : [];
}

/** 스킬이 있는 자리 — 표준 자리(skills/·루트 SKILL.md)가 있으면 그것만 본다 */
function locateSkills(repo: Repo, dir: string, explicit: boolean): SkillSpots | null {
    const files = repo.entries
        .filter((e) => !e.symlink && e.path.startsWith(dir) && /(^|\/)SKILL\.md$/i.test(e.path))
        .map((e) => e.path.slice(dir.length))
        .filter((f) => !IGNORED_SOURCE_DIR_RE.test(f));
    if (files.length === 0) return null;
    const standard = buildSkillDiscoveryPattern(dir);
    const atRoot = files.includes('SKILL.md');
    // skills/ 아래 분류 폴더(skills/engineering/tdd/SKILL.md)까지
    const nested = files.filter((f) => /^skills?\//i.test(f) && !standard.test(`${dir}${f}`));
    if (atRoot || nested.length > 0 || files.some((f) => standard.test(`${dir}${f}`))) {
        return { fields: [...new Set([...(atRoot ? ['.'] : []), ...nested.map(containerOf)])].slice(0, MAX_SKILL_FIELDS), strength: 'strong' };
    }
    const visible = files.filter((f) => !/(^|\/)\./.test(f));
    if (visible.length > 0) {
        const fields = [...new Set(visible.map(containerOf))].slice(0, MAX_SKILL_FIELDS);
        // 사람이 이 폴더를 가리켰다면 바로 아래 스킬들이 그 대상이다
        return { fields, strength: explicit && fields.includes('.') ? 'strong' : 'weak' };
    }
    return { fields: pickHidden(files), strength: 'hidden' };
}

export interface DeclaredOptions {
    /** strong 은 확실한 선언만, weak 는 나머지까지 */
    pass: 'strong' | 'weak';
    /** 사람이 이 폴더를 직접 가리켰다 */
    explicit: boolean;
    choice: string | null;
    packages: PackageLookup;
}

/** 한 폴더를 설치 단위로. 찾은 것이 없으면 null(읽지 못한 선언의 사유는 notes 에) */
export async function declaredUnit(repo: Repo, dir: string, o: DeclaredOptions, notes: string[]): Promise<Unit | InstallChoices | null> {
    const server = hasFile(repo, `${dir}${SERVER_JSON}`)
        ? await planServerJson(await readRepoFile(repo, `${dir}${SERVER_JSON}`), { packages: o.packages, repo: `${repo.owner}/${repo.repo}`, choice: o.choice ?? undefined })
        : null;
    if (server?.kind === 'choices') return { name: server.name, choices: server.choices };
    const skills = locateSkills(repo, dir, o.explicit);
    const reason = server?.kind === 'unsupported' ? `${dir}${SERVER_JSON}: ${server.reason}` : null;
    if (reason && !notes.includes(reason)) notes.push(reason);
    if (o.pass === 'strong' && server?.kind !== 'manifest' && skills?.strength !== 'strong') return null;

    const isDeclared = (path: string): boolean => (/(^|\/)SKILL\.md$/i.test(path) ? skills !== null && skills.strength !== 'hidden' : path.startsWith(`${dir}${SERVER_JSON}`));
    const skillsField = skills && skills.fields.length > 0 ? { skills: skills.fields } : {};
    if (server?.kind === 'manifest') {
        return {
            path: `${dir}${SERVER_JSON}${server.choice ? `#${server.choice}` : ''}`, root: dir,
            manifest: synthesizeManifest({ ...server.manifest, ...skillsField }), isDeclared, servers: [], warnings: server.warnings,
        };
    }
    const docs = await readDocumentedServers({ ...repo, dir, packages: o.packages });
    const undeclared = discoverMarkdownComponents(repo.entries, dir, 'commands').length > 0 || discoverMarkdownComponents(repo.entries, dir, 'agents').length > 0
        || findMcpConfigPath(repo.entries, dir) !== undefined;
    if (!skills && docs.servers.length === 0 && !undeclared) {
        notes.push(...docs.warnings);
        return null;
    }
    const version = docs.primary && docs.servers.filter((s) => s.declared).length === 1 && docs.primary.version.length <= 40 ? docs.primary.version : UNVERSIONED;
    return {
        path: !skills && docs.path ? docs.path : `${dir}${DECLARED_UNIT_BASENAME}`,
        root: dir,
        manifest: synthesizeManifest({
            name: dir.replace(/\/$/, '').split('/').pop() || repo.repo,
            version,
            ...(docs.primary?.description ? { description: docs.primary.description } : {}),
            ...skillsField,
            ...(Object.keys(docs.userConfig).length > 0 ? { userConfig: docs.userConfig } : {}),
        }),
        isDeclared,
        servers: docs.servers,
        warnings: [...(reason ? [`MCP_ENTRIES_SKIPPED: ${reason}`] : []), ...docs.warnings],
    };
}
