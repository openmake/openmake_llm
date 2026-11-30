/**
 * server.json(MCP 표준 선언 — 저장소·공식 레지스트리) → 확장 매니페스트(plugin.json 동형) 변환.
 *
 * 결과는 일반 plugin.json 과 같은 검증·계획 경로(정책·관례 검사·입력 칸·격리·확인)를 그대로 지난다 —
 * 여기서는 선언을 옮기기만 하고 아무것도 실행하지 않는다. 옮길 수 없는 항목은 사유를 돌려준다.
 *
 * @module install/server-json
 */
import { EXTENSION_SOURCE_LIMITS as L, GENERIC_SERVER_NAMES, IGNORABLE_RUNTIME_ARGS, PACKAGE_ARG_SAFE_RE, SERVER_JSON_SCHEMA_RE } from '../config/extension-source';
import {
    declHttpUrl, declObject, declText, isFixedHttpsUrl, isPinnedVersion, isSafePackageIdentifier, parseDeclaredPackage,
    pinnedPackageLaunch, MCP_DECLARATION_LIMITS, type DeclaredPackage,
} from '../utils/mcp-server-declaration';
import { UNVERSIONED } from '../config/install';
import type { PackageLookup } from './package-registry';
import { sameRepository } from './repo-declarations';

export interface ServerChoice { name: string; description: string }

export type ServerJsonPlan =
    | { kind: 'manifest'; manifest: Record<string, unknown>; warnings: string[]; choice?: string }
    /** 서로 다른 원격 서버가 여럿 — 사용자가 고른다 */
    | { kind: 'choices'; name: string; choices: ServerChoice[] }
    | { kind: 'unsupported'; reason: string };

interface RemoteDecl { url: string; hasHeaders: boolean; requiresHeader: boolean }

function isRequired(v: unknown): boolean {
    return declObject(v)?.isRequired === true;
}

/** 선언의 `{변수}` 를 변수에 적힌 값·기본값으로 채운다. 하나라도 비면 null */
function fillVariables(template: string, rawVars: unknown): string | null {
    const vars = declObject(rawVars) ?? {};
    let missing = false;
    const filled = template.replace(/\{([^{}]+)\}/g, (_m, key: string) => {
        const v = declObject(vars[key]);
        const value = declText(v?.value) ?? declText(v?.default);
        if (value === null) missing = true;
        return value ?? '';
    });
    return missing ? null : filled;
}

/**
 * packageArguments → 실행 인자. 고정 값(`value`)과 필수 인자의 기본값만 옮기고, 선택 인자는 비워 둔다.
 * 값을 사용자가 정해야 하는 필수 인자(missing)나 명령에 넣을 수 없는 문자(unsafe)가 있으면 설치하지 않는다.
 */
function readPackageArguments(raw: unknown): { args: string[]; missing: string[]; unsafe: boolean } {
    const args: string[] = [];
    const missing: string[] = [];
    for (const a of Array.isArray(raw) ? raw : []) {
        const o = declObject(a);
        const name = o?.type === 'named' ? declText(o?.name, 80) : null;
        const fixed = declText(o?.value);
        const declaredValue = fixed ?? (isRequired(a) ? declText(o?.default) : null);
        const value = declaredValue === null ? null : fillVariables(declaredValue, o?.variables);
        if (value === null) {
            // 값을 채울 수 없는 고정 인자도 빼고 실행하면 명령이 달라지므로 필수와 같이 본다
            if (isRequired(a) || fixed !== null) missing.push(name ?? declText(o?.valueHint, 80) ?? declText(o?.name, 80) ?? '값');
            continue;
        }
        if (name) args.push(name);
        args.push(value);
    }
    return { args, missing, unsafe: args.length > L.MAX_PACKAGE_ARGS || args.some((v) => !PACKAGE_ARG_SAFE_RE.test(v)) };
}

/** 실행기(npx·uvx) 자체의 인자는 옮기지 않는다 — 설치 원본·인덱스를 바꿀 수 있다 */
function runtimeArgNames(raw: unknown): string[] {
    if (!Array.isArray(raw)) return [];
    return raw.map((a) => declText(declObject(a)?.name, 40) ?? declText(declObject(a)?.value, 40))
        .filter((n): n is string => n !== null && !IGNORABLE_RUNTIME_ARGS.has(n));
}

function readRemotes(raw: unknown, reasons: string[]): RemoteDecl[] {
    const out = new Map<string, RemoteDecl>();
    for (const r of Array.isArray(raw) ? raw.slice(0, MCP_DECLARATION_LIMITS.MAX_REMOTES) : []) {
        const o = declObject(r);
        const url = declHttpUrl(o?.url);
        if (!url) continue;
        if (o?.type !== 'streamable-http') { reasons.push(`${url}: ${declText(o?.type, 40) ?? '알 수 없는'} 전송 미지원`); continue; }
        // 원문으로 판정한다 — URL 정규화가 `{변수}` 를 %7B 로 바꿔 템플릿을 못 알아본다
        if (!isFixedHttpsUrl(String(o?.url).trim())) { reasons.push(`${declText(o?.url, 200)}: https 고정 주소가 아님`); continue; }
        const headers = Array.isArray(o?.headers) ? o.headers : [];
        out.set(url, { url, hasHeaders: headers.length > 0, requiresHeader: headers.some(isRequired) });
    }
    return [...out.values()];
}

/** 실행할 수 있는 첫 패키지 — 버전이 없으면 조회한 값으로 고정한다 */
async function firstLaunchablePackage(raw: unknown, packages: PackageLookup, repo: string, reasons: string[], warnings: string[]) {
    for (const p of Array.isArray(raw) ? raw.slice(0, MCP_DECLARATION_LIMITS.MAX_PACKAGES) : []) {
        const parsed = parseDeclaredPackage(p);
        if (!parsed) { reasons.push('패키지: 종류·식별자를 읽을 수 없음(옛 형식)'); continue; }
        const label = `${parsed.registryType}:${parsed.identifier}`;
        if (!isSafePackageIdentifier(parsed) || parsed.transport !== 'stdio') { reasons.push(`${label}: 지원하지 않는 패키지(npm·PyPI 의 stdio 만)`); continue; }
        const pkgArgs = readPackageArguments(declObject(p)?.packageArguments);
        if (pkgArgs.missing.length > 0) { reasons.push(`${label}: 실행 인자 입력이 필요해 설치하지 않음 (${pkgArgs.missing.join(', ')})`); continue; }
        if (pkgArgs.unsafe) { reasons.push(`${label}: 실행 인자에 쓸 수 없는 문자가 있음`); continue; }
        let pkg: DeclaredPackage = parsed;
        if (pkg.version === null) {
            const found = await packages({ registryType: pkg.registryType as 'npm' | 'pypi', identifier: pkg.identifier, version: null });
            if (found.status !== 'found') { reasons.push(`${label}: 버전 선언이 없고 현재 버전을 조회하지 못함`); continue; }
            const { version, repositories } = found.info;
            warnings.push(`MCP_VERSION_PINNED: ${label} 에 버전 선언이 없어 지금 버전 ${version} 으로 고정했습니다`);
            if (repositories.length > 0 && !repositories.some((r) => sameRepository(r, repo))) {
                warnings.push(`MCP_PACKAGE_REPO_MISMATCH: ${label} 의 원본 저장소(${repositories[0].slice(0, 200)})가 ${repo} 과 다릅니다 — 설치 전에 확인하세요`);
            }
            pkg = { ...pkg, version };
        } else if (!isPinnedVersion(pkg.version)) {
            reasons.push(`${label}: 고정 버전이 아님 (${pkg.version})`);
            continue;
        }
        const launch = pinnedPackageLaunch(pkg);
        if (launch) {
            const ignored = runtimeArgNames(declObject(p)?.runtimeArguments);
            if (ignored.length > 0) warnings.push(`MCP_RUNTIME_ARGS_IGNORED: ${label} 의 실행기 인자는 옮기지 않았습니다 (${ignored.join(', ')})`);
            return { pkg, launch: { command: launch.command, args: [...launch.args, ...pkgArgs.args] } };
        }
        reasons.push(`${label}: 실행 명령으로 옮길 수 없음`);
    }
    return null;
}

/** 원격 주소마다 짧고 겹치지 않는 이름 — 호스트 첫 조각, 겹치면 경로까지 */
function remoteChoices(remotes: RemoteDecl[]): Array<{ name: string; remote: RemoteDecl }> {
    const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');
    const short = remotes.map((r) => slug(new URL(r.url).hostname.split('.')[0]));
    return remotes.map((remote, i) => {
        const u = new URL(remote.url);
        const unique = short.filter((s) => s === short[i]).length === 1;
        return { name: unique ? short[i] : slug(`${u.hostname}${u.pathname}`), remote };
    });
}

/** 선언의 이름 — 이름만으로 구분되지 않으면(com.notion/mcp) 저장소 이름, 그것도 같으면 이름공간의 끝 조각 */
function distinctName(declared: string, repo: string): string {
    const last = (text: string, by: string): string => text.split(by).pop() ?? '';
    const own = last(declared, '/');
    return [own, last(repo, '/'), last(declared.split('/')[0], '.')].find((n) => n !== '' && !GENERIC_SERVER_NAMES.has(n.toLowerCase())) ?? own;
}

export async function planServerJson(
    raw: string,
    opts: { packages: PackageLookup; /** 설치 원본 `owner/repo` */ repo: string; choice?: string },
): Promise<ServerJsonPlan> {
    let json: Record<string, unknown> | null;
    try { json = declObject(JSON.parse(raw)); } catch { json = null; }
    if (!json) return { kind: 'unsupported', reason: '유효한 JSON 이 아님' };
    if (typeof json.$schema !== 'string' || !SERVER_JSON_SCHEMA_RE.test(json.$schema)) return { kind: 'unsupported', reason: 'MCP server.json 형식이 아님($schema)' };
    const name = distinctName(declText(json.name, 200) ?? '', opts.repo);
    if (!name) return { kind: 'unsupported', reason: 'name 없음' };

    const reasons: string[] = [];
    const warnings: string[] = [];
    const remotes = readRemotes(json.remotes, reasons);
    const declared = declText(json.version, 100);
    const build = (key: string, server: Record<string, unknown>, userConfig: Record<string, unknown>, choice?: string): ServerJsonPlan => ({
        kind: 'manifest',
        manifest: {
            name: key.slice(0, 80),
            version: isPinnedVersion(declared) && declared.length <= 40 ? declared : UNVERSIONED,
            ...(declText(json.description) ? { description: declText(json.description) } : {}),
            mcpServers: { [key.slice(0, 80)]: server },
            ...(Object.keys(userConfig).length > 0 ? { userConfig } : {}),
        },
        warnings: [...warnings, ...(reasons.length > 0 ? [`MCP_ENTRIES_SKIPPED: ${reasons.join('; ')}`] : [])],
        ...(choice ? { choice } : {}),
    });
    const remoteManifest = (key: string, r: RemoteDecl, choice?: string): ServerJsonPlan => {
        if (r.hasHeaders) warnings.push(`MCP_REMOTE_AUTH: ${r.url} 은 인증 헤더를 선언했습니다 — 이 환경은 OAuth 로그인만 지원해, 로그인을 제공하지 않으면 연결되지 않습니다`);
        return build(key, { type: 'http', url: r.url }, {}, choice);
    };

    const usable = remotes.filter((r) => !r.requiresHeader);
    for (const r of remotes) if (r.requiresHeader) reasons.push(`원격 ${r.url}: 인증 헤더 입력 미지원`);
    if (usable.length > 1) {
        const choices = remoteChoices(usable);
        if (!opts.choice) return { kind: 'choices', name, choices: choices.map((c) => ({ name: c.name, description: c.remote.url })) };
        const hit = choices.find((c) => c.name === opts.choice);
        if (!hit) return { kind: 'choices', name, choices: choices.map((c) => ({ name: c.name, description: c.remote.url })) };
        return remoteManifest(`${name}-${hit.name}`, hit.remote, hit.name);
    }
    if (usable.length === 1 && !usable[0].hasHeaders) return remoteManifest(name, usable[0]);

    const found = await firstLaunchablePackage(json.packages, opts.packages, opts.repo, reasons, warnings);
    if (found) {
        const env: Record<string, string> = {};
        const userConfig: Record<string, unknown> = {};
        for (const e of found.pkg.env) {
            env[e.name] = `\${user_config.${e.name}}`;
            // 선택 환경변수는 비워 두면 보내지 않는다
            userConfig[e.name] = { title: e.name, ...(e.description ? { description: e.description } : {}), sensitive: e.secret, required: e.required };
        }
        return build(name, { ...found.launch, ...(Object.keys(env).length > 0 ? { env } : {}) }, userConfig);
    }
    if (usable.length === 1) return remoteManifest(name, usable[0]);
    return { kind: 'unsupported', reason: reasons.join('; ') || '설치할 수 있는 remotes·packages 선언이 없음' };
}
