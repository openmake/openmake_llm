/**
 * 저장소가 적어 둔 실행 방법(README·package.json·pyproject) → 확인한 MCP 서버.
 *
 * 저장소는 패키지를, 레지스트리는 저장소를 서로 가리킬 때만 그 저장소의 서버로 본다. 한쪽만 맞으면 보여 주되 고르지 않는다.
 *
 * @module install/repo-docs
 */
import type { GitFetcher, TreeEntry } from '../agents/git-ingest/git-fetcher';
import type { NormalizedMcpServer } from '../agents/git-ingest/extension-manifest-validator';
import { PACKAGE_LOOKUP, REPO_DOCS } from '../config/install-source';
import type { UserConfigEntry } from '../tool-contract/env-placeholder';
import { parallelBatch } from '../workflow/graph-engine';
import { documentedEnv } from './env-inputs';
import type { PackageInfo, PackageLookup } from './package-registry';
import { extractLaunchDeclarations, sameRepository, type LaunchDeclaration } from './repo-declarations';
import type { DeclaredServer } from './source';
import type { InstallNotice } from './types';

export interface DocumentedServers {
    servers: DeclaredServer[];
    /** 문서 경로 — 서버가 없으면 null */
    path: string | null;
    userConfig: Record<string, UserConfigEntry>;
    /** 이 저장소의 서버로 확인된 첫 패키지 */
    primary: PackageInfo | null;
    warnings: string[];
}

export interface RepoDocsInput {
    fetcher: Pick<GitFetcher, 'fetchFile'>;
    owner: string;
    repo: string;
    sha: string;
    entries: readonly TreeEntry[];
    /** 문서를 찾는 폴더 prefix */
    dir: string;
    packages: PackageLookup;
}

function toServer(d: LaunchDeclaration, env: Record<string, string>): NormalizedMcpServer {
    return 'url' in d.server
        ? { name: d.serverKey, transportType: 'streamable-http', url: d.server.url }
        : { name: d.serverKey, transportType: 'stdio', command: d.server.command, args: d.server.args, ...(Object.keys(env).length > 0 ? { env } : {}) };
}

async function readDoc(i: RepoDocsInput, path: string): Promise<string | null> {
    if (!i.entries.some((e) => e.path === path && !e.symlink && e.size <= REPO_DOCS.MAX_BYTES)) return null;
    return i.fetcher.fetchFile(i.owner, i.repo, i.sha, path, REPO_DOCS.MAX_BYTES);
}

/** 선언 하나를 확인한다 — 쓸 수 없으면 사유 */
async function verify(i: RepoDocsInput, d: LaunchDeclaration): Promise<{ declared: boolean; notes: InstallNotice[]; info: PackageInfo | null } | { skip: string }> {
    const unsure = (code: string, message: string, info: PackageInfo | null) => ({ declared: false, notes: [{ code, message }], info });
    if (!d.registry) return unsure('MCP_REMOTE_DOCUMENTED', '저장소 설명에 적힌 원격 서버입니다 — 주소를 확인하고 고르세요', null);
    const label = `${d.registry.registryType}:${d.registry.identifier}`;
    const found = await i.packages({ ...d.registry, version: null });
    if (found.status === 'missing') return { skip: `${label}: 배포된 패키지가 아닙니다` };
    if (found.status === 'unavailable') return unsure('MCP_PACKAGE_REPO_UNKNOWN', `${label} 의 원본 저장소를 확인하지 못했습니다 — 확인하고 고르세요`, null);
    if (found.info.repositories.some((r) => sameRepository(r, `${i.owner}/${i.repo}`))) return { declared: true, notes: [], info: found.info };
    return unsure('MCP_PACKAGE_REPO_MISMATCH', `${label} 패키지가 이 저장소의 것인지 확인되지 않았습니다 — 확인하고 고르세요`, found.info);
}

const plainName = (text: string): string => text.toLowerCase().replace(/[^a-z0-9]/g, '');

/** 이 저장소의 서버로 확인된 것이 여럿이면 대표 하나 — 이름이 저장소와 같은 것, 없으면 처음 적힌 것 */
function primaryOf(confirmed: readonly LaunchDeclaration[], repo: string): LaunchDeclaration | null {
    const same = (d: LaunchDeclaration) => [d.serverKey, d.registry?.identifier.split('/').pop() ?? ''].some((n) => plainName(n) === plainName(repo));
    return confirmed.find(same) ?? confirmed[0] ?? null;
}

export async function readDocumentedServers(i: RepoDocsInput): Promise<DocumentedServers> {
    const readmePath = REPO_DOCS.README_NAMES.map((n) => `${i.dir}${n}`).find((p) => i.entries.some((e) => e.path === p && !e.symlink)) ?? null;
    const [readme, packageJson, pyproject] = await Promise.all([
        readmePath ? readDoc(i, readmePath) : null,
        readDoc(i, `${i.dir}${REPO_DOCS.PACKAGE_JSON}`),
        readDoc(i, `${i.dir}${REPO_DOCS.PYPROJECT}`),
    ]);
    const all = extractLaunchDeclarations({ readme, packageJson, pyproject, repo: `${i.owner}/${i.repo}` });
    const warnings: string[] = [];
    const packages = all.filter((d) => d.registry);
    const taken = new Set(packages.slice(0, PACKAGE_LOOKUP.MAX_PER_SOURCE));
    if (packages.length > taken.size) warnings.push(`MCP_SERVERS_TRUNCATED: 설명에 적힌 패키지 ${packages.length}개 중 ${taken.size}개만 확인했습니다`);
    const declarations = all.filter((d) => !d.registry || taken.has(d));
    const checked = await parallelBatch(declarations, async (d) => ({ d, result: await verify(i, d) }), { concurrency: 4 });

    const servers: DeclaredServer[] = [];
    const userConfig: Record<string, UserConfigEntry> = {};
    const skipped: string[] = [];
    const main = primaryOf(checked.flatMap((c) => (c && !('skip' in c.result) && c.result.declared ? [c.d] : [])), i.repo);
    let primary: PackageInfo | null = null;
    for (const item of checked) {
        if (!item) continue;
        const { d, result } = item;
        if ('skip' in result) { skipped.push(result.skip); continue; }
        const filled = documentedEnv('env' in d.server ? d.server.env : undefined);
        // 같은 입력을 여러 서버가 쓰면 대표 서버의 것이 이긴다
        for (const [key, entry] of Object.entries(filled.userConfig)) if (d === main || !(key in userConfig)) userConfig[key] = entry;
        let name = d.serverKey;
        for (let n = 2; servers.some((s) => s.server.name === name); n++) name = `${d.serverKey.slice(0, 76)}-${n}`;
        const path = d.from === 'readme' ? readmePath! : `${i.dir}${d.from === 'package.json' ? REPO_DOCS.PACKAGE_JSON : REPO_DOCS.PYPROJECT}`;
        const notes = result.declared && d !== main ? [{ code: 'MCP_SECONDARY_SERVER', message: '같은 저장소의 다른 서버입니다 — 필요하면 고르세요' }] : result.notes;
        servers.push({ server: toServer({ ...d, serverKey: name }, filled.env), path, declared: d === main, notes });
        if (d === main) primary = result.info;
    }
    if (skipped.length > 0) warnings.push(`MCP_ENTRIES_SKIPPED: ${skipped.join('; ')}`);
    return { servers, path: servers[0]?.path ?? null, userConfig, primary, warnings };
}
