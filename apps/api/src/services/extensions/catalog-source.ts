/**
 * 카탈로그 원본 읽기 — 플러그인 목록(스냅샷)을 받고 설명을 번역한다. 설치는 하지 않는다.
 *
 * 원본 정책은 받기 전에 카탈로그 주소로 판정하고, 다른 저장소를 가리키는 항목은 확인 요청을 보내기 전에 같은 규칙으로 판정한다.
 *
 * @module services/extensions/catalog-source
 */
import type { GitFetcher } from '../../agents/git-ingest/git-fetcher';
import { GithubFetcher } from '../../agents/git-ingest/github-fetcher';
import { fetchCatalogSnapshotFromIndex, type CatalogIndexFetch } from '../../agents/git-ingest/catalog-index';
import { fetchCatalogSnapshot } from '../../agents/git-ingest/catalog-snapshot';
import { translateCatalogDescriptions } from '../../agents/git-ingest/catalog-translator';
import { makeNonGitFetcher } from '../../agents/git-ingest/non-git-fetcher';
import { SKILL_CREATOR } from '../../config/constants';
import { getPool } from '../../data/models/unified-database';
import { MarketplaceBundleRepository } from '../../data/repositories/marketplace-bundle-repository';
import { LLMClient } from '../../llm/client';
import type { CatalogSyncService } from './catalog-sync';
import { checkCatalogSource } from './source-policy';

/** 테스트에서 바꿔 끼우는 읽기 수단 */
export interface CatalogSourceOptions {
    fetcherFactory?: (opts: { accessToken?: string }) => GitFetcher;
    archiveFetcherFor?: (url: string) => GitFetcher;
    indexFetch?: CatalogIndexFetch;
    llm?: (model: string) => Pick<LLMClient, 'chat'>;
}

export function catalogSourceReader(opts: CatalogSourceOptions = {}): CatalogSyncService {
    const fetcherFactory = opts.fetcherFactory
        ?? (({ accessToken }) => new GithubFetcher({ accessToken }));
    const archiveFetcherFor = opts.archiveFetcherFor
        ?? ((url) => makeNonGitFetcher(url, { internalBundleLoader: (id) => new MarketplaceBundleRepository(getPool()).load(id) }));
    const llm = opts.llm ?? ((model) => new LLMClient(model ? { model } : {}));
    return {
        async fetchCatalogSnapshot(url, accessToken, policy, subpath) {
            const isEntrySourceAllowed = await checkCatalogSource(url, policy);
            return fetchCatalogSnapshot({ fetcherFactory, archiveFetcherFor, isEntrySourceAllowed }, url, accessToken, subpath);
        },
        async fetchCatalogSnapshotFromIndex(indexUrl, catalogUrl, policy) {
            const isEntrySourceAllowed = await checkCatalogSource(catalogUrl, policy);
            return fetchCatalogSnapshotFromIndex(indexUrl, catalogUrl, isEntrySourceAllowed, opts.indexFetch);
        },
        async translateCatalogSnapshot(snapshot, previous) {
            await translateCatalogDescriptions(llm(SKILL_CREATOR.authorModel), snapshot.plugins, previous);
        },
    };
}
