/**
 * 제품이 함께 싣는 스킬 — `addons/builtin/skill-runtime/skills/<폴더>/` 의 SKILL.md 와 딸린 파일(scripts·references).
 *
 * 부팅 때 시스템 스킬로 DB 에 맞춰 넣는다(본문은 agent_skills, 딸린 파일은 skill_assets). 어느 에이전트에도 배정하지 않아
 * 모든 대화에 실리지 않고, 카탈로그에서 고르거나 작업 목표가 `goal_words` 에 맞을 때 안내로 알려 모델이 `load_skill` 로 부른다.
 * 새 스킬은 폴더를 더하면 된다 — 이 모듈을 고치지 않는다.
 *
 * @module addons/skill-runtime/bundled-skills
 */
import * as fs from 'fs';
import * as yaml from 'js-yaml';
import * as path from 'path';
import { builtinAddonDir } from '../../addon-host/builtin-registry';
import { modelInvocationOf, type ModelInvocation } from '../../config/skill-compat';
import { isModelInvocationDisabled } from './model-invocation';
import { createLogger } from '../../utils/logger';
import type { SkillAssetRepository } from './data/skill-asset-repository';
import type { SkillRepository } from './data/skill-repository';
import { getBundledSkillBlock } from './prompts';

const logger = createLogger('BundledSkills');

const SKILL_FILE = 'SKILL.md';
const ID_PREFIX = 'system-skill-';
const FRONTMATTER = /^---\r?\n([\s\S]*?)\r?\n---\r?\n([\s\S]*)$/;

export interface BundledSkill {
    id: string;
    name: string;
    description: string;
    category: string;
    content: string;
    /**
     * 작업 목표에 **묶음마다** 낱말이 하나씩 있으면 먼저 부르라고 알린다. 비면 카탈로그에서만 고른다.
     * 스킬의 `triggers` 와 다른 항목이다 — 그것은 낱말 하나만 맞으면 되고, 설치된 스킬이 이미 쓰고 있어 뜻을 바꾸지 않는다.
     */
    goalWords: string[][];
    /** 머리말의 `disable-model-invocation` — 참이면 모델이 스스로 보거나 읽지 못한다 */
    modelInvocation: ModelInvocation;
    /** SKILL.md 를 뺀 딸린 파일 — 스킬 폴더 기준 경로 */
    files: Array<{ relPath: string; content: Buffer }>;
}

/** 점 파일과 파이썬 캐시는 싣지 않는다 */
const skipped = (name: string): boolean => name.startsWith('.') || name === '__pycache__';

function filesUnder(root: string, dir = ''): string[] {
    return fs.readdirSync(path.join(root, dir), { withFileTypes: true })
        .filter((e) => !skipped(e.name))
        .flatMap((e) => (e.isDirectory() ? filesUnder(root, path.posix.join(dir, e.name)) : [path.posix.join(dir, e.name)]))
        .sort();
}

function readGoalWords(value: unknown, root: string): string[][] {
    const groups = (value ?? []) as unknown[];
    if (!Array.isArray(groups) || !groups.every((g) => Array.isArray(g) && g.length > 0 && g.every((w) => typeof w === 'string' && w.trim()))) {
        throw new Error(`${path.join(root, SKILL_FILE)} 의 goal_words 는 낱말 묶음의 목록이어야 합니다`);
    }
    return groups as string[][];
}

/** 로마자 낱말은 낱말의 첫머리에서만 맞춘다(slides·pptx 는 맞고 landslide 는 아니다) */
function hasWord(text: string, word: string): boolean {
    const escaped = word.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    return new RegExp(/^[a-z]/i.test(word) ? `(?<![\\p{Script=Latin}\\d])${escaped}` : escaped, 'u').test(text.toLowerCase());
}

const matchesGoal = (skill: BundledSkill, goal: string): boolean =>
    skill.goalWords.length > 0 && skill.goalWords.every((group) => group.some((word) => hasWord(goal, word)));

/** 스킬 폴더 하나 — 이름·설명이 없으면 throw(함께 싣는 파일이라 고쳐서 내보내야 한다) */
export function readBundledSkill(root: string): BundledSkill {
    const [, head = '{}', body = ''] = FRONTMATTER.exec(fs.readFileSync(path.join(root, SKILL_FILE), 'utf8')) ?? [];
    const frontmatter = (yaml.load(head) ?? {}) as Record<string, unknown>;
    const { name, description, category } = frontmatter;
    if (typeof name !== 'string' || !name.trim() || typeof description !== 'string' || !description.trim()) {
        throw new Error(`${path.join(root, SKILL_FILE)} 에 name·description 이 없습니다`);
    }
    return {
        id: `${ID_PREFIX}${path.basename(root)}`,
        name: name.trim(),
        description: description.trim(),
        category: typeof category === 'string' ? category : 'general',
        content: body.trim(),
        goalWords: readGoalWords(frontmatter.goal_words, root),
        modelInvocation: modelInvocationOf(frontmatter),
        files: filesUnder(root).filter((f) => f !== SKILL_FILE).map((relPath) => ({ relPath, content: fs.readFileSync(path.join(root, relPath)) })),
    };
}

let loaded: BundledSkill[] | null = null;

/** 함께 싣는 스킬 전부 — 처음 부를 때 한 번 읽는다. 읽지 못한 폴더는 빼고 알린다. */
export function bundledSkills(): readonly BundledSkill[] {
    if (loaded) return loaded;
    const root = path.join(builtinAddonDir('skill-runtime'), 'skills');
    const found = fs.existsSync(root) ? fs.readdirSync(root, { withFileTypes: true }) : [];
    loaded = found.filter((e) => e.isDirectory() && !skipped(e.name)).sort((a, b) => a.name.localeCompare(b.name)).flatMap((e) => {
        try {
            return [readBundledSkill(path.join(root, e.name))];
        } catch (err) {
            logger.error(`함께 싣는 스킬을 읽지 못했습니다: ${e.name}`, err);
            return [];
        }
    });
    return loaded;
}

/** 시스템 스킬로 맞춰 넣는다(멱등) — 하나가 실패해도 나머지는 넣는다. 넣은 수와 실패한 수를 돌려준다. */
export async function seedBundledSkills(
    repo: Pick<SkillRepository, 'upsertSystemSkill'>, assets: Pick<SkillAssetRepository, 'replaceAll'>, signal?: AbortSignal,
): Promise<{ seeded: number; failed: number }> {
    let seeded = 0;
    let failed = 0;
    for (const skill of bundledSkills()) {
        if (signal?.aborted) break;
        try {
            await repo.upsertSystemSkill(skill.id, {
                name: skill.name, description: skill.description, content: skill.content, category: skill.category, isPublic: true,
                sourcePath: `addons/builtin/skill-runtime/skills/${skill.id.slice(ID_PREFIX.length)}/${SKILL_FILE}`,
                manifestMeta: { modelInvocation: skill.modelInvocation },
            });
            await assets.replaceAll(skill.id, skill.files);
            seeded++;
        } catch (err) {
            logger.error(`함께 싣는 스킬 시딩 실패: ${skill.id}`, err);
            failed++;
        }
    }
    return { seeded, failed };
}

/**
 * 작업 목표에 맞는 함께 싣는 스킬의 안내('' 이면 없음). 이 사용자가 `load_skill` 로 실제로 부를 수 있는 것만 알린다 —
 * 보관했거나 시딩에 실패했거나 모델이 스스로 부를 수 없는 스킬을 부르라고 하면 헛된 턴이 된다.
 */
export async function buildBundledSkillBlock(
    goal: string, findByNames: (names: string[]) => Promise<ReadonlyArray<{ name: string; manifestMeta?: Record<string, unknown> }>>,
): Promise<string> {
    const wanted = bundledSkills().filter((s) => matchesGoal(s, goal));
    if (wanted.length === 0) return '';
    try {
        const usable = new Set((await findByNames(wanted.map((s) => s.name))).filter((s) => !isModelInvocationDisabled(s.manifestMeta)).map((s) => s.name.toLowerCase()));
        const matched = wanted.filter((s) => usable.has(s.name.toLowerCase()));
        if (matched.length === 0) return '';
        logger.info(`목표에 맞는 스킬 안내: ${matched.map((s) => s.name).join(', ')}`);
        return getBundledSkillBlock(matched);
    } catch (e) {
        logger.warn(`목표에 맞는 스킬을 찾지 못했습니다: ${e instanceof Error ? e.message : String(e)}`);
        return '';
    }
}
