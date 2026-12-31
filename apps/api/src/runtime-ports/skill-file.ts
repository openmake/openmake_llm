/**
 * 저장된 스킬 → `SKILL.md` 글 — 파일 내려받기와 마켓플레이스 게시가 함께 쓴다.
 * 이 서버의 설치(`install/skill-content`)가 다시 읽을 수 있고, 다시 설치해도 저장된 호환 필드가 남는다.
 *
 * @module runtime-ports/skill-file
 */
import yaml from 'js-yaml';
import { parseManifestTriggers, readMetaTriggers } from '../agents/manifest-triggers';
import { parseSkillFile } from '../agents/manifest-validator';
import { SCHEMA_LIMITS } from '../config/http-data-limits';
import { KNOWN_FOREIGN_FRONTMATTER_KEYS, isModelInvocationDisabled } from '../config/skill-compat';
import { SkillManifestFrontmatterSchema } from '../schemas/skill-manifest.schema';
import type { ExportSkill } from './component-stores';

const { NAME_MAX, CATEGORY_MAX } = SCHEMA_LIMITS.skillManifest;
const TAGS_MAX = 20;
/** 옮기지 않는 필드 — 훅은 여는 쪽에서 저절로 실행될 수 있는데, 이 서버의 화면에는 보이지 않는다 */
const LEFT_OUT = new Set(['hooks']);

const dump = (value: unknown): string => yaml.dump(value, { lineWidth: -1, noRefs: true }).trimEnd();

/** 목록 항목 하나 — YAML 로 읽어도, 적용 상황을 읽는 정규식(`parseManifestTriggers`, 따옴표를 풀지 않고 벗기기만 한다)으로 읽어도 같은 글이 되는 꼴 */
function listItem(item: string): string {
    const same = (written: string): boolean => {
        try {
            return (yaml.load(`- ${written}`) as unknown[])[0] === item && parseManifestTriggers(`triggers:\n  - ${written}\n`)[0] === item;
        } catch { return false; }
    };
    return [dump([item]).slice(2), `'${item}'`, `"${item}"`].find(same) ?? `'${item.replaceAll("'", '’')}'`;
}

/** 글만 든 목록은 항목마다 한 줄로 쓴다 — 줄바꿈과 보이지 않는 제어 문자는 공백이 된다 */
function field(key: string, value: unknown): string {
    if (!Array.isArray(value) || !value.every((v): v is string => typeof v === 'string')) return dump({ [key]: value });
    const items = value.map((v) => v.replace(/[\p{Cc}\p{Cs}\u2028\u2029\uFEFF\uFFFE\uFFFF]+/gu, ' ').trim()).filter(Boolean);
    return items.length > 0 ? `${key}:\n${items.map((v) => `  - ${listItem(v)}`).join('\n')}` : `${key}: []`;
}

export function frontmatter(obj: Record<string, unknown>): string {
    return `---\n${Object.entries(obj).filter(([, v]) => v !== undefined).map(([k, v]) => field(k, v)).join('\n')}\n---\n`;
}

/** 스킬 머리말인가 — 아는 필드가 하나라도 있는 `키: 값` 이어야 한다. 목록·날짜·"주의: …" 같은 글은 본문이다 */
function isFrontmatter(parsed: unknown): boolean {
    return typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)
        && Object.keys(parsed).some((k) => k === 'triggers' || Object.hasOwn(SkillManifestFrontmatterSchema.shape, k) || Object.hasOwn(KNOWN_FOREIGN_FRONTMATTER_KEYS, k));
}

/** 맨 앞에 붙은 설치 안내를 뗀다 — 줄 끝이 CRLF 로 바뀌었어도, 안내뿐이어도. 본문 가운데의 같은 글은 인용이다 */
function withoutNote(text: string, note: unknown): string {
    if (typeof note !== 'string' || note === '') return text;
    for (const written of [note, note.replace(/\r?\n/g, '\r\n')]) {
        const rest = text.slice(written.length);
        if (text.startsWith(written) && /^(?:$|\r?\n\r?\n)/.test(rest)) return rest.trim();
    }
    return text;
}

/**
 * 저장된 본문에서 파일에 쓸 본문 — 앞에 붙은 설치 안내와 남아 있던 옛 머리말을 뗀다. 머리말이 이중이 되면 읽는 쪽이 첫 것만 본다.
 * 먼저 다듬어, 판단하는 글과 쓰는 글이 같다. 머리말은 설치가 머리말로 읽는 것(`parseSkillFile`)만 뗀다.
 */
function bodyOf(content: string, note: unknown): string {
    const body = withoutNote(content.trim(), note);
    try {
        const old = parseSkillFile(body);
        return isFrontmatter(old.frontmatter) ? old.prompt_md : body;
    } catch { return body; }
}

/** 원본 머리말 가운데 뜻을 아는 것만. 이름도 모르는 필드는 무엇이 들었는지 알 수 없어 옮기지 않는다 */
function upstreamFields(meta: Record<string, unknown>): Record<string, unknown> {
    const upstream = (meta.compat as { upstreamFrontmatter?: Record<string, unknown> } | null | undefined)?.upstreamFrontmatter ?? {};
    return Object.fromEntries(Object.entries(upstream).filter(([k, v]) => Object.hasOwn(KNOWN_FOREIGN_FRONTMATTER_KEYS, k) && !LEFT_OUT.has(k) && v !== undefined));
}

/** @param stored 본문에 붙인 안내를 찾을 저장된 기록 — `manifest_meta` 에서 일부를 뺀 채 부르는 곳이 따로 준다. 파일에는 싣지 않는다 */
export function skillFile(
    s: Pick<ExportSkill, 'name' | 'description' | 'content' | 'category' | 'manifest_meta' | 'version' | 'tool_bindings'>,
    stored: Record<string, unknown> | null | undefined = s.manifest_meta,
): string {
    const meta = s.manifest_meta ?? {};
    const { 'disable-model-invocation': _stored, ...upstream } = upstreamFields(meta);
    const triggers = readMetaTriggers(meta);
    const tags = Array.isArray(meta.tags) ? meta.tags.filter((t): t is string => typeof t === 'string').slice(0, TAGS_MAX) : [];
    const note = (stored?.compat as { note?: unknown } | null | undefined)?.note;
    return frontmatter({
        name: s.name.slice(0, NAME_MAX),
        description: (s.description ?? '').trim() || s.name,
        category: (s.category || 'general').slice(0, CATEGORY_MAX),
        version: SkillManifestFrontmatterSchema.shape.version.catch('1.0.0').parse(s.version ?? undefined),
        ...upstream,
        ...(tags.length > 0 ? { tags } : {}),
        ...(triggers.length > 0 ? { triggers } : {}),
        ...(s.tool_bindings.length > 0 ? { tool_bindings: s.tool_bindings.map((b) => ({ tool_name: b.toolName, mode: b.mode, ...(b.argsSchema ? { args_schema: b.argsSchema } : {}) })) } : {}),
        ...(isModelInvocationDisabled(meta) ? { 'disable-model-invocation': true } : {}),
    }) + '\n' + bodyOf(s.content, note) + '\n';
}
