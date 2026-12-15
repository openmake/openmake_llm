/**
 * 확장 설치 — 스킬이 부르는 MCP 서버가 없을 때의 안내.
 *
 * 배경: Claude Code 마켓플레이스는 MCP 서버 하나를 여러 플러그인이 나눠 쓰는 구성이 흔하다(ruvnet/ruflo —
 * 서버 `ruflo` 는 `ruflo-core` 에만 정의돼 있고 46개 플러그인이 `mcp__ruflo__*` 도구를 부른다). 서버 없는
 * 플러그인만 설치하면 스킬은 들어오지만 도구 호출이 실패한다 — 설치는 그대로 두고 리포트에 안내만 붙인다
 * (자동 설치는 사용자가 고르지 않은 플러그인을 들이므로 하지 않는다).
 *
 * 판정은 런타임 별칭 해석(add-on mcp-runtime `resolveToolNameAlias`)과 같은 규칙이다 — 서버 이름(충돌 접미사 제외)을
 * 정규화해 키와 같거나 `_<키>` 로 끝나면 충족.
 *
 * 순서: ① 이 플러그인이 정의한 서버면(일반 표기 `<키>`·플러그인 표기 `plugin_<플러그인>_<키>`) 그 사실과 사유를 말한다 —
 * 막혔으면 막힌 사유, 고르지 않았으면 고르지 않았다고(2026-12-15 context-mode: 서버가 바로 이 플러그인에 있는데 "제공하는 확장을
 * 먼저 설치하세요" 라고 안내했다). ② 아니면 같은 저장소의 다른 플러그인에서 그 키를 정의한 MCP 정의 파일을 찾아 알려 준다 —
 * 에이전트별 설정 폴더(`.codex-plugin` 등)의 정의는 그 폴더를 담은 플러그인의 것이고, 그것이 이 플러그인이면 권하지 않는다.
 * 같은 서버의 두 표기는 한 번만 센다. 실패는 전부 조용히 건너뛴다(fail-open — 안내가 설치를 막지 않는다).
 *
 * @module agents/git-ingest/mcp-dependency-hint
 */
import { MCP_TOOL_ALIAS_PATTERN, PLUGIN_AGENT_CONFIG_DIR_RE } from '../../config/skill-compat';
import { EXTENSION_INGEST } from '../../config/constants';

/** 제공 플러그인을 찾으려고 읽는 MCP 정의 파일 상한 — 거대 마켓플레이스에서 요청이 불어나지 않게 */
export const MCP_DEPENDENCY_PROVIDER_SCAN_MAX = 20;

const COLLISION_SUFFIX = /-[0-9a-f]{6}$/;
const PLUGIN_PREFIX = 'plugin_';
const norm = (s: string): string => s.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '');

/** PURE: 본문들이 부르는 MCP 서버 키(정규화) */
export function referencedMcpKeys(bodies: readonly string[]): string[] {
    const keys = new Set<string>();
    for (const b of bodies) for (const m of b.matchAll(MCP_TOOL_ALIAS_PATTERN)) { const k = norm(m[1]); if (k) keys.add(k); }
    return [...keys];
}

/**
 * PURE: 서버 이름 목록이 키를 충족하는가(런타임 별칭 해석과 같은 규칙). Claude Code 플러그인 표기
 * `plugin_<플러그인>_<서버 키>` 는 `<플러그인>_<키>` 와 같은 이름(종전) 또는 `_<서버 이름>` 으로 끝나는 이름(서버 키 이름)이 충족한다.
 */
export function serverSatisfiesKey(serverNames: readonly string[], key: string): boolean {
    const rest = key.startsWith(PLUGIN_PREFIX) ? key.slice(PLUGIN_PREFIX.length) : null;
    return serverNames.some((n) => [norm(n), norm(n.replace(COLLISION_SUFFIX, ''))].some((f) =>
        f === key || f.endsWith(`_${key}`) || (rest !== null && !!f && (f === rest || rest.endsWith(`_${f}`)))));
}

/** PURE: 디렉터리의 MCP 정의 키가 참조 키를 정의하는가 — 일반 표기(`<키>`)·플러그인 표기(`plugin_<디렉터리 구성 이름>_<키>`) */
export function providesKey(dir: string, serverKey: string, refKey: string): boolean {
    const k = norm(serverKey);
    if (k === refKey) return true;
    return dir.split('/').some((seg) => seg && refKey === `${PLUGIN_PREFIX}${norm(seg)}_${k}`);
}

/** PURE: MCP 정의 JSON 의 서버 키 — `{ mcpServers: {...} }` 와 최상위 맵 둘 다 */
export function mcpConfigServerKeys(raw: string): string[] {
    try {
        const obj = JSON.parse(raw) as Record<string, unknown>;
        const map = (obj && typeof obj.mcpServers === 'object' && obj.mcpServers) ? obj.mcpServers as Record<string, unknown> : obj;
        return map && typeof map === 'object' ? Object.keys(map).filter((k) => typeof map[k] === 'object') : [];
    } catch { return []; }
}

const isMcpConfig = (p: string): boolean => /(^|\/)\.?mcp\.json$/.test(p);

/** 에이전트별 설정 폴더(`.codex-plugin/mcp.json` 등) 안의 파일인가 */
const inAgentConfigDir = (path: string): boolean => {
    const parts = path.split('/');
    return parts.length > 1 && PLUGIN_AGENT_CONFIG_DIR_RE.test(parts[parts.length - 2]);
};

/** PURE: MCP 정의 파일이 속한 플러그인 폴더('' = 저장소 루트) — 에이전트별 설정 폴더 안이면 그 폴더를 담은 폴더 */
export function pluginDirOf(path: string): string {
    const parts = path.split('/').slice(0, -1);
    if (inAgentConfigDir(path)) parts.pop();
    return parts.join('/');
}

/** 이 플러그인이 정의한 MCP 서버(설치 계획의 구성요소) */
export interface OwnMcpServer {
    /** 원본 안 서버 키 */
    key: string;
    selected: boolean;
    /** 막힌 사유 */
    blocked?: { code: string; message: string };
}

/** PURE: 참조 키가 이 플러그인의 서버를 가리키는가 — 일반 표기·플러그인 표기(플러그인 이름 또는 폴더 이름) */
export function denotesOwnServer(refKey: string, server: Pick<OwnMcpServer, 'key'>, plugin: { name: string; dir: string }): boolean {
    const k = norm(server.key);
    if (!k) return false;
    return refKey === k || refKey === `${PLUGIN_PREFIX}${norm(plugin.name)}_${k}` || providesKey(plugin.dir, server.key, refKey);
}

/** 같은 서버의 두 표기를 하나로 — `plugin_<…>_<키>` 와 `<키>` 를 함께 부르면 `<키>` 로 센다 */
function canonicalKeys(keys: readonly string[]): Map<string, string> {
    const plain = keys.filter((k) => !k.startsWith(PLUGIN_PREFIX));
    return new Map(keys.map((k) => {
        if (!k.startsWith(PLUGIN_PREFIX)) return [k, k];
        const rest = k.slice(PLUGIN_PREFIX.length);
        return [k, plain.find((p) => rest.endsWith(`_${p}`)) ?? k];
    }));
}

/** 보여 줄 이름 — 일반 표기를 먼저 */
const shownName = (names: readonly string[]): string =>
    [...names].sort((a, b) => Number(norm(a).startsWith(PLUGIN_PREFIX)) - Number(norm(b).startsWith(PLUGIN_PREFIX)))[0];

export async function buildMcpDependencyHints(
    files: { entries: ReadonlyArray<{ path: string }>; root: string; read(path: string, maxBytes: number): Promise<string> },
    input: {
        bodies: readonly string[];
        serverNames: readonly string[];
        /** 이 플러그인 — 이름(매니페스트)과 정의한 서버 */
        plugin?: { name: string; servers: readonly OwnMcpServer[] };
    },
): Promise<string[]> {
    const { bodies } = input;
    const original = new Map<string, string>();
    for (const b of bodies) for (const m of b.matchAll(MCP_TOOL_ALIAS_PATTERN)) if (!original.has(norm(m[1]))) original.set(norm(m[1]), m[1]);
    const refs = [...original.keys()];
    if (refs.length === 0) return [];
    const plugin = input.plugin ? { ...input.plugin, dir: files.root.replace(/\/+$/, '') } : null;
    const ownOf = (key: string): OwnMcpServer | undefined => plugin?.servers.find((s) => denotesOwnServer(key, s, plugin));

    // 묶음: 이 플러그인의 서버를 가리키면 그 서버로, 아니면 표기를 하나로 맞춘 키로
    const canonical = canonicalKeys(refs);
    const groups = new Map<string, { keys: string[]; own?: OwnMcpServer }>();
    for (const key of refs) {
        const own = ownOf(key);
        const id = own ? `own:${own.key}` : `ref:${canonical.get(key)}`;
        const g = groups.get(id) ?? { keys: [], ...(own ? { own } : {}) };
        g.keys.push(key);
        groups.set(id, g);
    }
    const missing = [...groups.values()].filter((g) =>
        !(g.own?.selected && !g.own.blocked) && !g.keys.some((k) => serverSatisfiesKey(input.serverNames, k)));
    if (missing.length === 0) return [];

    // 제공 플러그인 — 이 플러그인 밖(같은 저장소)의 MCP 정의 파일에서 키를 찾는다
    const providers = new Map<string, string>();
    const wanted = missing.filter((g) => !g.own).flatMap((g) => g.keys);
    const here = plugin?.dir ?? files.root.replace(/\/+$/, '');
    // 이 플러그인 폴더나 그 위 폴더의 에이전트별 설정은 이 플러그인(또는 저장소 전체)을 다른 에이전트용으로 적은 것이다 — 제공자가 아니다
    const coversHere = (dir: string): boolean => dir === here || dir === '' || here.startsWith(`${dir}/`);
    const configs = files.entries.map((e) => e.path).filter((p) => isMcpConfig(p) && !(files.root && p.startsWith(files.root))
        && pluginDirOf(p) !== here && !(inAgentConfigDir(p) && coversHere(pluginDirOf(p))));
    for (const p of wanted.length > 0 ? configs.slice(0, MCP_DEPENDENCY_PROVIDER_SCAN_MAX) : []) {
        try {
            const raw = await files.read(p, EXTENSION_INGEST.markdownMaxBytes);
            const dir = pluginDirOf(p);
            for (const k of mcpConfigServerKeys(raw)) for (const m of wanted) if (!providers.has(m) && providesKey(dir, k, m)) providers.set(m, dir || '.');
        } catch { /* fail-open */ }
    }
    return missing.map((g) => {
        const name = g.own?.key ?? shownName(g.keys.map((k) => original.get(k) ?? k));
        if (g.own?.blocked) {
            return `MCP_SERVER_IN_PLUGIN_BLOCKED: 스킬이 부르는 MCP 서버 '${name}' 은(는) 이 플러그인에 들어 있지만 설치할 수 없습니다 — ${g.own.blocked.message}`;
        }
        if (g.own) {
            return `MCP_SERVER_IN_PLUGIN_UNSELECTED: 스킬이 부르는 MCP 서버 '${name}' 은(는) 이 플러그인에 들어 있지만 고르지 않았습니다 — 함께 설치해야 스킬이 그 도구를 쓸 수 있습니다`;
        }
        const provider = g.keys.map((k) => providers.get(k)).find((d) => d !== undefined);
        return provider
            ? `MCP_SERVER_MISSING: 스킬이 MCP 서버 '${name}' 의 도구를 부르지만 설치된 서버가 없습니다 — 같은 저장소의 '${provider}' 플러그인이 이 서버를 제공합니다(그 플러그인을 먼저 설치하세요)`
            : `MCP_SERVER_MISSING: 스킬이 MCP 서버 '${name}' 의 도구를 부르지만 설치된 서버가 없습니다 — 이 서버를 제공하는 확장을 먼저 설치하세요`;
    });
}
