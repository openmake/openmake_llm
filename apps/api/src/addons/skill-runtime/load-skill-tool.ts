/**
 * ============================================================
 * MCP Tool: load_skill — 스킬 자동 호출 (LLM self-select)
 * ============================================================
 *
 * 시스템이 이 도구의 설명에 active 스킬 카탈로그("## Skill Library")를 실으면(skill-catalog-tool), 모델이 질문과 관련된 스킬
 * 이름을 골라 부른다. 이름만 주면 본문을, `asset_paths` 를 함께 주면 그 스킬에 딸린 파일의 내용을 돌려준다 — 본문은 다시 싣지 않는다.
 * 한 번에 다 싣지 못한 것은 `offset` 으로 이어 본다.
 * 에이전트 작업에서는 딸린 파일을 작업 공간에도 놓아(어느 쪽을 부르든) 본문이 시키는 스크립트를 샌드박스에서 실행할 수 있다.
 *
 * 찾지 못하거나 실패해도 throw 하지 않고 안내 글을 돌려준다(채팅 흐름 무중단).
 *
 * @module addons/skill-runtime/load-skill-tool
 */
import type { MCPToolDefinition, MCPToolResult } from '../../tool-contract/types';
import type { UserContext } from '../../tool-contract/types';
import type { FoundSkill } from './skill-call-names';
import { INSTRUCTION_MAX_CHARS } from '../../config/runtime-limits';
import { createLogger } from '../../utils/logger';
import { matchAssetPath, notOpenedNote, refusedNote, sameNameNote, skillBodies, skillFiles } from './skill-load-text';
import { autoSelectFlags, recordSkillUsage, recordAutoSelect } from './skill-usage-log';
import { placeSkillFiles, type PlacedSkill } from './skill-workspace';
import { isModelInvocationDisabled } from './model-invocation';

const logger = createLogger('LoadSkillTool');

export const LOAD_SKILL_TOOL_NAME = 'load_skill';

interface LoadSkillArgs extends Record<string, unknown> {
    skill_names: string[];
    /** 스킬에 딸린 파일의 경로 — 주면 본문 대신 그 파일의 내용을 돌려준다 */
    asset_paths?: string[];
    /** 이어 볼 위치 — 앞 결과 끝에 적힌 숫자 */
    offset?: number;
}

const strings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);
const text = (t: string): MCPToolResult => ({ content: [{ type: 'text', text: t }] });
/** 모델은 숫자를 글자로 주기도 한다 */
const position = (v: unknown): number => Math.max(0, Math.trunc(Number(v ?? 0)) || 0);

/** 본문과, 이 사용자의 것도 시스템의 것도 아닌지 */
type LoadedSkill = FoundSkill & { shared: boolean };

async function assets(): Promise<import('./data/skill-asset-repository').SkillAssetRepository> {
    const { SkillAssetRepository } = await import('./data/skill-asset-repository');
    const { getPool } = await import('../../data/models/unified-database');
    return new SkillAssetRepository(getPool());
}

/** 작업 공간이 있으면 딸린 파일을 놓는다 — 남이 공개한 스킬의 파일은 놓지 않고, 이어 보는 호출에서는 이미 놓여 있다 */
async function place(skill: LoadedSkill, offset: number): Promise<PlacedSkill | null> {
    if (skill.shared || offset > 0) return null;
    return placeSkillFiles(skill, async () => {
        const repo = await assets();
        const stored = await repo.listPaths([skill.id]);
        const contents = await repo.readContents(stored.map((f) => f.id));
        return stored.flatMap((f) => { const content = contents.get(f.id); return content ? [{ path: f.rel_path, content }] : []; });
    });
}

/** 스킬들에 딸린 파일 중 부른 것 */
async function readFiles(skills: ReadonlyArray<LoadedSkill & { placed: PlacedSkill | null }>, wanted: readonly string[], offset: number, maxChars: number): Promise<string> {
    const repo = await assets();
    const stored = await repo.listPaths(skills.map((s) => s.id));
    const picks = new Map<string, { id: string; skill: string; path: string; shared: boolean }>();
    const missing: string[] = [];
    for (const w of wanted) {
        const hits = skills.flatMap((s) => {
            const own = stored.filter((f) => f.skill_id === s.id);
            const path = matchAssetPath(own.map((f) => f.rel_path), w);
            return own.filter((f) => f.rel_path === path).map((f) => ({ id: f.id, skill: s.name, path: f.rel_path, shared: s.shared }));
        });
        if (hits.length === 0) missing.push(w);
        for (const h of hits) picks.set(h.id, h);
    }
    const contents = await repo.readContents([...picks.keys()]);
    return skillFiles(
        [...picks.values()].map((p) => ({ ...p, text: contents.get(p.id)?.toString('utf8') ?? '' })),
        missing, stored.map((f) => f.rel_path), maxChars, offset, skills.flatMap((s) => (s.placed ? [s.placed] : [])),
    );
}

export const loadSkillTool: MCPToolDefinition<LoadSkillArgs> = {
    returnsInstructions: true,
    tool: {
        name: LOAD_SKILL_TOOL_NAME,
        description:
            '스킬 라이브러리에서 현재 질문에 직접 관련된 전문 스킬을 불러온다. ' +
            '사용 가능한 스킬은 이 설명 하단의 "## Skill Library" 카탈로그에 있다. ' +
            '질문과 직접 관련된 스킬이 있을 때만 그 정확한 이름을 skill_names 에 넣어 호출하라. ' +
            '가장 관련된 1~3개만 고르고, 관련 스킬이 없으면 이 도구를 호출하지 마라. ' +
            '스킬 본문이 `references/...` · `scripts/...` 같은 딸린 파일을 가리키고 그 내용이 필요하면 ' +
            '그 스킬 이름과 함께 asset_paths 에 경로를 넣어 다시 호출하라(본문 없이 파일 내용만 온다).',
        inputSchema: {
            type: 'object',
            properties: {
                skill_names: {
                    type: 'array',
                    items: { type: 'string' },
                    description: '불러올 스킬 이름들 — Skill Library 카탈로그의 정확한 이름. 가장 관련된 1~3개만.',
                },
                asset_paths: {
                    type: 'array',
                    items: { type: 'string' },
                    description: '열어 볼 딸린 파일의 경로 (예: "references/rules.md"). 스킬 본문에 목록이 안내된 경우에만 사용.',
                },
                offset: { type: 'integer', description: '길어서 끊긴 본문·파일을 이어 볼 위치 — 앞 결과 끝에 적힌 숫자. 하나만 부를 때 쓴다.' },
            },
            required: ['skill_names'],
        },
    },
    handler: async (args, context?: UserContext): Promise<MCPToolResult> => {
        const names = strings(args.skill_names);
        if (names.length === 0) return text('불러올 스킬 이름이 없습니다.');
        const userId = context?.userId !== undefined ? String(context.userId) : undefined;
        const startedAt = Date.now();
        try {
            const { getSkillManager } = await import('./skill-manager');
            const matched = (await getSkillManager().findSkillsByNames(names, userId))
                .map((s): LoadedSkill => ({ ...s, shared: !!s.createdBy && s.createdBy !== userId }));
            // 맞춘 뒤에 막는다 — 먼저 숨기면 같은 이름의 다른 스킬이 대신 열린다. 사용자가 이 턴에 `/이름` 으로 부른 스킬은 연다(딸린 파일을 읽어야 한다)
            const closed = (s: LoadedSkill): boolean => isModelInvocationDisabled(s.manifestMeta) && !context?.userInvokedIds?.includes(s.id);
            const refused = await Promise.all(matched.filter(closed).map(async (s) => ({ ...s, command: await getSkillManager().commandOf(s, userId) })));
            const skills = matched.filter((s) => !closed(s));
            const limit = Math.max(1, autoSelectFlags().topK);
            const tried = names.slice(0, limit);
            const untried = names.slice(limit);
            const called = new Set(matched.flatMap((s) => s.calledAs));
            const missing = notOpenedNote(tried.filter((n) => n.trim() && !called.has(n)), untried, limit);
            if (skills.length === 0) {
                if (refused.length > 0) return text(`${refusedNote(refused)}${missing}`.trim());
                recordAutoSelect({ event: 'miss', userId, requested: names.length, matched: 0 });
                return text(`요청한 스킬을 찾지 못했습니다: ${tried.join(', ')}${notOpenedNote([], untried, limit)}`);
            }
            const assetPaths = strings(args.asset_paths);
            const offset = position(args.offset);
            // 글에는 부르는 이름을 적는다 — 딸린 파일·이어 보기를 그 이름으로 다시 부른다(놓을 자리는 저장 이름과 id 로 정한다)
            const loaded = await Promise.all(skills.map(async (s) => ({ ...s, placed: await place(s, offset), name: s.callName ?? s.name })));
            const note = refusedNote(refused) + sameNameNote(skills) + missing;
            const room = INSTRUCTION_MAX_CHARS - note.length;
            const result = (assetPaths.length > 0 ? await readFiles(loaded, assetPaths, offset, room) : skillBodies(loaded, room, offset)) + note;
            logger.info(`load_skill: ${skills.map((s) => s.name).join(', ')}${assetPaths.length > 0 ? ` 파일 ${assetPaths.length}개` : ''} (user=${userId ?? 'guest'})`);
            recordAutoSelect({ event: 'called', userId, requested: names.length, matched: skills.length });
            recordSkillUsage(skills.map((s) => ({
                skillId: s.id, kind: 'load_skill' as const, userId, args: { names, assetPaths }, durationMs: Date.now() - startedAt,
            })));
            // 찾아서 불러온 스킬의 저장 이름 — 채팅 화면의 "스킬 활성화" 표시에 더해진다(모델에는 안 간다)
            return { ...text(result), activatedSkills: skills.map((s) => s.name) };
        } catch (e) {
            const msg = e instanceof Error ? e.message : String(e);
            logger.warn(`load_skill 실패: ${msg}`);
            return { ...text(`스킬 로드 실패: ${msg}`), isError: true };
        }
    },
};
