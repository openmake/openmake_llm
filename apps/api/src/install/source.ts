/**
 * 설치 원본 — 계획을 만들 재료(파일 목록·매니페스트·고정 커밋). 주소 종류가 달라도 계획 생성기는 이 모양만 본다.
 *
 * @module install/source
 */
import type { GitFetcher, TreeEntry } from '../agents/git-ingest/git-fetcher';
import { isNonGitSourceUrl } from '../agents/git-ingest/internal-bundle-fetcher';
import type { ExtensionManifest, NormalizedMcpServer } from '../agents/git-ingest/extension-manifest-validator';
import { hasOciScheme } from '../agents/git-ingest/oci-reference';
import type { McpServerTemplate } from '../runtime-ports/component-stores';
import type { PackageLookup, PackageReadme } from './package-registry';
import type { PastedConfig } from './pasted-config';
import type { RemoteProbe } from './remote-probe';
import type { InstallChoices, InstallNotice, InstallSourceKind, StoredSourceRequest } from './types';

export interface SourceFiles {
    entries: readonly TreeEntry[];
    /** 확장 루트 prefix ('' 또는 'dir/') */
    root: string;
    read(path: string, maxBytes: number): Promise<string>;
    /** 바이트 그대로(바이너리 안전) — 없으면 이 원본은 동봉 파일을 담을 수 없다 */
    readBytes?(path: string, maxBytes: number): Promise<Buffer>;
}

/** 매니페스트·설정 파일 밖에 적힌 서버(README·package.json·pyproject) */
export interface DeclaredServer {
    server: NormalizedMcpServer;
    /** 적혀 있던 자리 */
    path: string;
    /** 이 저장소의 서버로 확인됐다 — 아니면 보여 주기만 한다 */
    declared: boolean;
    notes: InstallNotice[];
}

export interface InstallSource {
    kind: InstallSourceKind;
    /** 사람이 입력한 주소(자격증명 제거) */
    address: string;
    /** 실제로 구성요소를 읽는 원본 */
    url: string;
    /** 고정 커밋(내용 해시·버전) */
    commit: string;
    /** 매니페스트·선언 경로 */
    path: string;
    trackingRef: string | null;
    request: StoredSourceRequest;
    /** 이름이 없는 구성요소·이름이 겹치는 확장에 붙일 구분 */
    owner: string;
    repo: string;
    files: SourceFiles;
    manifest: ExtensionManifest;
    /** 원본이 배포용으로 선언한 구성요소인가 — 아니면 목록에는 보이되 기본으로 고르지 않는다 */
    isDeclared(path: string): boolean;
    servers: readonly DeclaredServer[];
    /** 동봉한 openmake-addon.json 의 권한 — 없으면 undefined(집행 없음) */
    addonPermissions: readonly string[] | undefined;
    addonScope: string | undefined;
    /** 관리자가 등록한 카탈로그 템플릿 — 실행 명령은 관리자가 정한 것이고 입력 칸도 템플릿이 정한다 */
    template?: McpServerTemplate;
    /** `CODE: 메시지` */
    warnings: string[];
}

/** 원본을 찾는 입력 — 주소 해석(address)과 사용자 선택을 거친 값 */
export interface SourceRequest {
    userId: string;
    isAdmin: boolean;
    url: string;
    address: string;
    ref?: string | null;
    /** 매니페스트 경로 고정 */
    path?: string | null;
    /** 후보 목록에서 고른 이름 */
    choice?: string | null;
    accessToken?: string;
    /** 저장소 안 탐색 루트 */
    catalogSubpath?: string | null;
    /** 이름 설치 — marketplace 항목의 고정 커밋을 ref 보다 우선 */
    pinEntrySha?: boolean;
    /** `/tree/…`·`/blob/…` 뒤의 조각 — 브랜치와 경로의 경계는 저장소를 봐야 안다 */
    tail?: readonly string[] | null;
    /** 저장소 안 위치(파일·폴더) — 저장소를 본 뒤 path·catalogSubpath 로 정해진다 */
    within?: string | null;
    /** 붙여 넣은 설정 — 저장하지 않는다 */
    config?: PastedConfig;
    /** 올린 스킬 파일 — 저장하지 않는다 */
    file?: UploadedFile;
}

export interface UploadedFile { name: string; content: string }

/** 원본을 읽는 수단(테스트에서 바꿔 끼운다) */
export interface SourceDeps {
    fetcherFactory(opts: { accessToken?: string }): GitFetcher;
    /** git 이 아닌 원본(.zip · internal:// · local:// · oci://) */
    makeArchiveFetcher(url: string, source?: { accessToken?: string }): GitFetcher;
    packages: PackageLookup;
    packageReadme: PackageReadme;
    probeRemote: RemoteProbe;
    /** 공식 레지스트리의 server.json — 없으면 null */
    registryServer(name: string): Promise<Record<string, unknown> | null>;
    /** 실행 인자를 채운 카탈로그 템플릿 — 없거나 꺼져 있으면 null */
    serverTemplate(id: string, args: Readonly<Record<string, string>>): Promise<McpServerTemplate | null>;
}

export function storedRequest(req: SourceRequest): StoredSourceRequest {
    return {
        url: req.url, ref: req.ref ?? null, path: req.path ?? null, choice: req.choice ?? null,
        catalogSubpath: req.catalogSubpath ?? null, pinEntrySha: req.pinEntrySha ?? false,
    };
}

/** 파일이 없는 원본의 주소 머리 */
export const SOURCE_SCHEMES = { npm: 'npm:', pypi: 'pypi:', registry: 'registry:', config: 'config:', template: 'template:', upload: 'upload:' } as const;

/** 사람이 주소로 넣는 것이 아니라 이 서버가 가진 화면에서 오는 원본 — 밖의 코드를 받아 오지 않으므로 원본 정책·확장 받기 설정의 대상이 아니다 */
const LOCAL_KINDS: ReadonlySet<InstallSourceKind> = new Set(['template', 'upload']);
export const isLocalSource = (url: string): boolean => LOCAL_KINDS.has(sourceKindOf(url));

/**
 * 원본이 이름을 적지 않아 이 앱이 주소·서버 응답에서 이름을 짓는 원본 — 이름 짓는 규칙이 바뀌거나 서버가 밝히는 이름이
 * 바뀌어도 같은 설치다. 그래서 이전 설치를 이름이 아니라 주소로도 찾는다(`install/plan`). 저장소·아카이브는 한 원본에
 * 이름이 다른 플러그인이 여럿일 수 있고, 붙여 넣은 설정은 주소에 이름이 들어 있어 뺀다.
 */
const DERIVED_NAME_KINDS: ReadonlySet<InstallSourceKind> = new Set(['remote', 'package', 'registry']);
export const hasDerivedName = (kind: InstallSourceKind): boolean => DERIVED_NAME_KINDS.has(kind);

/** 남에게 공개할 수 있는 주소들인가 — 올린 파일은 되찾을 수 없고, 붙여 넣은 설정의 실행 인자와 주소의 `?…` 에는 비밀이 있을 수 있다. 공개하면 요청한 주소도 남에게 간다 */
export const isShareableSource = (...urls: ReadonlyArray<string | null | undefined>): boolean =>
    urls.every((url) => !url || (!url.startsWith(SOURCE_SCHEMES.config) && !url.startsWith(SOURCE_SCHEMES.upload) && !url.includes('?')));

export function sourceKindOf(url: string): InstallSourceKind {
    if (url.startsWith(SOURCE_SCHEMES.npm) || url.startsWith(SOURCE_SCHEMES.pypi)) return 'package';
    if (url.startsWith(SOURCE_SCHEMES.registry)) return 'registry';
    if (url.startsWith(SOURCE_SCHEMES.config)) return 'config';
    if (url.startsWith(SOURCE_SCHEMES.template)) return 'template';
    if (url.startsWith(SOURCE_SCHEMES.upload)) return 'upload';
    if (url.startsWith('internal://')) return 'internal';
    if (url.startsWith('local://')) return 'local';
    if (hasOciScheme(url)) return 'oci';
    if (isNonGitSourceUrl(url)) return 'archive';
    return isOtherHttps(url) ? 'remote' : 'git';
}

/** GitHub 이 아닌 https 주소 */
function isOtherHttps(url: string): boolean {
    if (!/^https:\/\//i.test(url)) return false;
    try { return !/^(?:www\.)?github\.com$/i.test(new URL(url).hostname); } catch { return false; }
}

export function isChoices(r: InstallSource | InstallChoices): r is InstallChoices {
    return 'choices' in r;
}
