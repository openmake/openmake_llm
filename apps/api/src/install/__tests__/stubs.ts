/** 설치 테스트 공용 — 네트워크 없이 원본을 읽는 수단 */
import { createHash } from 'crypto';
import type { GitFetcher, TreeEntry } from '../../agents/git-ingest/git-fetcher';
import type { LaunchPackage } from '../launch-command';
import type { PackageInfo, PackageLookup, PackageLookupResult } from '../package-registry';
import type { SourceDeps } from '../source';

export const superpowersHookEntries: TreeEntry[] = [
    { path: 'hooks/hooks-cursor.json', sha: '84e6d33874ab5926035e35bc13dccf21244bb079', size: 1, type: 'blob' },
    { path: 'hooks/hooks.json', sha: '8b33bbe5d85ae3545a22e9e9e3ab227cb0e2295e', size: 1, type: 'blob' },
    { path: 'hooks/run-hook.cmd', sha: '45010215c0a644c031685b25a18deb43f15e81ca', size: 1, type: 'blob' },
    { path: 'hooks/session-start', sha: 'd88e50f0f2a45dbe4a8e72c20cb61ea38366bacd', size: 1, type: 'blob' },
];

export const packageInfo = (over: Partial<PackageInfo> = {}): PackageInfo => ({
    version: '9.9.9', repositories: [], mcp: true, bins: null, description: null, deprecated: null, ...over,
});

/** 무엇을 물어도 이 버전이 있다 */
export const latest = (version: string): PackageLookup => async () => ({ status: 'found', info: packageInfo({ version }) });

/** 적어 둔 패키지만 있다 — `npm:이름`, 버전을 가려야 하면 `npm:이름@버전` */
export function packagesOf(known: Record<string, Partial<PackageInfo> | 'unavailable' | 'missing'>): PackageLookup & { asked: string[] } {
    const asked: string[] = [];
    const lookup = async (pkg: LaunchPackage): Promise<PackageLookupResult> => {
        const key = `${pkg.registryType}:${pkg.identifier}`;
        asked.push(key);
        const hit = known[`${key}@${pkg.version}`] ?? known[key];
        if (hit === undefined || hit === 'missing') return { status: 'missing' };
        return hit === 'unavailable' ? { status: 'unavailable' } : { status: 'found', info: packageInfo(hit) };
    };
    return Object.assign(lookup, { asked });
}

export interface FakeRepo {
    files: Record<string, string>;
    /** 브랜치·태그 → 커밋. 기본 브랜치는 main */
    refs?: Record<string, string>;
    defaultBranch?: string;
    symlinks?: string[];
}

const shaOf = (text: string): string => createHash('sha1').update(text).digest('hex');

/** `owner/repo` → 내용. 여러 저장소를 한 fetcher 로 */
export function fakeGit(repos: Record<string, FakeRepo>): GitFetcher & { calls: string[] } {
    const calls: string[] = [];
    const of = (owner: string, repo: string): FakeRepo => {
        const hit = repos[`${owner}/${repo}`];
        if (!hit) throw new Error(`REPO_NOT_FOUND: ${owner}/${repo}`);
        return hit;
    };
    const fetcher = {
        async getDefaultBranch(owner: string, repo: string) { return of(owner, repo).defaultBranch ?? 'main'; },
        async resolveRef(owner: string, repo: string, ref: string) {
            calls.push(`ref ${owner}/${repo} ${ref}`);
            const r = of(owner, repo);
            const name = ref === 'HEAD' || ref === '' ? r.defaultBranch ?? 'main' : ref;
            if (/^[0-9a-f]{7,40}$/.test(name)) return name;
            const known = { [r.defaultBranch ?? 'main']: shaOf(`${owner}/${repo}`), ...r.refs };
            if (!known[name]) throw new Error(`REPO_NOT_FOUND: ${owner}/${repo}@${name}`);
            return known[name];
        },
        async listTree(owner: string, repo: string) {
            const r = of(owner, repo);
            const entries: TreeEntry[] = Object.entries(r.files).map(([path, c]) => ({
                path, type: 'blob' as const, sha: shaOf(c), size: Buffer.byteLength(c), ...(r.symlinks?.includes(path) ? { symlink: true } : {}),
            }));
            return { entries };
        },
        async fetchFile(owner: string, repo: string, _sha: string, path: string) {
            const c = of(owner, repo).files[path];
            calls.push(`file ${owner}/${repo} ${path}`);
            if (c === undefined) throw new Error(`FILE_NOT_FOUND: ${path}`);
            return c;
        },
        async fetchBytes(owner: string, repo: string, _sha: string, path: string) {
            const c = of(owner, repo).files[path];
            calls.push(`bytes ${owner}/${repo} ${path}`);
            if (c === undefined) throw new Error(`FILE_NOT_FOUND: ${path}`);
            return Buffer.from(c);
        },
    };
    return Object.assign(fetcher as unknown as GitFetcher, { calls });
}

export function sourceDeps(over: Partial<SourceDeps> & { git?: GitFetcher } = {}): SourceDeps {
    const git = over.git ?? fakeGit({});
    return {
        fetcherFactory: () => git,
        makeArchiveFetcher: () => git,
        packages: packagesOf({}),
        packageReadme: async () => null,
        probeRemote: async () => ({ state: 'mcp' }),
        registryServer: async () => null,
        serverTemplate: async () => null,
        ...over,
    };
}
