/**
 * 설치 주소 해석 — 사용자가 넣은 한 덩어리(주소·패키지·명령·설정)를 설치 원본 하나로 바꾼다. 순수 함수.
 *
 * 추측하지 않는다: 브랜치 이름에 `/` 가 있을 수 있는 `/tree/…` 는 조각 그대로 넘기고(해석은 저장소를 본 뒤),
 * 알아볼 수 없으면 무엇을 넣어야 하는지 알려 준다. 주소 안의 계정·비밀번호는 결과에 남기지 않는다.
 *
 * @module install/address
 */
import { isArchiveUrl } from '../agents/git-ingest/archive-fetcher';
import { INTERNAL_BUNDLE_PREFIX, internalBundleId } from '../agents/git-ingest/internal-bundle-fetcher';
import { isLocalSourceUrl } from '../agents/git-ingest/local-directory-fetcher';
import { hasOciScheme, parseOciReference } from '../agents/git-ingest/oci-reference';
import { parseNamedInstallRef } from '../config/extension-named-install';
import { INSTALL_ADDRESS_MAX_CHARS } from '../config/install';
import {
    ADDRESS_LIMITS as L, ADDRESS_MESSAGES, CLIENT_LINK_HOSTS, CLIENT_LINK_SCHEME_RE, DIRECTORY_PAGE_HOSTS, FOREIGN_INSTALL_COMMANDS,
    GITHUB_RESERVED_OWNERS, KOREAN_PARTICLE_SUFFIX_RE, OTHER_GIT_HOSTS, REVERSE_DNS_ONLY_ROOTS, REVERSE_DNS_ROOTS, type AddressCode,
} from '../config/install-address';
import { parseGitUrl } from '../schemas/git-ingest.schema';
import { isPinnedVersion, isSafePackageIdentifier } from '../utils/mcp-server-declaration';
import { parsePackageSpec, serverKeyOfPackage } from './launch-command';
import { looksLikePastedConfig, parsePastedConfig, type PastedConfig } from './pasted-config';

export interface GitAddress {
    kind: 'git';
    owner: string;
    repo: string;
    /** 항상 https://github.com/owner/repo */
    url: string;
    ref: string | null;
    path: string | null;
    /** `/tree/…`·`/blob/…` 뒤의 조각 — 브랜치와 경로의 경계는 저장소를 봐야 안다 */
    tail: string[] | null;
}

export type InstallAddress =
    | GitAddress
    | { kind: 'archive' | 'internal' | 'local' | 'oci'; url: string }
    | { kind: 'named'; ref: string }
    | { kind: 'package'; registryType: 'npm' | 'pypi'; identifier: string; version: string | null }
    | { kind: 'remote'; url: string }
    | { kind: 'registry'; name: string }
    | { kind: 'config'; config: PastedConfig }
    | { kind: 'unsupported'; code: AddressCode; message: string };

const GITHUB_OWNER = /^[A-Za-z0-9][A-Za-z0-9_-]{0,99}$/;
const GITHUB_REPO = /^[A-Za-z0-9._-]{1,100}$/;
const GIT_REF = /^(?!-)(?!.*\.\.)[^\s~^:?*[\\]+$/;
const TREE_WORDS: ReadonlySet<string> = new Set(['tree', 'blob', 'raw', 'blame', 'edit']);

function unsupported(code: keyof typeof ADDRESS_MESSAGES): InstallAddress {
    return { kind: 'unsupported', code, message: ADDRESS_MESSAGES[code] };
}

function decode(segment: string): string {
    try { return decodeURIComponent(segment); } catch { return segment; }
}

/** 저장소 상대 경로 — 앞뒤 `/` 를 떼고, 밖으로 나가는 경로는 거절한다 */
function cleanPath(raw: string): string | null {
    const parts = decode(raw).split('/').filter((p) => p !== '');
    return parts.length === 0 || parts.some((p) => p === '.' || p === '..' || p.includes('\\')) ? null : parts.join('/');
}

function git(owner: string, rawRepo: string, opts: { ref?: string | null; path?: string | null; tail?: string[] | null } = {}): InstallAddress {
    // 저장소 이름은 ASCII 뿐이다 — 뒤에 붙은 글자는 주소가 아니다
    const [repoPart, atRef] = rawRepo.replace(/[^\x20-\x7e].*$/, '').split('@');
    const repo = repoPart.replace(/\.git$/i, '');
    const url = `https://github.com/${owner}/${repo}`;
    const parsed = parseGitUrl(url);
    if (!GITHUB_OWNER.test(owner) || !GITHUB_REPO.test(repo) || !parsed || parsed.owner !== owner || parsed.repo !== repo) return unsupported('GITHUB_REPO_REQUIRED');
    if (GITHUB_RESERVED_OWNERS.has(owner.toLowerCase())) return unsupported('GITHUB_REPO_REQUIRED');
    const ref = opts.ref ?? atRef ?? null;
    if (ref !== null && (ref.length > L.MAX_REF_CHARS || !GIT_REF.test(ref))) return unsupported('GIT_REF_INVALID');
    const tail = opts.tail && opts.tail.length > 0 ? opts.tail : null;
    if (tail && (tail.some((s) => s === '.' || s === '..' || s.includes('\\')) || tail.join('/').length > 1000)) return unsupported('GIT_REF_INVALID');
    return { kind: 'git', owner, repo, url, ref, path: opts.path ?? null, tail };
}

/** `#ref`·`#path:dir`·`#ref&path:dir`·`#subdirectory=dir` */
function parseFragment(fragment: string): { ref: string | null; path: string | null; bad: boolean } {
    let ref: string | null = null;
    let path: string | null = null;
    let bad = false;
    for (const piece of decode(fragment).split('&').filter((p) => p !== '')) {
        const m = /^(?:path:|subdirectory=)(.+)$/.exec(piece);
        if (m) { path = cleanPath(m[1]); bad ||= path === null; }
        else if (piece.startsWith('semver:')) bad = true;
        else ref = piece;
    }
    return { ref, path, bad };
}

function gitWithFragment(owner: string, repo: string, fragment: string, pathInUrl: string | null = null): InstallAddress {
    const f = parseFragment(fragment);
    return f.bad ? unsupported('GIT_REF_INVALID') : git(owner, repo, { ref: f.ref, path: f.path ?? pathInUrl });
}

function githubUrl(u: URL, explicitGit: boolean): InstallAddress {
    const [owner, repo, word, ...rest] = u.pathname.split('/').filter((s) => s !== '').flatMap((s) => decode(s).split('/'));
    if (!owner || !repo) return unsupported('GITHUB_REPO_REQUIRED');
    const fragment = u.hash.slice(1);
    // git+https://…/o/r@feature/x — 브랜치 이름에 `/` 가 있을 수 있다
    if (explicitGit && repo.includes('@') && word) return git(owner, repo.split('@')[0], { ref: [repo.split('@')[1], word, ...rest].join('/'), path: parseFragment(fragment).path });
    // 일반 주소의 `#…` 는 제목 위치다 — git 주소(.git·git+)에서만 브랜치로 읽는다
    if ((explicitGit || /\.git(?:@|$)/i.test(repo)) && !word) return gitWithFragment(owner, repo, fragment);
    if (word && TREE_WORDS.has(word)) return git(owner, repo, { tail: stripRefsPrefix(rest) });
    if (word === 'commit' && rest[0]) return git(owner, repo, { ref: rest[0] });
    if (word === 'releases' && rest[0] === 'tag' && rest[1]) return git(owner, repo, { ref: rest.slice(1).join('/') });
    if (word === 'releases' && rest[0] === 'download' && isArchiveUrl(u.href)) return archive(u);
    if (word === 'archive' && rest.length > 0) {
        return git(owner, repo, { ref: stripRefsPrefix(rest).join('/').replace(/\.(?:zip|tar\.gz|tgz)$/i, '') });
    }
    return git(owner, repo);
}

function stripRefsPrefix(parts: string[]): string[] {
    return parts[0] === 'refs' && (parts[1] === 'heads' || parts[1] === 'tags') ? parts.slice(2) : parts;
}

function withoutCredentials(u: URL): URL {
    const copy = new URL(u.href);
    copy.username = '';
    copy.password = '';
    copy.hash = '';
    return copy;
}

function archive(u: URL): InstallAddress {
    if (u.protocol !== 'https:') return unsupported('ARCHIVE_HTTPS_REQUIRED');
    return { kind: 'archive', url: withoutCredentials(u).href };
}

function npmPage(u: URL): InstallAddress {
    const m = /^\/package\/((?:@[^/]+\/)?[^/]+)(?:\/v\/([^/]+))?\/?$/.exec(decode(u.pathname));
    return m ? packageAddress('npm', m[1], m[2] ?? null) : unsupported('PACKAGE_INVALID');
}

function pypiPage(u: URL): InstallAddress {
    const m = /^\/project\/([^/]+)(?:\/([^/]+))?\/?$/.exec(decode(u.pathname));
    return m ? packageAddress('pypi', m[1], m[2] ?? null) : unsupported('PACKAGE_INVALID');
}

function packageAddress(registryType: 'npm' | 'pypi', identifier: string, rawVersion: string | null): InstallAddress {
    const version = rawVersion === null || rawVersion === 'latest' ? null : rawVersion;
    if (!isSafePackageIdentifier({ registryType, identifier })) return unsupported('PACKAGE_INVALID');
    if (version !== null && (!isPinnedVersion(version) || !/^\d/.test(version))) return unsupported('PACKAGE_INVALID');
    return { kind: 'package', registryType, identifier, version };
}

/** npm:@scope/name@1.2.3 · pypi:name==1.2.3 */
function schemePackage(token: string): InstallAddress | null {
    const npm = /^npm:(?:\/\/)?((?:@[^@/\s]+\/)?[^@/\s]+)(?:@(\S+))?$/i.exec(token) ?? /^((?:@[^@/\s]+\/)[^@/\s]+)(?:@(\S+))?$/.exec(token);
    if (npm) return packageAddress('npm', npm[1], npm[2] ?? null);
    const pypi = /^pypi:(?:\/\/)?([^=@\s]+)(?:(?:==|@)(\S+))?$/i.exec(token);
    if (pypi) return packageAddress('pypi', pypi[1], pypi[2] ?? null);
    return /^(?:npm|pypi):/i.test(token) ? unsupported('PACKAGE_INVALID') : null;
}

function webUrl(raw: string, explicitGit: boolean): InstallAddress {
    let u: URL;
    try { u = new URL(raw); } catch { return unsupported('ADDRESS_UNKNOWN'); }
    const host = u.hostname.toLowerCase().replace(/^www\./, '');
    if (host === 'github.com') return githubUrl(u, explicitGit);
    if (host === 'raw.githubusercontent.com') {
        const [owner, repo, ...rest] = u.pathname.split('/').filter((s) => s !== '').map(decode);
        return owner && repo && rest.length > 1 ? git(owner, repo, { tail: stripRefsPrefix(rest) }) : unsupported('GITHUB_REPO_REQUIRED');
    }
    if (host === 'codeload.github.com') {
        // /o/r/zip/refs/heads/main · /o/r/legacy.tar.gz/v1
        const [owner, repo, , ...rest] = u.pathname.split('/').filter((s) => s !== '').map(decode);
        return owner && repo ? git(owner, repo, rest.length > 0 ? { ref: stripRefsPrefix(rest).join('/') } : {}) : unsupported('GITHUB_REPO_REQUIRED');
    }
    if (host === 'gist.github.com') return unsupported('GIST_UNSUPPORTED');
    if (explicitGit || OTHER_GIT_HOSTS.has(host)) return unsupported('GIT_HOST_UNSUPPORTED');
    if (host === 'npmjs.com') return npmPage(u);
    if (host === 'pypi.org') return pypiPage(u);
    if (CLIENT_LINK_HOSTS.has(host)) return unsupported('CLIENT_LINK');
    if (DIRECTORY_PAGE_HOSTS.has(host)) return unsupported('DIRECTORY_PAGE');
    if (isArchiveUrl(u.href)) return archive(u);
    if (u.protocol !== 'https:') return unsupported('REMOTE_HTTPS_REQUIRED');
    // 원문으로 본다 — URL 정규화가 {…} 를 %7B 로 바꿔 빈 자리를 못 알아본다
    if (/[{}<>]/.test(raw) || /%(?:7B|7D|3C|3E)/i.test(raw)) return unsupported('REMOTE_URL_TEMPLATE');
    return { kind: 'remote', url: withoutCredentials(u).href };
}

/** git 주소 꼴(git+https·git+ssh·ssh·git@host:) → 공통 https 주소. 아니면 null */
function gitStyle(token: string): InstallAddress | null {
    const scp = /^(?:ssh:\/\/)?git@([^:/\s]+)[:/]([^/\s]+)\/([^\s#]+?)(?:#(\S*))?$/.exec(token);
    if (scp) return scp[1].toLowerCase() === 'github.com' ? gitWithFragment(scp[2], scp[3], scp[4] ?? '') : unsupported('GIT_HOST_UNSUPPORTED');
    const m = /^(?:git\+(?:https?|ssh)|git|ssh):\/\/(.+)$/i.exec(token);
    return m ? webUrl(`https://${m[1]}`, true) : null;
}

/** github:o/r · gh:o/r/dir#ref · o/r · o/r@ref · o/r#ref */
function shorthand(token: string): InstallAddress | null {
    const m = /^(github:|gh:)?([A-Za-z0-9_-]+)\/([A-Za-z0-9._@-]+)((?:\/[^\s#]+)?)(?:#(\S*))?$/i.exec(token);
    if (!m || (m[4] && !m[1])) return null;
    const inner = m[4] ? cleanPath(m[4]) : null;
    if (m[4] && inner === null) return unsupported('GIT_REF_INVALID');
    return gitWithFragment(m[2], m[3], m[5] ?? '', inner);
}

/** 스킴 없는 `host/path` 와 레지스트리 이름(역순 도메인/이름) */
function dottedName(token: string): InstallAddress | null {
    const m = /^((?:[A-Za-z0-9-]+\.)+[A-Za-z0-9-]+)\/(\S+)$/.exec(token);
    if (!m) return null;
    const labels = m[1].toLowerCase().split('.');
    // 역순 도메인(com.notion/mcp)은 첫 조각이 최상위 도메인이다. 양쪽 다면(ai.google.dev/…) 하위 도메인으로 쓰이지 않는 것만 이름으로 본다
    const reversed = REVERSE_DNS_ROOTS.has(labels[0]) && (!REVERSE_DNS_ROOTS.has(labels[labels.length - 1]) || REVERSE_DNS_ONLY_ROOTS.has(labels[0]));
    if (reversed && /^[A-Za-z0-9._-]+$/.test(m[2])) return { kind: 'registry', name: token };
    return webUrl(`https://${token}`, false);
}

function parseToken(token: string): InstallAddress {
    if (hasOciScheme(token)) {
        const ref = parseOciReference(token);
        return ref ? { kind: 'oci', url: ref.url } : unsupported('OCI_INVALID');
    }
    if (isLocalSourceUrl(token)) return { kind: 'local', url: token };
    if (token.startsWith(INTERNAL_BUNDLE_PREFIX)) {
        const id = internalBundleId(token);
        return id ? { kind: 'internal', url: `${INTERNAL_BUNDLE_PREFIX}${id}` } : unsupported('ADDRESS_UNKNOWN');
    }
    if (CLIENT_LINK_SCHEME_RE.test(token)) return unsupported('CLIENT_LINK');
    const asGit = gitStyle(token);
    if (asGit) return asGit;
    if (/^https?:\/\//i.test(token)) return webUrl(token, false);
    const asPackage = schemePackage(token);
    if (asPackage) return asPackage;
    const named = parseNamedInstallRef(token);
    if (named) return { kind: 'named', ref: `${named.plugin}@${named.marketplace}` };
    return shorthand(token) ?? dottedName(token) ?? unsupported('ADDRESS_UNKNOWN');
}

const WRAP_START: ReadonlySet<string> = new Set('<("\'`[');
const WRAP_END: ReadonlySet<string> = new Set('>)"\'`],.;:!?。');
/** 문장 안의 주소 — `<…>` 자리를 잘라 내면 다른 주소가 되므로 함께 읽고 뒤에서 판정한다 */
const URL_IN_TEXT = /(?:git\+https?|git\+ssh|https?|ssh|git|oci|local|internal):\/\/[^\s"'`]+/gi;

function stripEnd(text: string): string {
    let end = text.length;
    while (end > 0 && WRAP_END.has(text[end - 1])) end--;
    return text.slice(0, end);
}

/** 감싼 기호·문장 부호·붙은 조사를 뗀 주소 한 토큰 */
function trimToken(raw: string): string {
    const link = /^\[[^\]]*\]\(([^)\s]+)\)/.exec(raw);
    let bare = stripEnd(link ? link[1] : raw);
    while (bare && WRAP_START.has(bare[0])) bare = bare.slice(1);
    return stripEnd(bare.replace(KOREAN_PARTICLE_SUFFIX_RE, ''));
}

/** 문장 속 주소 — 하나로 정해질 때만 쓴다 */
function parseSentence(text: string): InstallAddress {
    const urls = [...new Set((text.match(URL_IN_TEXT) ?? []).map(trimToken))];
    if (urls.length === 1) return parseToken(urls[0]);
    if (urls.length > 1) return unsupported('ADDRESS_AMBIGUOUS');
    const tokens = text.split(/\s+/).map(trimToken).filter((t) => t !== '');
    if (tokens.length === 1) return parseToken(tokens[0]);
    const known = tokens.map(parseToken).filter((a) => a.kind !== 'unsupported');
    if (known.length === 1) return known[0];
    if (known.length > 1) return unsupported('ADDRESS_AMBIGUOUS');
    // 하나뿐인 이유(패키지 이름 오류 등)는 그대로 알린다
    const reasons = tokens.map(parseToken).filter((a) => a.kind === 'unsupported' && a.code !== 'ADDRESS_UNKNOWN');
    return reasons.length === 1 ? reasons[0] : unsupported('ADDRESS_UNKNOWN');
}

/** 다른 도구의 설치 명령(`npx skills add …`·`/plugin marketplace add …`) → 그 명령이 가리키는 원본 */
function foreignCommand(text: string): InstallAddress | null {
    const line = text.trim().replace(/^\$\s+/, '');
    if (line.includes('\n')) return null;
    for (const re of FOREIGN_INSTALL_COMMANDS) {
        const m = re.exec(line);
        if (!m) continue;
        const source = trimToken(m[1]);
        // 스킬 설치 도구의 `o/r@이름` 은 브랜치가 아니라 스킬 이름이다 — 저장소까지만 쓴다
        if (!/\s(?:skills|add-skill)(?:@|\s)/.test(m[0])) return parseToken(source);
        const found = parseToken(source.replace(/^([\w-]+\/[\w.-]+)@.*$/, '$1'));
        return found.kind === 'git' || found.kind === 'unsupported' ? found : unsupported('ADDRESS_UNKNOWN');
    }
    return null;
}

/** 따로 적은 것(이름·인자·환경변수)이 없는 실행 명령은 패키지 주소와 같다 — 패키지로 읽으면 설명의 접속 키와 새 버전을 알 수 있다 */
function barePackage(config: PastedConfig): InstallAddress | null {
    const [[key, server], ...others] = Object.entries(config.servers);
    const { command, args = [], env = {} } = server;
    if (others.length > 0 || (command !== 'npx' && command !== 'uvx') || Object.keys(env).length > 0) return null;
    const words = command === 'npx' ? args.filter((a) => a !== '-y') : args;
    const pkg = words.length === 1 ? parsePackageSpec(words[0], command) : null;
    return pkg && key === serverKeyOfPackage(pkg.identifier) ? packageAddress(pkg.registryType, pkg.identifier, pkg.version) : null;
}

/** 해석한 주소의 정식 표기 — 화면과 설치 기록에 남는 값(설정 원문은 남기지 않는다) */
export function describeAddress(a: InstallAddress): string {
    switch (a.kind) {
        case 'git': {
            const within = a.tail?.join('/') ?? [a.ref ?? (a.path ? 'HEAD' : null), a.path].filter((v) => v !== null).join('/');
            return within ? `${a.url}/tree/${within}` : a.url;
        }
        case 'package': return `${a.registryType}:${a.identifier}${a.version ? `@${a.version}` : ''}`;
        case 'named': return a.ref;
        case 'registry': return a.name;
        case 'config': return `config:${a.config.name}`;
        case 'unsupported': return '';
        default: return a.url;
    }
}

/** 이 주소를 읽을 때 닿는 곳 — 같은 저장소의 다른 폴더·버전은 같은 곳이다. 어디인지 알 수 없으면 적힌 글 그대로 */
export function addressPlace(input: string): string {
    const a = parseInstallAddress(input);
    switch (a.kind) {
        case 'git': return a.url.toLowerCase();
        case 'package': return `${a.registryType}:${a.identifier}`;
        case 'config': case 'unsupported': return input.trim();
        default: return describeAddress(a);
    }
}

export function parseInstallAddress(input: string): InstallAddress {
    const text = input.trim();
    if (!text) return unsupported('ADDRESS_EMPTY');
    if (text.length > INSTALL_ADDRESS_MAX_CHARS) return unsupported('ADDRESS_TOO_LONG');
    const foreign = foreignCommand(text);
    if (foreign) return foreign;
    if (looksLikePastedConfig(text)) {
        const parsed = parsePastedConfig(text);
        if (!parsed.ok) return { kind: 'unsupported', code: 'CONFIG_INVALID', message: parsed.reason };
        return barePackage(parsed.config) ?? { kind: 'config', config: parsed.config };
    }
    return parseSentence(text);
}
