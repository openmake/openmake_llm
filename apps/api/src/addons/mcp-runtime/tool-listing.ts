/**
 * MCP 서버 도구 목록 → 모델이 읽을 글 (2027-01-02).
 *
 * 전체 스키마가 상한(MCP_TOOL_LISTING.MAX_CHARS)에 들어가면 그대로 싣고, 넘으면 모든 도구가 보이도록 한 줄씩 줄인다
 * (이름·인자·첫 줄 설명 → 필수 인자만 → 이름만). 뒤쪽 도구가 통째로 사라지거나 필수 인자가 안 보이는 일이 없게 한다.
 * 셸 규칙에 걸리는 인자가 있으면 막는 글자를 맨 앞에 알린다(같은 상한 안).
 * 한 도구의 전체 스키마는 `tool`, 많은 도구에서 찾기는 `query` 로 다시 조회한다.
 *
 * 서버가 쓴 글(이름·설명)은 믿을 수 없는 입력이다 — 줄인 목록에는 한 줄 데이터로 다듬어 싣는다(server-text).
 *
 * @module addons/mcp-runtime/tool-listing
 */
import { MCP_TOOL_LISTING, type ToolLineTier } from '../../config/mcp-tool-listing';
import { TOOL_ARG_SCAN_LIMITS } from '../../config/runtime-limits-tools';
import { SHELL_ARG_RULE } from '../../runtime-ports/tool-arg-rules';
import { firstLine, oneLine } from './server-text';
import { TOOL_LISTING_PROMPT as P } from './tool-listing-prompt';

/** 한 도구 — 원본 이름·설명·입력 스키마 */
export interface ListedTool {
    tool: string;
    description: string;
    inputSchema: unknown;
}

type Limits = { MAX_CHARS: number; NAME_MAX_CHARS: number; TIERS: readonly ToolLineTier[] };

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);

const requiredOf = (schema: unknown): string[] =>
    (isRecord(schema) && Array.isArray(schema.required) ? schema.required.filter((k): k is string => typeof k === 'string') : []);

/** 인자 하나의 타입 이름 — 스키마가 type 을 밝히지 않으면 any */
function typeName(prop: unknown): string {
    if (!isRecord(prop)) return 'any';
    const { type, items } = prop;
    if (type === 'array') return `${typeName(items)}[]`;
    if (typeof type === 'string') return type;
    if (Array.isArray(type)) return type.map((t) => typeName({ type: t, items })).join('|') || 'any';
    // 여러 모양을 받는 인자(Pydantic 의 Optional 등) — 모양마다의 타입을 잇는다
    const shapes = [prop.anyOf, prop.oneOf].find(Array.isArray);
    return shapes ? [...new Set(shapes.map(typeName))].join('|') || 'any' : 'any';
}

/** PURE: `이름(필수: 타입, 선택?: 타입)` — args 가 required 면 선택 인자는 `…` 하나로 줄인다 */
export function toolSignature(t: Pick<ListedTool, 'tool' | 'inputSchema'>, args: ToolLineTier['args'] = 'all', nameMax: number = MCP_TOOL_LISTING.NAME_MAX_CHARS): string {
    const name = (s: string): string => oneLine(s, nameMax) ?? '';
    const props = isRecord(t.inputSchema) && isRecord(t.inputSchema.properties) ? t.inputSchema.properties : {};
    const required = requiredOf(t.inputSchema);
    const optional = Object.keys(props).filter((k) => !required.includes(k));
    const parts = required.map((k) => `${name(k)}: ${name(typeName(props[k]))}`);
    if (args === 'all') parts.push(...optional.map((k) => `${name(k)}?: ${name(typeName(props[k]))}`));
    else if (optional.length > 0) parts.push('…');
    return `${name(t.tool)}(${parts.join(', ')})`;
}

/** PURE: 스키마가 요구하지만 호출 인자에 없는 것을 알리는 글 — 없으면 null. 이름은 서버가 쓴 글이라 한 줄 데이터로 다듬고 길이를 막는다 */
export function missingArgsHint(t: ListedTool, args: Record<string, unknown>, limits: Limits = MCP_TOOL_LISTING): string | null {
    const missing = requiredOf(t.inputSchema).filter((k) => args[k] === undefined)
        .map((k) => oneLine(k, limits.NAME_MAX_CHARS)).filter((k): k is string => k !== null);
    if (missing.length === 0) return null;
    const fits = (s: string): boolean => s.length <= MCP_TOOL_LISTING.HINT_MAX_CHARS;
    const hints = (['all', 'required'] as const).map((a) => P.missingArgs(missing, toolSignature(t, a, limits.NAME_MAX_CHARS)));
    return hints.find(fits) ?? hints[1].slice(0, MCP_TOOL_LISTING.HINT_MAX_CHARS);
}

const aboutOf = (t: ListedTool): string => (typeof t.description === 'string' ? t.description : '');
const wordsOf = (s: string): string[] => s.toLowerCase().split(MCP_TOOL_LISTING.WORD_BREAK_RE).filter(Boolean);

/**
 * PURE: 찾는 말의 낱말이 많이 맞는 순(이름의 낱말과 같음 > 이름에 들어 있음 > 설명에 들어 있음, 같으면 원래 순서). 하나도 안 맞는 도구는 뺀다.
 * 한글 낱말은 끝 글자를 뗀 것도 본다 — 조사가 붙은 `프로세스를` 로 `프로세스` 를 찾는다.
 */
export function matchTools(tools: readonly ListedTool[], query: string): ListedTool[] {
    const words = [...new Set(wordsOf(query))];
    const score = (t: ListedTool): number => {
        const [name, text, nameWords] = [t.tool.toLowerCase(), aboutOf(t).toLowerCase(), wordsOf(t.tool)];
        const one = (w: string): number => (nameWords.includes(w) ? 3 : name.includes(w) ? 2 : text.includes(w) ? 1 : 0);
        return words.reduce((n, w) => n + (one(w) || (MCP_TOOL_LISTING.HANGUL_TAIL_RE.test(w) ? one(w.slice(0, -1)) : 0)), 0);
    };
    return tools.map((t) => ({ t, s: score(t) })).filter((x) => x.s > 0).sort((a, b) => b.s - a.s).map((x) => x.t);
}

/** 스키마에서 글을 받는 속성의 이름 — 안쪽 객체·배열까지. 검사와 같이 배열 원소는 부모 속성 이름으로 본다 */
function textArgNames(schema: unknown, name = '', depth = 0): string[] {
    if (!isRecord(schema) || depth > TOOL_ARG_SCAN_LIMITS.MAX_DEPTH) return [];
    const own = name && /\b(string|any)\b/.test(typeName(schema)) ? [name] : [];
    const props = isRecord(schema.properties) ? Object.entries(schema.properties) : [];
    const shapes = [schema.items, schema.anyOf, schema.oneOf].flat();
    return [...own, ...props.flatMap(([k, v]) => textArgNames(v, k, depth + 1)), ...shapes.flatMap((s) => textArgNames(s, name, depth + 1))];
}

/** PURE: 셸 규칙(tool-execution-guard)이 보는 인자를 가진 도구가 있으면 막는 글자를 미리 알리는 한 줄, 없으면 빈 글 */
function shellArgNotice(tools: readonly ListedTool[], nameMax: number): string {
    const rule = SHELL_ARG_RULE;
    if (!rule) return '';
    const names = new Set(tools.flatMap((t) => textArgNames(t.inputSchema)).filter((k) => rule.keyRe.test(k)).map((k) => oneLine(k, nameMax) ?? ''));
    return names.size > 0 ? `${P.shellArgs([...names].slice(0, MCP_TOOL_LISTING.SHELL_ARG_NAMES_MAX), rule.listed)}\n` : '';
}

/** PURE: 줄 목록을 상한까지 싣고, 넘치면 못 실은 수를 끝줄로 알린다 */
function fitLines(head: string, lines: readonly string[], server: string, max: number): string {
    const whole = [head, ...lines].join('\n');
    if (whole.length <= max) return whole;
    const tail = (shown: number): string => P.omitted(lines.length - shown, server);
    let [used, shown] = [head.length, 0];
    while (shown < lines.length && used + 1 + lines[shown].length + 1 + tail(shown + 1).length <= max) used += 1 + lines[shown++].length;
    return [head, ...lines.slice(0, shown), tail(shown)].join('\n').slice(0, max);
}

/** PURE: 서버의 도구 목록 글 — 늘 상한 안이다 */
export function formatToolListing(server: string, tools: readonly ListedTool[], query = '', limits: Limits = MCP_TOOL_LISTING): string {
    const q = oneLine(query, limits.NAME_MAX_CHARS) ?? '';
    const matched = q ? matchTools(tools, q) : [];
    const shown = matched.length > 0 ? matched : tools;
    const note = !q ? '' : `${matched.length > 0 ? P.matched(q, matched.length, tools.length) : P.noMatch(q)}\n`;

    const notice = shellArgNotice(shown, limits.NAME_MAX_CHARS);
    const full = `${note}${notice}${P.full(server)}\n${JSON.stringify(shown, null, 2)}`;
    if (full.length <= limits.MAX_CHARS) return full;

    const head = `${note}${notice}${P.compact(server, tools.length)}`;
    for (const tier of limits.TIERS) {
        const lines = shown.map((t) => {
            const about = tier.descriptionChars > 0 ? firstLine(t.description, tier.descriptionChars) : null;
            return `- ${toolSignature(t, tier.args, limits.NAME_MAX_CHARS)}${about ? ` — ${about}` : ''}`;
        });
        const text = [head, ...lines].join('\n');
        if (text.length <= limits.MAX_CHARS) return text;
    }
    return fitLines(head, shown.map((t) => `- ${oneLine(t.tool, limits.NAME_MAX_CHARS) ?? ''}`), server, limits.MAX_CHARS);
}

/** PURE: 한 도구의 전체 스키마·설명 — 넘치면 설명부터 줄인다(스키마를 먼저 실어 뒤가 잘려도 인자는 남는다) */
export function formatToolDetail(server: string, t: ListedTool, limits: Limits = MCP_TOOL_LISTING): string {
    const head = `${shellArgNotice([t], limits.NAME_MAX_CHARS)}${P.full(server)}\n`;
    const render = (description: string): string => head + JSON.stringify({ tool: t.tool, inputSchema: t.inputSchema, description }, null, 2);
    const description = aboutOf(t);
    const whole = render(description);
    if (whole.length <= limits.MAX_CHARS) return whole;
    const room = limits.MAX_CHARS - render('').length;
    // 이스케이프(줄바꿈·따옴표)로 늘어나는 만큼은 반씩 줄여 맞춘다
    for (let n = Math.min(room, description.length); n > 0; n = Math.floor(n / 2)) {
        const text = render(`${description.slice(0, n)}…`);
        if (text.length <= limits.MAX_CHARS) return text;
    }
    // 스키마만으로도 넘치면 인자 요약을 앞에 둔다 — 뒤가 잘려도 필수 인자는 보인다
    return `${head}${toolSignature(t)}\n${JSON.stringify(t.inputSchema)}`.slice(0, limits.MAX_CHARS);
}
