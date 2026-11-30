/**
 * SKILL.md 원문 → 검증된 매니페스트 + 설치 시 적응본. DB·LLM·네트워크를 쓰지 않는다.
 *
 * @module install/skill-content
 */
import { adaptSkillContent, type SkillCompatResult } from '../agents/git-ingest/skill-compat';
import { parseSkillFile, validateManifest, type ValidateResult } from '../agents/manifest-validator';

/** `skills/<dir>/SKILL.md` → `<dir>`, 루트 `SKILL.md` → fallback (repo 이름). 유도 불가면 undefined. */
function deriveSkillNameFromPath(path: string, fallback: string): string | undefined {
    const segments = path.split('/');
    const dir = segments.length >= 2 ? segments[segments.length - 2] : fallback;
    const normalized = dir.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
    return normalized || undefined;
}

/**
 * name 이 없으면 경로에서 유도하고 `warnings` 에 남긴다(Claude Code 와 같은 규칙). 검증 실패는 `MANIFEST_INVALID` 예외.
 * 외부 생태계 표현(도구명·인자 자리표시자)은 본문을 고치지 않고 앞에 안내를 붙인다 — 적응할 것이 없으면 원문 그대로다.
 */
export async function prepareSkillContent(
    content: string, path: string, repo: string, warnings: string[],
): Promise<{ validation: Extract<ValidateResult, { ok: true }>; adapted: SkillCompatResult }> {
    const parsedFile = parseSkillFile(content);
    if (!parsedFile.frontmatter.name) {
        const derived = deriveSkillNameFromPath(path, repo);
        if (derived) {
            parsedFile.frontmatter.name = derived;
            warnings.push(`SKILL_NAME_DERIVED: frontmatter name 누락 → "${derived}" (경로에서 유도)`);
        }
    }
    const validation = await validateManifest(parsedFile, { availableToolNames: new Set() });
    if (!validation.ok) throw new Error(`MANIFEST_INVALID: ${validation.errors.join('; ')}`);
    const adapted = adaptSkillContent({ frontmatter: validation.raw_frontmatter, promptMd: validation.prompt_md });
    return { validation, adapted };
}
