/**
 * 원본 읽기 조립 — 저장소(GitHub)·아카이브·내부 번들·로컬 폴더·OCI 와 패키지·레지스트리·원격 주소를 읽는 실제 수단.
 *
 * @module install/fetchers
 */
import { GithubFetcher } from '../agents/git-ingest/github-fetcher';
import { makeNonGitFetcher } from '../agents/git-ingest/non-git-fetcher';
import { getComponentStore } from '../addon-host/addon-data';
import { getPool } from '../data/models/unified-database';
import { MarketplaceBundleRepository } from '../data/repositories/marketplace-bundle-repository';
import { fetchRegistryServer } from './mcp-registry';
import { fetchPackageReadme, lookupPackage } from './package-registry';
import { probeRemoteMcp } from './remote-probe';
import type { SourceDeps } from './source';

/** 내부 번들은 설치하는 사용자 범위(본인 소유 또는 공유 게시분)로만 읽는다 */
export function installSourceDeps(scope: { userId: string; isAdmin: boolean }): SourceDeps {
    const bundles = {
        internalBundleLoader: (id: string) => {
            const repo = new MarketplaceBundleRepository(getPool());
            return scope.isAdmin ? repo.load(id) : repo.loadForUser(id, scope.userId);
        },
    };
    return {
        fetcherFactory: ({ accessToken }) => new GithubFetcher({ accessToken }),
        makeArchiveFetcher: (url, source) => makeNonGitFetcher(url, bundles, source),
        packages: lookupPackage,
        packageReadme: fetchPackageReadme,
        probeRemote: probeRemoteMcp,
        registryServer: fetchRegistryServer,
        serverTemplate: async (id, args) => await getComponentStore('mcpServers', getPool()).renderCatalogTemplate?.(id, args) ?? null,
    };
}
