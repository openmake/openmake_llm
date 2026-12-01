/**
 * git 이 아닌 원본(.zip 아카이브 · 내부 번들 · 로컬 폴더 · OCI)을 저장소와 같은 모양으로 읽는 fetcher 조립.
 *
 * @module agents/git-ingest/non-git-fetcher
 */
import { EXTENSION_INGEST } from '../../config/constants';
import { ArchiveFetcher } from './archive-fetcher';
import type { GitFetcher } from './git-fetcher';
import { InternalBundleFetcher, isInternalBundleUrl, type LoadedBundle } from './internal-bundle-fetcher';
import { LocalDirectoryFetcher, isLocalSourceUrl } from './local-directory-fetcher';
import { OciFetcher, type OciFetchImpl } from './oci-fetcher';
import { isEnabledOciSourceUrl } from './oci-reference';

export interface NonGitFetcherOptions {
    /** .zip 아카이브 fetcher (테스트 주입용 — 기본은 ArchiveFetcher) */
    archiveFetcherFactory?: (url: string) => GitFetcher;
    /** 내부 번들(internal://bundle/<id>) 로더 — 없으면 내부 원본은 실패한다 */
    internalBundleLoader?: (id: string) => Promise<LoadedBundle | null>;
    /** OCI 레지스트리 요청 함수(테스트 주입용 — 기본은 SSRF 가드 safeFetch) */
    ociFetch?: OciFetchImpl;
}

/** git 이 아닌 소스(.zip 아카이브 · 내부 번들 · 로컬 디렉터리 · OCI) fetcher 생성 — GitFetcher 동형 (duck-typed). */
export function makeNonGitFetcher(
    url: string,
    opts: NonGitFetcherOptions,
    source: { accessToken?: string } = {},
): GitFetcher {
    if (isEnabledOciSourceUrl(url)) {
        // OCI 레지스트리(P8, opt-in) — 사설 레지스트리는 사용자 accessToken. 판정·해제 방어는 oci-fetcher
        return new OciFetcher(url, { accessToken: source.accessToken, fetchImpl: opts.ociFetch }) as unknown as GitFetcher;
    }
    if (isLocalSourceUrl(url)) {
        // 서버 파일시스템을 읽는 소스 — 루트 고정(realpath). 관리자 전용 판정은 부르는 쪽이 한다.
        return new LocalDirectoryFetcher(url, {
            root: EXTENSION_INGEST.localSourceRoot,
            maxEntries: EXTENSION_INGEST.localSourceMaxEntries,
            maxTotalBytes: EXTENSION_INGEST.localSourceMaxTotalBytes,
        }) as unknown as GitFetcher;
    }
    if (isInternalBundleUrl(url)) {
        const loader = opts.internalBundleLoader;
        if (!loader) throw new Error('INTERNAL_BUNDLE_UNSUPPORTED: internalBundleLoader 미주입');
        return new InternalBundleFetcher(url, loader) as unknown as GitFetcher;
    }
    if (opts.archiveFetcherFactory) return opts.archiveFetcherFactory(url);
    return new ArchiveFetcher(url, {
        maxArchiveBytes: EXTENSION_INGEST.archiveMaxBytes,
        maxEntries: EXTENSION_INGEST.archiveMaxEntries,
        maxTotalBytes: EXTENSION_INGEST.archiveMaxTotalBytes,
        timeoutMs: EXTENSION_INGEST.fetchTimeoutMs,
    }) as unknown as GitFetcher;
}
