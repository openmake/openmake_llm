/**
 * 저장된 스킬 → `SKILL.md` 글 — 파일 내려받기와 마켓플레이스 게시가 함께 쓴다.
 * 이 서버의 설치(`install/skill-content`)가 다시 읽을 수 있고, 다시 설치해도 저장된 호환 필드가 남는다.
 *
 * @module runtime-ports/skill-file
 */
import yaml from 'js-yaml';
import { readMetaTriggers } from '../agents/manifest-triggers';
import { SCHEMA_LIMITS } from '../config/http-data-limits';
import { KNOWN_FOREIGN_FRONTMATTER_KEYS, isModelInvocationDisabled } from '../config/skill-compat';
import type { ExportSkill } from './component-stores';

const { NAME_MAX, CATEGORY_MAX } = SCHEMA_LIMITS.skillManifest;
const TAGS_MAX = 20;
/** 옮기지 않는 필드 — 훅은 여는 쪽에서 저절로 실행될 수 있는데, 이 서버의 화면에는 보이지 않는다 */
const LEFT_OUT = new Set(['hooks']);

export function frontmatter(obj: Record<string, unknown>): string {
    return `---\n${yaml.dump(obj, { lineWidth: -1, noRefs: true }).trimEnd()}\n---\n`;
}

/** 본문 앞에 머리말이 남아 있으면 벗긴다 — 이중이 되면 읽는 쪽이 첫 것만 본다. 가로줄(`---`)로 시작하는 본문은 그대로 둔다 */
function stripFrontmatter(md: string): string {
    const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(md);
    if (!m) return md;
    try {
        const parsed = yaml.load(m[1]);
        return typeof parsed === 'object' && parsed !== null ? md.slice(m[0].length) : md;
    } catch { return md; }
}

/** 원본 머리말 가운데 뜻을 아는 것만. 이름도 모르는 필드는 무엇이 들었는지 알 수 없어 옮기지 않는다 */
function upstreamFields(meta: Record<string, unknown>): Record<string, unknown> {
    const upstream = (meta.compat as { upstreamFrontmatter?: Record<string, unknown> } | null | undefined)?.upstreamFrontmatter ?? {};
    return Object.fromEntries(Object.entries(upstream).filter(([k, v]) => Object.hasOwn(KNOWN_FOREIGN_FRONTMATTER_KEYS, k) && !LEFT_OUT.has(k) && v !== undefined));
}

export function skillFile(s: Pick<ExportSkill, 'name' | 'description' | 'content' | 'category' | 'manifest_meta'>): string {
    const meta = s.manifest_meta ?? {};
    const { 'disable-model-invocation': _stored, ...upstream } = upstreamFields(meta);
    const triggers = readMetaTriggers(meta);
    const tags = Array.isArray(meta.tags) ? meta.tags.filter((t): t is string => typeof t === 'string').slice(0, TAGS_MAX) : [];
    const note = (meta.compat as { note?: unknown } | null | undefined)?.note;
    // 설치 때 앞에 붙인 안내는 뺀다 — 다시 설치하면 새로 붙는다
    const body = typeof note === 'string' && note !== '' ? s.content.replace(`${note}\n\n`, () => '') : s.content;
    return frontmatter({
        name: s.name.slice(0, NAME_MAX),
        description: (s.description ?? '').trim() || s.name,
        category: (s.category || 'general').slice(0, CATEGORY_MAX),
        version: typeof meta.version === 'string' && /^\d+\.\d+\.\d+$/.test(meta.version) ? meta.version : '1.0.0',
        ...upstream,
        ...(tags.length > 0 ? { tags } : {}),
        ...(triggers.length > 0 ? { triggers } : {}),
        ...(isModelInvocationDisabled(meta) ? { 'disable-model-invocation': true } : {}),
    }) + '\n' + stripFrontmatter(body).trim() + '\n';
}
