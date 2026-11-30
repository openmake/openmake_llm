/**
 * 패키지 조회(npm·PyPI 고정 주소, SSRF 가드 경유) — 계획을 만드는 시점의 버전으로 고정하고, 그 패키지가 적은 원본 저장소와
 * MCP 서버 여부를 확인한다. 패키지를 내려받거나 실행하지 않는다.
 *
 * @module install/package-registry
 */
import { readBodyCapped } from '../agents/git-ingest/capped-body';
import { MCP_SDK_DEPENDENCIES } from '../config/install-address';
import { MCP_PACKAGE_WORD_RE, PACKAGE_ENDPOINTS, PACKAGE_LOOKUP, PACKAGE_README_ENDPOINTS } from '../config/install-source';
import { safeFetch } from '../security/ssrf-guard';
import { createLogger } from '../utils/logger';
import { declObject, declText, isPinnedVersion, isSafePackageIdentifier } from '../utils/mcp-server-declaration';
import type { LaunchPackage } from './launch-command';

const logger = createLogger('PackageRegistry');

export interface PackageInfo {
    version: string;
    /** 레지스트리가 적은 이 패키지의 저장소·홈페이지 주소들 */
    repositories: string[];
    /** MCP 서버로 볼 근거(선언·SDK 의존성·이름·키워드)가 있다 */
    mcp: boolean;
    /** 실행 파일 이름 — PyPI 는 알 수 없어 null */
    bins: string[] | null;
    description: string | null;
    /** 배포자가 더 쓰지 말라고 적은 사유 */
    deprecated: string | null;
}

export type PackageLookupResult =
    | { status: 'found'; info: PackageInfo }
    /** 그 이름(버전)의 패키지가 없다 */
    | { status: 'missing' }
    /** 지금 확인할 수 없다(연결 실패 등) */
    | { status: 'unavailable' };

export type PackageLookup = (pkg: LaunchPackage) => Promise<PackageLookupResult>;

const texts = (values: readonly unknown[]): string[] => values.map((v) => declText(v)).filter((v): v is string => v !== null);

function fromNpm(json: Record<string, unknown>, identifier: string): PackageInfo | null {
    const version = declText(json.version, 100);
    if (!isPinnedVersion(version)) return null;
    const deps = ['dependencies', 'peerDependencies'].flatMap((k) => Object.keys(declObject(json[k]) ?? {}));
    const keywords = Array.isArray(json.keywords) ? texts(json.keywords) : [];
    return {
        version,
        repositories: texts([declObject(json.repository)?.url ?? json.repository, json.homepage, declObject(json.bugs)?.url ?? json.bugs]),
        mcp: declText(json.mcpName) !== null || deps.some((d) => MCP_SDK_DEPENDENCIES.npm.includes(d)) || [identifier, ...keywords].some((w) => MCP_PACKAGE_WORD_RE.test(w)),
        bins: typeof json.bin === 'string' ? [identifier.split('/').pop() ?? identifier] : Object.keys(declObject(json.bin) ?? {}),
        description: declText(json.description, 500),
        deprecated: declText(json.deprecated, 300),
    };
}

function fromPypi(json: Record<string, unknown>, identifier: string): PackageInfo | null {
    const info = declObject(json.info);
    const version = declText(info?.version, 100);
    if (!info || !isPinnedVersion(version)) return null;
    const requires = Array.isArray(info.requires_dist) ? texts(info.requires_dist).map((r) => r.split(/[\s[<>=~!;(]/)[0].toLowerCase()) : [];
    return {
        version,
        repositories: texts([...Object.values(declObject(info.project_urls) ?? {}), info.home_page]),
        mcp: requires.some((r) => MCP_SDK_DEPENDENCIES.pypi.includes(r)) || [identifier, declText(info.keywords) ?? ''].some((w) => MCP_PACKAGE_WORD_RE.test(w.replace(/,/g, ' '))),
        bins: null,
        description: declText(info.summary, 500),
        deprecated: info.yanked === true ? declText(info.yanked_reason, 300) ?? '배포가 철회된 버전입니다' : null,
    };
}

const labelOf = (pkg: LaunchPackage): string => `${pkg.registryType}:${pkg.identifier}${pkg.version ? `@${pkg.version}` : ''}`;

/** 없으면 null */
async function getJson(url: string, maxBytes: number): Promise<Record<string, unknown> | null> {
    const res = await safeFetch(url, { headers: { accept: 'application/json' }, signal: AbortSignal.timeout(PACKAGE_LOOKUP.TIMEOUT_MS) });
    if (res.status === 404 || res.status === 405) { await res.body?.cancel().catch(() => undefined); return null; }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    return declObject(JSON.parse(new TextDecoder().decode(await readBodyCapped(res, maxBytes, 'PACKAGE_TOO_LARGE:'))));
}

async function fetchPackage(pkg: LaunchPackage): Promise<PackageLookupResult> {
    if (!isSafePackageIdentifier(pkg)) return { status: 'missing' };
    try {
        const json = await getJson(PACKAGE_ENDPOINTS[pkg.registryType](pkg.identifier, pkg.version), PACKAGE_LOOKUP.MAX_BYTES);
        const info = json && (pkg.registryType === 'npm' ? fromNpm(json, pkg.identifier) : fromPypi(json, pkg.identifier));
        return info ? { status: 'found', info } : { status: 'missing' };
    } catch (e) {
        logger.warn(`패키지 조회 실패 ${labelOf(pkg)}: ${e instanceof Error ? e.message : String(e)}`);
        return { status: 'unavailable' };
    }
}

export type PackageReadme = (pkg: LaunchPackage) => Promise<string | null>;

/** 레지스트리에 실린 설명(README) — 접속 키 이름을 알아보는 데 쓴다. 읽지 못하면 null */
export const fetchPackageReadme: PackageReadme = async (pkg) => {
    if (!isSafePackageIdentifier(pkg)) return null;
    try {
        const json = await getJson(PACKAGE_README_ENDPOINTS[pkg.registryType](pkg.identifier), PACKAGE_LOOKUP.README_MAX_BYTES);
        return declText(pkg.registryType === 'npm' ? json?.readme : declObject(json?.info)?.description, PACKAGE_LOOKUP.README_MAX_CHARS);
    } catch (e) {
        logger.info(`패키지 설명 읽기 실패(계속) ${labelOf(pkg)}: ${e instanceof Error ? e.message : String(e)}`);
        return null;
    }
};

const cache = new Map<string, { at: number; result: PackageLookupResult }>();

/** 조회 결과를 잠깐 다시 쓴다 — 확인하지 못한 것은 남기지 않는다 */
export const lookupPackage: PackageLookup = async (pkg) => {
    const key = `${pkg.registryType}:${pkg.identifier}@${pkg.version ?? ''}`;
    const hit = cache.get(key);
    if (hit && Date.now() - hit.at < PACKAGE_LOOKUP.CACHE_TTL_MS) return hit.result;
    const result = await fetchPackage(pkg);
    if (result.status !== 'unavailable') {
        if (cache.size >= PACKAGE_LOOKUP.CACHE_MAX) cache.clear();
        cache.set(key, { at: Date.now(), result });
    }
    return result;
};
