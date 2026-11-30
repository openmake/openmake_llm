/**
 * MCP 서버 선언(server.json 의 `remotes`·`packages`) 읽기 — 순수 함수. 네트워크·DB 없음.
 *
 * 선언값만 담는다(env 는 이름·설명·필수·비밀 여부만, 기본값 제외). 실행 명령으로 옮길 수 있는 것은
 * 버전이 고정된 npm·PyPI stdio 패키지뿐이다. 레지스트리 동기화(add-on)와 저장소 설치(git-ingest)가 같은 규칙을 쓴다.
 *
 * @module utils/mcp-server-declaration
 */

export interface DeclaredRemote {
    type: string;
    url: string;
}

export interface DeclaredEnvVar {
    name: string;
    description: string | null;
    required: boolean;
    secret: boolean;
}

export interface DeclaredPackage {
    registryType: string;
    identifier: string;
    version: string | null;
    transport: string;
    env: DeclaredEnvVar[];
}

/** 저장·표시 상한 */
export const MCP_DECLARATION_LIMITS = {
    MAX_TEXT: 2000,
    MAX_REMOTES: 10,
    MAX_PACKAGES: 10,
    MAX_ENV_VARS: 30,
} as const;

const NPM_NAME = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/;
const PYPI_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]*$/;
const PINNED_VERSION = /^[0-9A-Za-z][0-9A-Za-z.+_-]*$/;

export function declObject(v: unknown): Record<string, unknown> | null {
    return v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null;
}

export function declText(v: unknown, max: number = MCP_DECLARATION_LIMITS.MAX_TEXT): string | null {
    if (typeof v !== 'string') return null;
    const t = v.trim();
    return t ? t.slice(0, max) : null;
}

/** http(s) 만 받는다 — 다른 스킴은 버린다 */
export function declHttpUrl(v: unknown): string | null {
    const s = declText(v);
    if (!s) return null;
    try {
        const u = new URL(s);
        return u.protocol === 'https:' || u.protocol === 'http:' ? u.toString() : null;
    } catch {
        return null;
    }
}

export function parseDeclaredRemotes(v: unknown): DeclaredRemote[] {
    if (!Array.isArray(v)) return [];
    const out: DeclaredRemote[] = [];
    for (const r of v.slice(0, MCP_DECLARATION_LIMITS.MAX_REMOTES)) {
        const o = declObject(r);
        const type = declText(o?.type, 40);
        const url = declHttpUrl(o?.url);
        if (type && url) out.push({ type, url });
    }
    return out;
}

function parseDeclaredEnv(v: unknown): DeclaredEnvVar[] {
    if (!Array.isArray(v)) return [];
    const out: DeclaredEnvVar[] = [];
    for (const e of v.slice(0, MCP_DECLARATION_LIMITS.MAX_ENV_VARS)) {
        const o = declObject(e);
        const name = declText(o?.name, 200);
        if (!name || !/^[A-Za-z_][A-Za-z0-9_]*$/.test(name)) continue;
        out.push({ name, description: declText(o?.description, 500), required: o?.isRequired === true, secret: o?.isSecret === true });
    }
    return out;
}

/** 패키지 한 항목 — 종류·식별자가 없으면 null */
export function parseDeclaredPackage(v: unknown): DeclaredPackage | null {
    const o = declObject(v);
    const registryType = declText(o?.registryType, 40);
    const identifier = declText(o?.identifier, 300);
    if (!registryType || !identifier) return null;
    return {
        registryType,
        identifier,
        version: declText(o?.version, 100),
        transport: declText(declObject(o?.transport)?.type, 40) ?? 'stdio',
        env: parseDeclaredEnv(o?.environmentVariables),
    };
}

export function parseDeclaredPackages(v: unknown): DeclaredPackage[] {
    if (!Array.isArray(v)) return [];
    return v.slice(0, MCP_DECLARATION_LIMITS.MAX_PACKAGES)
        .map(parseDeclaredPackage)
        .filter((p): p is DeclaredPackage => p !== null);
}

/** 원격 주소가 그대로 쓸 수 있는가 — https 이고 사용자별 값(템플릿 변수)이 없어야 한다 */
export function isFixedHttpsUrl(url: string): boolean {
    return !/[{}]/.test(url) && url.startsWith('https://');
}

export function isPinnedVersion(version: string | null): version is string {
    return !!version && version !== 'latest' && PINNED_VERSION.test(version);
}

/** 레지스트리 종류별 이름 규칙을 통과하는가 — 명령·주소에 넣어도 되는 식별자만 true */
export function isSafePackageIdentifier(pkg: Pick<DeclaredPackage, 'registryType' | 'identifier'>): boolean {
    if (pkg.registryType === 'npm') return NPM_NAME.test(pkg.identifier);
    return pkg.registryType === 'pypi' && PYPI_NAME.test(pkg.identifier);
}

/** 버전 고정 실행 명령 — stdio npm·PyPI 만. 옮길 수 없으면 null */
export function pinnedPackageLaunch(pkg: DeclaredPackage): { command: string; args: string[] } | null {
    if (pkg.transport !== 'stdio' || !isPinnedVersion(pkg.version)) return null;
    if (!isSafePackageIdentifier(pkg)) return null;
    return pkg.registryType === 'npm'
        ? { command: 'npx', args: ['-y', `${pkg.identifier}@${pkg.version}`] }
        : { command: 'uvx', args: [`${pkg.identifier}==${pkg.version}`] };
}
