/**
 * MCP 실행 명령 읽기 — 순수 함수. 아무것도 실행하지 않는다.
 *
 * 실행 이미지에 있는 실행기는 npx·uvx 뿐이라, 같은 뜻의 다른 실행기(bunx·pnpm dlx·uv tool run…)는 그 둘로 옮기고
 * 나머지(docker·로컬 경로 등)는 사유를 돌려준다. 실행기 앞쪽 옵션은 설치 원본을 바꿀 수 있어 아는 것만 옮긴다.
 *
 * @module install/launch-command
 */
import { isIP } from 'net';
import { GENERIC_SERVER_NAMES } from '../config/extension-source';
import {
    GENERIC_HOST_LABELS, GENERIC_SERVER_NAME_NUMBER_RE, GENERIC_SERVER_NAME_TOKENS, SECOND_LEVEL_PUBLIC_SUFFIXES, SERVER_NAME_LIMITS,
} from '../config/install-server-name';
import {
    ADDRESS_LIMITS as L, LAUNCHER_ALIASES, LAUNCHER_FLAGS, MCP_ADD_BOOLEAN_FLAGS, MCP_ADD_COMMAND_RE, MCP_ADD_IGNORED_FLAGS,
    MCP_ADD_VALUE_FLAGS, REMOTE_BRIDGE_PACKAGES, SHELL_COMMAND_FLAG_RE, SHELL_WRAPPERS,
} from '../config/install-address';
import { isPinnedVersion, isSafePackageIdentifier } from '../utils/mcp-server-declaration';

export interface LaunchServer {
    command?: string;
    args?: string[];
    env?: Record<string, string>;
    url?: string;
    type?: string;
}

export interface LaunchPackage {
    registryType: 'npm' | 'pypi';
    identifier: string;
    /** 명령에 적힌 고정 버전. 생략·latest·다른 배포 태그면 null */
    version: string | null;
    /** latest 가 아닌 배포 태그(npm `next`·`beta`) */
    tag?: string;
}

export interface Token {
    value: string;
    /** 따옴표 밖(또는 큰따옴표 안)에 셸이 해석하는 문자가 있었다 */
    unsafe: boolean;
}

export type LaunchResult =
    | { ok: true; /** 이름이 없을 때 쓸 서버 이름 */ key: string; server: LaunchServer; package: LaunchPackage | null; warnings: string[] }
    | { ok: false; reason: string };

const SHELL_CHARS = /[;|&`$()<>]/;
const SHELL_REASON = '셸 문자(; | & ` $ ( ) < >)가 있는 명령은 설치할 수 없습니다. 접속 키 자리는 빼고 넣어 주세요(설치할 때 따로 입력합니다).';
const ENV_ASSIGN = /^([A-Za-z_][A-Za-z0-9_]*)=([\s\S]*)$/;
/** 값 전체가 채울 자리인 환경변수 — `$KEY`·`${KEY}`·`<your-key>` */
const ENV_HOLE = /^(?:\$\{?[A-Za-z_][A-Za-z0-9_]*\}?|<[^<>]*>)$/;

/** 한 줄을 셸처럼 나눈다(확장은 하지 않는다). 따옴표가 닫히지 않으면 null */
export function tokenizeCommand(line: string): Token[] | null {
    const out: Token[] = [];
    let value = '';
    let unsafe = false;
    let started = false;
    let quote: '"' | "'" | null = null;
    const push = () => {
        if (started) out.push({ value, unsafe });
        value = ''; unsafe = false; started = false;
    };
    for (let i = 0; i < line.length; i++) {
        const c = line[i];
        if (quote) {
            if (c === quote) quote = null;
            else if (quote === '"' && c === '\\' && /["\\$`]/.test(line[i + 1] ?? '')) value += line[++i];
            else { if (quote === '"' && (c === '$' || c === '`')) unsafe = true; value += c; }
        } else if (c === '"' || c === "'") { quote = c; started = true; }
        else if (/\s/.test(c)) push();
        else if (c === '#' && !started) break;
        else if (c === '\\' && i + 1 < line.length) { value += line[++i]; started = true; }
        else { if (SHELL_CHARS.test(c)) unsafe = true; value += c; started = true; }
    }
    if (quote) return null;
    push();
    return out;
}

/** 이어지는 줄(`\` 끝)을 합치고 프롬프트 표시를 뗀다 */
export function joinCommandLines(text: string): string[] {
    return text.replace(/\\\r?\n/g, ' ').split(/\r?\n/).map((l) => l.trim().replace(/^\$\s+/, '')).filter((l) => l !== '' && !l.startsWith('#'));
}

/** 서버 이름으로 쓸 짧은 값 */
export function serverKeyOf(raw: string): string {
    return raw.toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^[-_]+|[-_]+$/g, '').slice(0, L.MAX_NAME_CHARS);
}

/** 패키지 이름 → 서버 이름. 이름만으로 구분되지 않으면(@playwright/mcp) 스코프를 쓴다 */
export function serverKeyOfPackage(identifier: string): string {
    const [scope, base] = identifier.startsWith('@') ? identifier.slice(1).split('/') : [null, identifier];
    const short = base ?? identifier;
    return serverKeyOf(scope && GENERIC_SERVER_NAMES.has(short.toLowerCase()) ? scope : short);
}

/** 이름으로 쓰기에 너무 일반적인가 — 짧거나, `-`·`_` 로 나눈 조각이 모두 일반 낱말·번호다 */
function isGenericKey(key: string): boolean {
    return key.length < SERVER_NAME_LIMITS.MIN_CHARS
        || key.split(/[-_]+/).every((t) => t === '' || GENERIC_SERVER_NAME_TOKENS.has(t) || GENERIC_SERVER_NAME_NUMBER_RE.test(t));
}

/**
 * 서버가 밝힌 이름(initialize 응답의 serverInfo.name) → 서버 이름. 믿을 수 없는 입력이다 — 허용 글자로 바꾸고,
 * 남는 것이 없거나 너무 일반적이면(`mcp-server`·`fastmcp`) null 이라 다음 후보(주소)로 넘어간다.
 */
export function serverKeyOfServerInfo(raw: unknown): string | null {
    if (typeof raw !== 'string') return null;
    const key = serverKeyOf(raw);
    return isGenericKey(key) ? null : key;
}

/**
 * 호스트 → 등록 도메인의 이름 조각(`mcp.context7.com` → `context7`, `www.law.go.kr` → `law`). 국가 도메인 2단계 접미사는
 * 함께 떼고, 용도 조각(`www`·`mcp`·`api`)은 건너뛴다. IP 주소면 null.
 */
function hostLabel(hostname: string): string | null {
    const host = hostname.toLowerCase().replace(/^\[|\]$/g, '').replace(/\.$/, '');
    if (isIP(host) !== 0) return null;
    const labels = host.split('.').filter((l) => l !== '');
    if (labels.length < 2) return labels[0] ?? null;
    const suffix = labels.length > 2 && SECOND_LEVEL_PUBLIC_SUFFIXES.has(labels.slice(-2).join('.')) ? 2 : 1;
    const named = labels.slice(0, -suffix);
    return named.filter((l) => !GENERIC_HOST_LABELS.has(l)).pop() ?? named[named.length - 1];
}

/** 경로의 이름 단서 — 일반 낱말이 아닌 마지막 조각(`/v1/weather/mcp` → `weather`) */
function pathLabel(pathname: string): string | null {
    const keys = pathname.split('/').map((s) => {
        try { return serverKeyOf(decodeURIComponent(s)); } catch { return serverKeyOf(s); }
    });
    return keys.filter((k) => !isGenericKey(k)).pop() ?? null;
}

/**
 * 주소 → 서버 이름. 호스트의 등록 도메인 이름 조각, 그것이 없거나(IP 주소) 용도 조각뿐이면 경로의 이름 단서.
 * 둘 다 없으면 호스트 그대로(`203-0-113-7`) — 비지 않는다.
 */
export function serverKeyOfUrl(url: string): string {
    const u = new URL(url);
    const host = hostLabel(u.hostname);
    const usable = host !== null && !GENERIC_HOST_LABELS.has(host) ? host : null;
    return serverKeyOf(usable ?? pathLabel(u.pathname) ?? host ?? u.hostname);
}

/** 고정 버전 — npm 의 `1`·`1.2` 는 그때그때 다른 버전이 실행되는 범위다 */
const EXACT_VERSION: Record<'npx' | 'uvx', RegExp> = { npx: /^\d+\.\d+\.\d+/, uvx: /^\d/ };
const NPM_TAG = /^[a-z][a-z0-9-]*$/i;

/** 패키지 지정(`name@1.2.3`·`name==1.2.3`·`name[extra]`) → 레지스트리 패키지. git·경로·URL 과 지금 버전이 벗어날 수 있는 범위면 null */
export function parsePackageSpec(spec: string, launcher: 'npx' | 'uvx'): LaunchPackage | null {
    const registryType = launcher === 'npx' ? 'npm' : 'pypi';
    const m = launcher === 'npx'
        ? /^((?:@[^@/\s]+\/)?[^@/\s:]+)(?:@([^@/\s]+))?$/.exec(spec)
        : /^([A-Za-z0-9][A-Za-z0-9._-]*)(?:\[[A-Za-z0-9,._-]+\])?(?:(?:==|@)([^@/\s=]+)|>=?\s*[A-Za-z0-9.]+)?$/.exec(spec);
    if (!m) return null;
    const identifier = m[1];
    if (!isSafePackageIdentifier({ registryType, identifier })) return null;
    const wanted = m[2] ?? 'latest';
    if (wanted === 'latest') return { registryType, identifier, version: null };
    if (EXACT_VERSION[launcher].test(wanted) && isPinnedVersion(wanted)) return { registryType, identifier, version: wanted };
    return launcher === 'npx' && NPM_TAG.test(wanted) ? { registryType, identifier, version: null, tag: wanted } : null;
}

function baseName(command: string): string {
    return (command.split(/[\\/]/).pop() ?? command).replace(/\.(?:cmd|exe)$/i, '');
}

/** 감싼 명령(`cmd /c …` · `env A=B …` · `sh -c "…"`)을 벗긴다 — 안쪽이 명령 하나가 아니면 사유 */
function unwrapCommand(words: string[], env: Record<string, string>): { words: string[]; env: Record<string, string> } | string {
    const head = baseName(words[0] ?? '');
    if (head === 'cmd' && /^[/-]c$/i.test(words[1] ?? '')) return unwrapCommand(words.slice(2), env);
    if (head === 'env') {
        const at = words.findIndex((w, i) => i > 0 && !ENV_ASSIGN.test(w));
        const assigned = at < 0 ? [] : words.slice(1, at).map((w) => readEnvToken({ value: w, unsafe: false })!);
        return at < 0 ? { words: [], env } : unwrapCommand(words.slice(at), { ...env, ...Object.fromEntries(assigned.map((a) => [a.key, a.value])) });
    }
    if (SHELL_WRAPPERS.has(head) && words.length === 3 && SHELL_COMMAND_FLAG_RE.test(words[1])) {
        const inner = tokenizeCommand(words[2]);
        return !inner || inner.some((t) => t.unsafe) ? SHELL_REASON : unwrapCommand(['env', ...inner.map((t) => t.value)], env);
    }
    return { words, env };
}

/** 실행기가 있는 명령인가(감싼 것 포함) — 저장소 파일을 직접 실행하는 명령과 가른다 */
export function isLauncherCommand(command: string | undefined): boolean {
    const head = baseName(command ?? '');
    return head === 'npx' || head === 'uvx' || head === 'cmd' || head === 'env' || SHELL_WRAPPERS.has(head) || LAUNCHER_ALIASES.some((a) => a.match[0] === head);
}

/** 다른 실행기를 npx·uvx 로 — 옮길 수 없으면 null */
function toLauncher(words: string[]): { launcher: 'npx' | 'uvx'; rest: string[] } | null {
    const head = baseName(words[0] ?? '');
    if (head === 'npx' || head === 'uvx') return { launcher: head, rest: words.slice(1) };
    for (const a of LAUNCHER_ALIASES) {
        if (a.match[0] === head && a.match.slice(1).every((w, i) => words[i + 1] === w)) return { launcher: a.launcher, rest: words.slice(a.match.length) };
    }
    return null;
}

/** 원격 중계 패키지 → 그 주소로 바로 연결 */
function bridgedRemote(pkg: LaunchPackage | null, rest: string[]): string | null {
    if (!pkg || !REMOTE_BRIDGE_PACKAGES.has(pkg.identifier)) return null;
    return rest.find((a) => /^https:\/\//i.test(a) && URL.canParse(a)) ?? null;
}

/** 실행 명령(문자열 배열) → 이 환경에서 띄울 수 있는 서버 정의 */
export function normalizeLaunch(written: string[], writtenEnv: Record<string, string> = {}): LaunchResult {
    if (written.length > L.MAX_ARGS + 1 || written.some((w) => w.length > L.MAX_ARG_CHARS || /[\x00-\x1f]/.test(w))) {
        return { ok: false, reason: '실행 인자가 너무 길거나 제어 문자가 있습니다.' };
    }
    const unwrapped = unwrapCommand(written, writtenEnv);
    if (typeof unwrapped === 'string') return { ok: false, reason: unwrapped };
    const { words, env } = unwrapped;
    const found = toLauncher(words);
    if (!found) {
        return { ok: false, reason: `${baseName(words[0] ?? '') || '빈'} 명령은 이 환경에서 실행할 수 없습니다(npx·uvx 로 실행하는 서버만 가능).` };
    }
    const { launcher, rest } = found;
    const flags = LAUNCHER_FLAGS[launcher];
    const kept: string[] = [];
    let spec: string | null = null;
    let i = 0;
    for (; i < rest.length && rest[i].startsWith('-'); i++) {
        const [name, inline] = /^--[^=]+=/.test(rest[i]) ? [rest[i].slice(0, rest[i].indexOf('=')), rest[i].slice(rest[i].indexOf('=') + 1)] : [rest[i], null];
        if (flags.drop.has(name)) continue;
        if (!flags.value.has(name) && !flags.dropValue.has(name)) return { ok: false, reason: `${launcher} 의 ${name} 옵션은 옮길 수 없습니다.` };
        const value = inline ?? rest[++i];
        if (value === undefined) return { ok: false, reason: `${launcher} 의 ${name} 옵션에 값이 없습니다.` };
        if (flags.dropValue.has(name)) continue;
        if (name === '--from' || name === '--package' || (launcher === 'npx' && name === '-p')) {
            if (spec !== null) return { ok: false, reason: `${launcher} 에 패키지가 여럿이라 버전을 고정할 수 없습니다.` };
            spec = value;
        }
        if (name === '--with' && !value.split(',').every((extra) => parsePackageSpec(extra, launcher)?.version)) {
            return { ok: false, reason: 'uvx 가 함께 받는 패키지(--with)의 버전이 고정돼 있지 않습니다.' };
        }
        kept.push(name, value);
    }
    const tail = rest.slice(i);
    if (tail.length === 0) return { ok: false, reason: `${launcher} 뒤에 실행할 패키지가 없습니다.` };
    const pkg = parsePackageSpec(spec ?? tail[0], launcher);
    const remote = bridgedRemote(pkg, tail.slice(1));
    if (remote) {
        return {
            ok: true, key: serverKeyOfUrl(remote), package: null, server: { url: remote, type: 'http' },
            warnings: [`MCP_REMOTE_DIRECT: ${pkg!.identifier} 중계 대신 ${new URL(remote).host} 에 바로 연결합니다(로그인은 이 앱에서 합니다)`],
        };
    }
    return {
        ok: true, key: pkg ? serverKeyOfPackage(pkg.identifier) : serverKeyOf(tail[0].split(/[/:]/).pop() ?? ''), package: pkg, warnings: [],
        server: { command: launcher, args: [...(launcher === 'npx' ? ['-y'] : []), ...kept, ...tail], ...(Object.keys(env).length > 0 ? { env } : {}) },
    };
}

/** 같은 패키지인가 — PyPI 는 대소문자와 `-`·`_`·`.` 를 구분하지 않는다 */
export function isSamePackage(a: Omit<LaunchPackage, 'version'>, b: Omit<LaunchPackage, 'version'>): boolean {
    const key = (p: Omit<LaunchPackage, 'version'>) => (p.registryType === 'pypi' ? p.identifier.toLowerCase().replace(/[-_.]+/g, '-') : p.identifier);
    return a.registryType === b.registryType && key(a) === key(b);
}

/** 선언의 패키지 자리를 고정 버전으로 바꾼 인자. 그 패키지를 찾을 수 없으면 null */
export function pinLaunchArgs(server: LaunchServer, pkg: LaunchPackage, version: string): string[] | null {
    const launcher = server.command === 'npx' || server.command === 'uvx' ? server.command : null;
    if (!launcher || !isPinnedVersion(version)) return null;
    const args = [...(server.args ?? [])];
    const at = args.findIndex((a) => { const p = parsePackageSpec(a, launcher); return p !== null && isSamePackage(p, pkg); });
    if (at < 0) return null;
    const extra = launcher === 'uvx' ? /^[^[\]]*(\[[^\]]*\])/.exec(args[at])?.[1] ?? '' : '';
    args[at] = `${pkg.identifier}${extra}${launcher === 'npx' ? '@' : '=='}${version}`;
    return args;
}

/** 환경변수 한 항목 — 채울 자리(`$KEY`·`<key>`)는 `${KEY}` 로 남겨 설치 때 입력받는다 */
function readEnvToken(t: Token): { key: string; value: string } | null {
    const m = ENV_ASSIGN.exec(t.value);
    if (!m) return null;
    if (ENV_HOLE.test(m[2])) return { key: m[1], value: `\${${m[1]}}` };
    return t.unsafe ? null : { key: m[1], value: m[2].slice(0, L.MAX_ENV_VALUE_CHARS) };
}

/** 실행 명령 토큰 → 서버 정의(따옴표로 묶인 명령 한 덩어리도 받는다) */
export function launchFromTokens(tokens: Token[], env: Record<string, string> = {}): LaunchResult {
    if (tokens.some((t) => t.unsafe)) return { ok: false, reason: SHELL_REASON };
    if (tokens.length === 1 && /\s/.test(tokens[0].value)) {
        const inner = tokenizeCommand(tokens[0].value);
        if (!inner || inner.some((t) => t.unsafe)) return { ok: false, reason: SHELL_REASON };
        return normalizeLaunch(inner.map((t) => t.value), env);
    }
    return normalizeLaunch(tokens.map((t) => t.value), env);
}

/**
 * `<도구> mcp add [옵션] 이름 (주소 | -- 명령 …)` — 도구마다 옵션 자리가 달라 아는 옵션만 읽는다.
 * `add-json` 은 호출부(pasted-config)가 JSON 으로 읽는다.
 */
export function parseMcpAdd(tokens: Token[]): LaunchResult | null {
    if (!MCP_ADD_COMMAND_RE.test(tokens[0]?.value ?? '') || tokens[1]?.value !== 'mcp' || tokens[2]?.value !== 'add') return null;
    const rest = tokens.slice(3);
    const env: Record<string, string> = {};
    const ignored = new Set<string>();
    let name: string | null = null;
    let url: string | null = null;
    let transport: string | null = null;
    let command: Token[] | null = null;
    for (let i = 0; i < rest.length; i++) {
        const t = rest[i];
        if (t.value === '--') { command = rest.slice(i + 1); break; }
        if (t.value.startsWith('-')) {
            const eq = /^--[^=]+=/.test(t.value) ? t.value.indexOf('=') : -1;
            const flag = eq > 0 ? t.value.slice(0, eq) : t.value;
            if (MCP_ADD_IGNORED_FLAGS[flag]) ignored.add(MCP_ADD_IGNORED_FLAGS[flag]);
            if (MCP_ADD_BOOLEAN_FLAGS.has(flag)) continue;
            if (!MCP_ADD_VALUE_FLAGS.has(flag)) return { ok: false, reason: `${flag} 옵션을 읽을 수 없습니다.` };
            const value: Token | undefined = eq > 0 ? { value: t.value.slice(eq + 1), unsafe: t.unsafe } : rest[++i];
            if (!value) return { ok: false, reason: `${flag} 옵션에 값이 없습니다.` };
            if (flag === '-e' || flag === '--env') {
                const first = readEnvToken(value);
                if (!first) return { ok: false, reason: SHELL_REASON };
                env[first.key] = first.value;
                // `-e A=1 B=2` 처럼 값이 이어지는 꼴
                for (let next = rest[i + 1] && readEnvToken(rest[i + 1]); next; next = rest[i + 1] && readEnvToken(rest[i + 1])) { env[next.key] = next.value; i++; }
            } else if (flag === '--url') url = value.unsafe ? '' : value.value;
            else if (flag === '-t' || flag === '--transport' || flag === '--type') transport = value.value;
            continue;
        }
        if (name === null) { name = serverKeyOf(t.value); continue; }
        if (/^https?:\/\//i.test(t.value)) {
            if (t.unsafe) return { ok: false, reason: SHELL_REASON };
            url = t.value;
            continue;
        }
        command = rest.slice(i);
        break;
    }
    if (!name) return { ok: false, reason: '서버 이름이 없습니다.' };
    const warnings = ignored.size > 0 ? [`MCP_FIELDS_IGNORED: ${name}: ${[...ignored].join(', ')} — 지원하지 않아 옮기지 않습니다`] : [];
    if (url !== null) {
        if (!url) return { ok: false, reason: SHELL_REASON };
        return { ok: true, key: name, package: null, warnings, server: { url, type: transport === 'sse' ? 'sse' : 'http' } };
    }
    const launch = launchFromTokens(command?.[0]?.value === '--' ? command.slice(1) : command ?? [], env);
    if (!launch.ok) return launch;
    return { ok: true, key: name, server: launch.server, package: launch.package, warnings: [...warnings, ...launch.warnings] };
}
