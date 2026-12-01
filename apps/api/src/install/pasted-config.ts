/**
 * 붙여 넣은 MCP 설정 읽기 — 설정 JSON(Claude·Cursor·VS Code·opencode·Zed)과 실행 명령 한 줄. 순수 함수.
 *
 * 도구마다 다른 모양을 서버 목록 하나로 맞춘다. 값은 그대로 싣고(비밀 판정·암호화는 적용 단계),
 * 이 환경이 옮기지 않는 필드·띄울 수 없는 서버는 사유를 남기고 뺀다.
 *
 * @module install/pasted-config
 */
import { ADDRESS_LIMITS as L, COMMAND_START_RE } from '../config/install-address';
import { UNSUPPORTED_MCP_FIELDS } from '../config/skill-compat';
import { declObject } from '../utils/mcp-server-declaration';
import {
    joinCommandLines, launchFromTokens, normalizeLaunch, parseMcpAdd, serverKeyOf, serverKeyOfUrl, tokenizeCommand,
    type LaunchResult, type LaunchServer, type Token,
} from './launch-command';

export interface PastedConfig {
    /** 이 설정의 이름 — 서버 이름들로 만든다 */
    name: string;
    servers: Record<string, LaunchServer>;
    /** 'CODE: 메시지' */
    warnings: string[];
}

export type PastedConfigResult = { ok: true; config: PastedConfig } | { ok: false; reason: string };

/** 도구마다 다른 서버 목록 열쇠 */
const MAP_KEYS = ['mcpServers', 'servers', 'context_servers'] as const;

/** 주석·끝 쉼표를 허용하는 JSON. 바깥 중괄호가 빠진 조각(`"mcpServers": {…}`)도 읽는다. 실패하면 null */
export function parseLooseJson(text: string): Record<string, unknown> | null {
    let body = '';
    let inString = false;
    for (let i = 0; i < text.length; i++) {
        const c = text[i];
        if (inString) {
            body += c;
            if (c === '\\' && i + 1 < text.length) body += text[++i];
            else if (c === '"') inString = false;
        } else if (c === '"') { inString = true; body += c; }
        else if (c === '/' && text[i + 1] === '/') { while (i + 1 < text.length && text[i + 1] !== '\n') i++; }
        else if (c === '/' && text[i + 1] === '*') {
            const end = text.indexOf('*/', i + 2);
            i = end < 0 ? text.length : end + 1;
        } else if (c === ',') {
            // 닫는 괄호 바로 앞의 쉼표는 버린다
            const next = /^(?:\s|\/\/[^\n]*(?:\n|$)|\/\*[\s\S]*?\*\/)*/.exec(text.slice(i + 1, i + 1 + 2000))?.[0].length ?? 0;
            if (!/[}\]]/.test(text[i + 1 + next] ?? '')) body += c;
        } else body += c;
    }
    const trimmed = body.trim().replace(/,$/, '');
    for (const candidate of [trimmed, `{${trimmed}}`]) {
        try {
            const parsed = declObject(JSON.parse(candidate));
            if (parsed) return parsed;
        } catch { /* 다음 후보 */ }
    }
    return null;
}

/** 서버 정의로 보이는 객체인가 */
export function isServerEntry(v: unknown): v is Record<string, unknown> {
    const o = declObject(v);
    return !!o && (typeof o.command === 'string' || Array.isArray(o.command) || typeof declObject(o.command)?.path === 'string'
        || typeof o.url === 'string' || typeof o.serverUrl === 'string' || typeof o.httpUrl === 'string');
}

/** 설정 JSON 안의 서버 목록들 — 도구별 열쇠(mcpServers·servers·context_servers·mcp) */
export function findServerMaps(json: Record<string, unknown>): Array<Record<string, unknown>> {
    const out: Array<Record<string, unknown>> = [];
    const add = (v: unknown) => {
        const o = declObject(v);
        if (o && Object.values(o).some(isServerEntry)) out.push(o);
    };
    for (const key of MAP_KEYS) add(json[key]);
    const mcp = declObject(json.mcp);
    if (mcp) { add(mcp.servers); add(mcp); }
    return out;
}

function stringList(v: unknown): string[] {
    return Array.isArray(v) ? v.filter((x) => ['string', 'number', 'boolean'].includes(typeof x)).map(String) : [];
}

function readEnv(v: unknown): Record<string, string> {
    const env: Record<string, string> = {};
    for (const [k, raw] of Object.entries(declObject(v) ?? {}).slice(0, L.MAX_ENV)) {
        if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(k) || !['string', 'number', 'boolean'].includes(typeof raw)) continue;
        env[k] = String(raw).slice(0, L.MAX_ENV_VALUE_CHARS);
    }
    return env;
}

/** 서버 항목 하나 → 공통 모양 */
export function readServerEntry(entry: Record<string, unknown>): LaunchResult {
    const ignored = Object.entries(UNSUPPORTED_MCP_FIELDS).filter(([field]) => {
        const v = entry[field];
        return v !== undefined && v !== null && !(declObject(v) && Object.keys(v as object).length === 0);
    }).map(([, label]) => label);
    const warnings = ignored.length > 0 ? [`MCP_FIELDS_IGNORED: ${[...new Set(ignored)].join(', ')} — 지원하지 않아 옮기지 않습니다`] : [];
    const commandObject = declObject(entry.command);
    const head = Array.isArray(entry.command) ? stringList(entry.command)
        : commandObject ? [String(commandObject.path), ...stringList(commandObject.args)]
            : typeof entry.command === 'string' ? [entry.command] : [];
    if (head.length > 0 && head[0].trim() !== '') {
        const args = stringList(entry.args);
        const env = readEnv(entry.env ?? entry.environment ?? commandObject?.env);
        // "command": "npx -y pkg" 처럼 한 덩어리로 적은 설정
        const words = head.length === 1 && args.length === 0 && /\s/.test(head[0].trim()) ? null : [...head, ...args];
        const launch = words ? normalizeLaunch(words, env) : launchFromTokens([{ value: head[0].trim(), unsafe: false }], env);
        return launch.ok ? { ...launch, warnings: [...warnings, ...launch.warnings] } : launch;
    }
    const url = [entry.url, entry.serverUrl, entry.httpUrl].find((u): u is string => typeof u === 'string' && u.trim() !== '');
    if (!url) return { ok: false, reason: 'command 또는 url 이 없습니다.' };
    const type = String(entry.type ?? entry.transport ?? '').toLowerCase();
    return { ok: true, key: safeUrlKey(url.trim()), package: null, warnings, server: { url: url.trim(), type: type === 'sse' ? 'sse' : 'http' } };
}

function collect(entries: Array<[string, unknown]>): PastedConfigResult {
    const servers: Record<string, LaunchServer> = {};
    const warnings: string[] = [];
    const skipped: string[] = [];
    for (const [rawName, raw] of entries) {
        if (!isServerEntry(raw)) continue;
        const read = readServerEntry(raw);
        const label = serverKeyOf(rawName) || (read.ok ? read.key : '') || 'server';
        if (!read.ok) { skipped.push(`${label}: ${read.reason}`); continue; }
        let key = label;
        for (let n = 2; servers[key]; n++) key = `${label.slice(0, L.MAX_NAME_CHARS - 4)}-${n}`;
        if (Object.keys(servers).length >= L.MAX_SERVERS) { skipped.push(`${label}: 한 번에 ${L.MAX_SERVERS}개까지만 읽습니다`); continue; }
        servers[key] = read.server;
        warnings.push(...read.warnings.map((w) => w.replace(/^(MCP_FIELDS_IGNORED): /, `$1: ${key}: `)));
    }
    const names = Object.keys(servers);
    if (names.length === 0) {
        return { ok: false, reason: skipped.length > 0 ? skipped.join(' / ') : '설정에서 MCP 서버를 찾지 못했습니다(mcpServers·servers·mcp·context_servers).' };
    }
    if (skipped.length > 0) warnings.push(`MCP_ENTRIES_SKIPPED: ${skipped.join('; ')}`);
    return { ok: true, config: { name: serverKeyOf(names.join('-')), servers, warnings } };
}

function safeUrlKey(url: string): string {
    try { return serverKeyOfUrl(url); } catch { return ''; }
}

function readJson(text: string): PastedConfigResult {
    const json = parseLooseJson(text);
    if (!json) return { ok: false, reason: '설정 JSON 을 읽을 수 없습니다. 괄호와 쉼표를 확인해 주세요.' };
    const maps = findServerMaps(json);
    if (maps.length > 0) return collect(maps.flatMap((m) => Object.entries(m)));
    if (isServerEntry(json)) return collect([[typeof json.name === 'string' ? json.name : '', json]]);
    return collect(Object.entries(json));
}

/** `<도구> mcp add-json 이름 '{…}'` · `code --add-mcp '{…}'` */
function readJsonCommand(tokens: Token[]): PastedConfigResult | null {
    const words = tokens.map((t) => t.value);
    const isVsCode = words[0] === 'code' && words[1] === '--add-mcp';
    if (!isVsCode && !(words[1] === 'mcp' && words[2] === 'add-json')) return null;
    const positional = isVsCode ? words.slice(2) : words.slice(3).filter((w, i, all) => !/^(?:-s|--scope)$/.test(w) && !/^(?:-s|--scope)$/.test(all[i - 1] ?? ''));
    const body = positional.find((w) => w.trim().startsWith('{'));
    const json = body ? parseLooseJson(body) : null;
    if (!json || !isServerEntry(json)) return { ok: false, reason: '명령 안의 설정 JSON 을 읽을 수 없습니다.' };
    const name = isVsCode ? json.name : positional.find((w) => !w.trim().startsWith('{'));
    return collect([[typeof name === 'string' ? name : '', json]]);
}

function readCommand(text: string): PastedConfigResult {
    const lines = joinCommandLines(text);
    if (lines.length !== 1) return { ok: false, reason: '명령은 한 번에 하나만 넣어 주세요.' };
    const tokens = tokenizeCommand(lines[0]);
    if (!tokens || tokens.length === 0) return { ok: false, reason: '명령의 따옴표가 닫히지 않았습니다.' };
    const json = readJsonCommand(tokens);
    if (json) return json;
    const result = parseMcpAdd(tokens) ?? launchFromTokens(tokens);
    if (!result.ok) return result;
    const key = result.key || 'server';
    return { ok: true, config: { name: key, servers: { [key]: result.server }, warnings: result.warnings } };
}

/** 코드 블록으로 감싼 입력이면 안쪽만 */
function unfence(text: string): string {
    const m = /^```[\w+.-]*[ \t]*\r?\n([\s\S]*?)\r?\n?```$/.exec(text.trim());
    return (m ? m[1] : text).trim();
}

/** 설정 JSON 이나 실행 명령으로 보이는 입력인가(주소가 아니라) */
export function looksLikePastedConfig(text: string): boolean {
    const t = unfence(text);
    return t.startsWith('{') || /^"[^"\n]+"\s*:\s*\{/.test(t) || COMMAND_START_RE.test(t);
}

export function parsePastedConfig(text: string): PastedConfigResult {
    const t = unfence(text);
    return COMMAND_START_RE.test(t) ? readCommand(t) : readJson(t);
}
