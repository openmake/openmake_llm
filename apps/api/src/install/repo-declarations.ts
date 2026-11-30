/**
 * 저장소가 스스로 적은 실행 방법 — README 코드 블록의 MCP 설정, package.json, pyproject.toml. 순수 함수.
 *
 * 매니페스트·server.json 이 없는 저장소의 마지막 근거다. 여기서는 **적힌 것만 옮기고 고르지 않는다** —
 * 패키지가 정말 이 저장소의 것인지는 레지스트리가 적은 원본 저장소와 맞춰 본 뒤에(`sameRepository`) 쓴다.
 * README 의 맨 `npx …` 줄은 쓰지 않는다(설치 도구·점검 도구·하위 명령이 섞여 있다).
 *
 * @module install/repo-declarations
 */
import { ADDRESS_LIMITS as L, EXAMPLE_HOST_RE, MCP_SDK_DEPENDENCIES } from '../config/install-address';
import { declObject, declText, isFixedHttpsUrl, isSafePackageIdentifier } from '../utils/mcp-server-declaration';
import { joinCommandLines, parseMcpAdd, serverKeyOf, serverKeyOfPackage, tokenizeCommand, type LaunchPackage, type LaunchResult } from './launch-command';
import { findServerMaps, isServerEntry, parseLooseJson, readServerEntry } from './pasted-config';

export interface LaunchDeclaration {
    from: 'readme' | 'package.json' | 'pyproject';
    serverKey: string;
    server: { command: string; args: string[]; env?: Record<string, string> } | { url: string };
    /** 레지스트리 패키지 — 원격이면 null */
    registry: LaunchPackage | null;
}

export interface DeclarationInput {
    readme?: string | null;
    packageJson?: string | null;
    pyproject?: string | null;
    /** 'owner/repo' */
    repo: string;
}

const GITHUB_SLUG = /^(?:git\+)?(?:(?:https?|git|ssh):\/\/(?:[^@/\s]+@)?(?:www\.)?github\.com\/|git@github\.com:|github:)?([A-Za-z0-9_-]+)\/([A-Za-z0-9._-]+?)(?:\.git)?(?:[/?#].*)?$/i;

/** 레지스트리가 적은 원본 저장소가 이 저장소인가 */
export function sameRepository(repositoryUrl: string | null, repo: string): boolean {
    const m = GITHUB_SLUG.exec(repositoryUrl?.trim() ?? '');
    return !!m && `${m[1]}/${m[2]}`.toLowerCase() === repo.toLowerCase();
}

/** 코드 블록 본문. 언어 표시는 보지 않는다 — 저장소마다 달라(commandline 등) 내용으로 판정한다 */
function fencedBlocks(markdown: string): string[] {
    const blocks: string[] = [];
    let open: { fence: string; lines: string[] } | null = null;
    for (const line of markdown.slice(0, L.MAX_README_CHARS).split(/\r?\n/)) {
        const bare = line.replace(/^[ \t>]+/, '');
        const m = /^(`{3,}|~{3,})/.exec(bare);
        if (!open) {
            if (m) open = { fence: m[1], lines: [] };
        } else if (m && m[1][0] === open.fence[0] && m[1].length >= open.fence.length && bare.trim() === m[1]) {
            blocks.push(open.lines.join('\n'));
            open = null;
        } else open.lines.push(line.replace(/^[ \t]*>[ \t]?/, ''));
    }
    return blocks;
}

function usableUrl(url: string): boolean {
    if (!isFixedHttpsUrl(url) || /[<>$\s]/.test(url) || /%(?:7B|7D|3C|3E)/i.test(url)) return false;
    try { return !EXAMPLE_HOST_RE.test(new URL(url).hostname); } catch { return false; }
}

/** 읽은 서버 → 선언. 이 환경에서 띄울 수 없거나 출처를 확인할 길이 없으면 null */
function declare(from: LaunchDeclaration['from'], serverKey: string, read: LaunchResult): LaunchDeclaration | null {
    if (!read.ok) return null;
    const key = serverKey || read.key;
    if (!key) return null;
    if (read.server.url) return usableUrl(read.server.url) && read.server.type !== 'sse' ? { from, serverKey: key, server: { url: read.server.url }, registry: null } : null;
    if (!read.package || !read.server.command) return null;
    return {
        from, serverKey: key, registry: read.package,
        server: { command: read.server.command, args: read.server.args ?? [], ...(read.server.env ? { env: read.server.env } : {}) },
    };
}

function fromReadme(readme: string): LaunchDeclaration[] {
    const out: Array<LaunchDeclaration | null> = [];
    for (const block of fencedBlocks(readme)) {
        if (/"(?:command|url|serverUrl|httpUrl)"/.test(block)) {
            const json = parseLooseJson(block);
            const maps = json ? findServerMaps(json) : [];
            for (const map of maps) for (const [name, v] of Object.entries(map)) if (isServerEntry(v)) out.push(declare('readme', serverKeyOf(name), readServerEntry(v)));
            // 목록 열쇠 없이 적은 조각 — 주소만 있는 것은 API 예시일 수 있어 실행 명령이 있을 때만
            if (json && maps.length === 0) {
                const entries: Array<[string, unknown]> = isServerEntry(json) ? [[declText(json.name) ?? '', json]] : Object.entries(json);
                for (const [name, v] of entries) if (isServerEntry(v) && v.command !== undefined) out.push(declare('readme', serverKeyOf(name), readServerEntry(v)));
            }
        }
        if (/\bmcp\s+add\b/.test(block)) {
            for (const line of joinCommandLines(block)) {
                const tokens = tokenizeCommand(line);
                const added = tokens && parseMcpAdd(tokens);
                if (added) out.push(declare('readme', '', added));
            }
        }
    }
    return out.filter((d): d is LaunchDeclaration => d !== null);
}

function parseObject(text: string | null | undefined): Record<string, unknown> | null {
    if (!text) return null;
    try { return declObject(JSON.parse(text)); } catch { return null; }
}

function fromPackageJson(text: string | null | undefined): LaunchDeclaration[] {
    const json = parseObject(text);
    const name = declText(json?.name, 214);
    if (!json || !name || json.private === true || !isSafePackageIdentifier({ registryType: 'npm', identifier: name })) return [];
    const deps = ['dependencies', 'peerDependencies', 'devDependencies'].flatMap((k) => Object.keys(declObject(json[k]) ?? {}));
    if (!declText(json.mcpName) && !deps.some((d) => MCP_SDK_DEPENDENCIES.npm.includes(d))) return [];
    const bins = typeof json.bin === 'string' ? [name.split('/').pop() ?? name] : Object.keys(declObject(json.bin) ?? {});
    if (bins.length === 0) return [];
    // npx 는 실행 파일이 하나이거나 패키지 이름과 같은 것이 있을 때만 이름만으로 고를 수 있다
    const direct = bins.length === 1 || bins.includes(name.split('/').pop() ?? name);
    return [{
        from: 'package.json', serverKey: serverKeyOfPackage(name), registry: { registryType: 'npm', identifier: name, version: null },
        server: { command: 'npx', args: direct ? ['-y', name] : ['-y', '-p', name, bins[0]] },
    }];
}

/** TOML 에서 필요한 줄만 — `[표]` 안의 문자열 값·표의 열쇠·`dependencies` 배열 */
function readPyproject(text: string): { name: string | null; scripts: string[]; deps: string[] } {
    let section = '';
    let name: string | null = null;
    let inDeps = false;
    const scripts: string[] = [];
    const deps: string[] = [];
    for (const raw of text.slice(0, L.MAX_README_CHARS).split(/\r?\n/)) {
        const line = raw.trim();
        if (inDeps) {
            deps.push(...[...line.matchAll(/["']([^"']+)["']/g)].map((m) => m[1]));
            if (line.replace(/["'][^"']*["']/g, '').includes(']')) inDeps = false;
            continue;
        }
        const header = /^\[([^[\]]+)\]/.exec(line);
        if (header) { section = header[1].trim(); continue; }
        const kv = /^(?:"([^"]+)"|'([^']+)'|([A-Za-z0-9_.-]+))\s*=\s*(.*)$/.exec(line);
        if (!kv) continue;
        const key = kv[1] ?? kv[2] ?? kv[3];
        if ((section === 'project' || section === 'tool.poetry') && key === 'name') name ??= /^["']([^"']+)["']/.exec(kv[4])?.[1] ?? null;
        else if (section === 'project.scripts' || section === 'tool.poetry.scripts') scripts.push(key);
        else if (section === 'tool.poetry.dependencies') deps.push(key);
        else if (section === 'project' && key === 'dependencies') {
            deps.push(...[...kv[4].matchAll(/["']([^"']+)["']/g)].map((m) => m[1]));
            inDeps = !kv[4].replace(/["'][^"']*["']/g, '').includes(']');
        }
    }
    return { name, scripts, deps };
}

function fromPyproject(text: string | null | undefined): LaunchDeclaration[] {
    if (!text) return [];
    const { name, scripts, deps } = readPyproject(text);
    if (!name || scripts.length === 0 || !isSafePackageIdentifier({ registryType: 'pypi', identifier: name })) return [];
    if (!deps.some((d) => MCP_SDK_DEPENDENCIES.pypi.includes(d.split(/[[<>=~!;\s(]/)[0].toLowerCase()))) return [];
    const same = (a: string, b: string) => a.toLowerCase().replace(/_/g, '-') === b.toLowerCase().replace(/_/g, '-');
    const script = scripts.find((s) => same(s, name)) ?? scripts[0];
    return [{
        from: 'pyproject', serverKey: serverKeyOfPackage(name), registry: { registryType: 'pypi', identifier: name, version: null },
        server: { command: 'uvx', args: script === name ? [name] : ['--from', name, script] },
    }];
}

function dedupeKey(d: LaunchDeclaration): string {
    if (d.registry) return `${d.registry.registryType}:${d.registry.identifier.toLowerCase().replace(/[_.]/g, d.registry.registryType === 'pypi' ? '-' : '$&')}`;
    const u = new URL((d.server as { url: string }).url);
    return `url:${u.host}${u.pathname.replace(/\/+$/, '')}`;
}

/**
 * 같은 패키지·주소를 하나로 — 먼저 적힌 것을 통째로 쓴다(뒤의 변형에서 환경변수를 섞으면 선택 기능의 예시 값이 들어간다).
 * 주소만은 질의(?…)가 없는 것을 고른다 — 질의가 붙은 것은 기능을 줄인 변형이다.
 */
function merge(all: LaunchDeclaration[]): LaunchDeclaration[] {
    const byKey = new Map<string, LaunchDeclaration>();
    for (const d of all) {
        const key = dedupeKey(d);
        const prev = byKey.get(key);
        if (!prev) { byKey.set(key, d); continue; }
        if ('url' in prev.server && 'url' in d.server && new URL(prev.server.url).search && !new URL(d.server.url).search) {
            byKey.set(key, { ...prev, server: d.server });
        }
    }
    return [...byKey.values()].slice(0, L.MAX_DECLARATIONS);
}

export function extractLaunchDeclarations(input: DeclarationInput): LaunchDeclaration[] {
    return merge([
        ...fromReadme(input.readme ?? ''),
        ...fromPackageJson(input.packageJson),
        ...fromPyproject(input.pyproject),
    ]);
}
