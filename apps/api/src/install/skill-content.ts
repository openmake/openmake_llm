/**
 * SKILL.md 원문 → 검증된 매니페스트 + 설치 시 적응본. 도구 사용 규칙을 선언한 스킬만 그 사용자의 도구 목록을 본다.
 *
 * @module install/skill-content
 */
import { adaptSkillContent, type SkillCompatResult } from '../agents/git-ingest/skill-compat';
import { parseSkillFile, validateManifest, type ValidateResult } from '../agents/manifest-validator';
import { getToolRuntime } from '../runtime-ports/tool-runtime';

/** `skills/<dir>/SKILL.md` → `<dir>`, 루트 `SKILL.md` → fallback (repo 이름). 유도 불가면 undefined. */
function deriveSkillNameFromPath(path: string, fallback: string): string | undefined {
    const segments = path.split('/');
    const dir = segments.length >= 2 ? segments[segments.length - 2] : fallback;
    const normalized = dir.trim().toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
    return normalized || undefined;
}

/** 도구 사용 규칙은 실제로 있는 도구에만 걸 수 있다 */
async function availableTools(bindings: unknown, userId: string): Promise<Set<string>> {
    if (!Array.isArray(bindings) || bindings.length === 0) return new Set();
    return new Set((await getToolRuntime().listLLMTools({ userId })).map((t: { function: { name: string } }) => t.function.name));
}

/**
 * name 이 없으면 경로에서 유도하고 `warnings` 에 남긴다(Claude Code 와 같은 규칙). 검증 실패는 `MANIFEST_INVALID` 예외.
 * 외부 생태계 표현(도구명·인자 자리표시자)은 본문을 고치지 않고 앞에 안내를 붙인다 — 적응할 것이 없으면 원문 그대로다.
 */
export async function prepareSkillContent(
    content: string, path: string, repo: string, warnings: string[], userId: string,
): Promise<{ validation: Extract<ValidateResult, { ok: true }>; adapted: SkillCompatResult }> {
    const parsedFile = parseSkillFile(content);
    if (!parsedFile.frontmatter.name) {
        const derived = deriveSkillNameFromPath(path, repo);
        if (derived) {
            parsedFile.frontmatter.name = derived;
            warnings.push(`SKILL_NAME_DERIVED: frontmatter name 누락 → "${derived}" (경로에서 유도)`);
        }
    }
    const validation = await validateManifest(parsedFile, { availableToolNames: await availableTools(parsedFile.frontmatter.tool_bindings, userId) });
    if (!validation.ok) throw new Error(`MANIFEST_INVALID: ${validation.errors.join('; ')}`);
    const adapted = adaptSkillContent({ frontmatter: validation.raw_frontmatter, promptMd: validation.prompt_md });
    return { validation, adapted };
}
