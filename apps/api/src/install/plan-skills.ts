/**
 * 계획 — 스킬(SKILL.md·명령 변환분)과 딸린 파일.
 *
 * 검증·적응까지 끝낸 **저장할 본문**을 만든다: 딸린 파일 목록과 호환 안내가 본문 앞에 붙는다.
 * @module install/plan-skills
 */
import { createHash } from 'crypto';
import { isDeepStrictEqual } from 'util';
import { discoverMarkdownComponents, discoverSkillPaths, symlinkedSkillPaths } from '../agents/git-ingest/extension-discovery';
import { commandFileToSkillMarkdown } from '../agents/git-ingest/plugin-component-compat';
import { INSTALL_PLAN, UNVERSIONED } from '../config/install';
import { SKILL_ASSET_LIMITS } from '../config/skill-compat';
import { InstallError } from '../errors/install.error';
import { installedSkillFingerprint, type InstalledSkillRow, type SkillToolBinding } from '../runtime-ports/component-stores';
import { publicSourceUrl } from '../services/extensions/source-policy';
import { capListed, componentProblem, defaultSelected, keptNotes, mapConcurrent, readBody, toNotice, type PlanContext } from './plan-context';
import { assetContentType, assetFiles, assetIndexBlock, assetWarnings, isTextContent, selectAssets, type AssetPick, type AssetSkip } from './skill-assets';
import { prepareSkillContent } from './skill-content';
import type { InstallNotice, PlanAsset, PlanSkill } from './types';

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

interface SkillRef { path: string; fromCommand: boolean }

const componentId = (ref: SkillRef): string => `${ref.fromCommand ? 'command' : 'skill'}:${ref.path}`;

type PreparedSkill = Awaited<ReturnType<typeof prepareSkillContent>>;

/** 읽고 검증까지 끝난 스킬 — 딸린 파일은 아직 */
interface LoadedSkill extends SkillRef {
    id: string;
    parsed: PreparedSkill | null;
    notes: InstallNotice[];
    problem: InstallNotice | null;
    name: string;
}

function listSkills(ctx: PlanContext): SkillRef[] {
    const { files, manifest } = ctx.source;
    const symlinked = symlinkedSkillPaths(files.entries, files.root);
    if (symlinked.length > 0) ctx.warnings.push(`SKILL_SYMLINK_SKIPPED: git 심링크라 설치할 수 없습니다 — ${symlinked.join(', ')}`);
    const all: SkillRef[] = [
        ...discoverSkillPaths(files.entries, files.root, manifest.skillPaths).map((path) => ({ path, fromCommand: false })),
        ...discoverMarkdownComponents(files.entries, files.root, 'commands', manifest.commandPaths).map((path) => ({ path, fromCommand: true })),
    ];
    const max = INSTALL_PLAN.MAX_LISTED.skill;
    if (all.length > max) ctx.warnings.push(`SKILLS_TRUNCATED: 스킬·명령 ${all.length}개 중 ${max}개만 보여 줍니다`);
    return capListed(ctx, all, max, componentId);
}

/** 설치해도 그대로는 되지 않는 것만 알린다 — 도구 이름 대응처럼 저절로 처리되는 것은 설치 메타(compat)에만 남는다 */
function compatNotes({ adapted: { report, compat } }: PreparedSkill): InstallNotice[] {
    if (!compat) return [];
    const notes: InstallNotice[] = [];
    if (report.blockedReason) {
        notes.push({ code: 'SKILL_REQUIRED_TOOL_MISSING', message: report.blockedReason, detail: report.requiredMissing.join(', ') });
    }
    const missing = compat.toolMappings.filter((m) => !m.to && !report.requiredMissing.includes(m.from)).map((m) => m.from).join(', ');
    if (missing) notes.push({ code: 'SKILL_TOOL_MISSING', message: `이 환경에 없는 도구(${missing})를 쓰는 단계는 수행할 수 없습니다`, detail: missing });
    const limits = report.restrictions.map((r) => `${r.tool}(${r.args})`).join(', ');
    if (limits) notes.push({ code: 'SKILL_TOOL_LIMITS_NOT_ENFORCED', message: `도구 인자 제한(${limits})은 적용되지 않습니다 — 도구 권한은 이 환경의 설정을 따릅니다`, detail: limits });
    return notes;
}

/** 스킬 안에 적힌 MCP 서버는 띄우지 않는다 — 서버는 따로 확인하고 설치한다 */
function bundleNotes({ validation: { manifest } }: PreparedSkill): InstallNotice[] {
    const names = manifest.mcp_bundles.map((b) => b.server_name).join(', ');
    return names ? [{ code: 'SKILL_MCP_BUNDLES_IGNORED', message: `스킬에 적힌 MCP 서버(${names})는 연결하지 않습니다 — 필요하면 따로 설치하세요`, detail: names }] : [];
}

async function loadSkill(ctx: PlanContext, ref: SkillRef): Promise<LoadedSkill> {
    const base = { ...ref, id: componentId(ref) };
    const fallbackName = ref.fromCommand
        ? ref.path.split('/').pop()!.replace(/\.md$/i, '')
        : ref.path.split('/').slice(-2, -1)[0] ?? ctx.source.repo;
    try {
        const raw = await readBody(ctx, ref.path);
        const content = ref.fromCommand ? commandFileToSkillMarkdown(ref.path, raw).content : raw;
        const warnings: string[] = [];
        const parsed = await prepareSkillContent(content, ref.path, ctx.source.repo, warnings, ctx.userId);
        return { ...base, parsed, notes: [...warnings.map(toNotice), ...compatNotes(parsed), ...bundleNotes(parsed)], problem: null, name: parsed.validation.manifest.name };
    } catch (e) {
        return { ...base, parsed: null, notes: [], problem: componentProblem(e), name: fallbackName };
    }
}

/** 담기로 한 파일의 내용 — 담을 수 없으면 그 이유 */
async function readAsset(ctx: PlanContext, { path, relPath }: AssetPick): Promise<PlanAsset | AssetSkip> {
    try {
        const content = await ctx.source.files.read(path, SKILL_ASSET_LIMITS.maxAssetBytes);
        return isTextContent(content) ? { relPath, contentType: assetContentType(relPath), content } : { code: 'ASSET_BINARY_SKIPPED', relPath };
    } catch (e) {
        // 원본 전체를 읽지 못한 오류면 여기서 다시 던진다
        componentProblem(e);
        return { code: 'ASSET_FAILED', relPath };
    }
}

const isSkip = (file: PlanAsset | AssetSkip): file is AssetSkip => 'code' in file;

/** 담을 파일을 먼저 정하고(크기는 트리에 있다) 한 번에 읽는다 — 합계 상한이 읽는 순서에 흔들리지 않는다 */
async function loadAssets(ctx: PlanContext, skills: readonly LoadedSkill[], budget: number): Promise<Map<string, PlanAsset[]>> {
    const { entries, root } = ctx.source.files;
    const files = assetFiles(entries);
    let left: { bytes: number; files: number } = { bytes: budget, files: INSTALL_PLAN.MAX_ASSET_FILES };
    const chosen = skills.flatMap((skill) => {
        if (!skill.parsed) return [];
        const { picks, skipped } = selectAssets(files, root, { path: skill.path, fromCommand: skill.fromCommand, body: skill.parsed.validation.prompt_md }, left);
        left = { bytes: left.bytes - picks.reduce((n, p) => n + p.size, 0), files: left.files - picks.length };
        return [{ skill, picks, skipped }];
    });
    const read = await mapConcurrent(
        chosen.flatMap(({ skill, picks }) => picks.map((pick) => ({ skill, pick }))),
        async ({ skill, pick }) => ({ skill, file: await readAsset(ctx, pick) }),
    );
    const bySkill = new Map<string, PlanAsset[]>();
    for (const { skill, skipped } of chosen) {
        const own = read.filter((r) => r.skill === skill).map((r) => r.file);
        bySkill.set(skill.id, own.filter((f): f is PlanAsset => !isSkip(f)));
        ctx.warnings.push(...assetWarnings(skill.name, [...skipped, ...own.filter(isSkip)]));
    }
    return bySkill;
}

/** 업데이트 — 같은 구성요소 id, 없으면 같은 이름의 행(한 번만 쓴다) */
function matchRows(skills: readonly LoadedSkill[], rows: readonly InstalledSkillRow[]): Map<string, InstalledSkillRow> {
    const matched = new Map<string, InstalledSkillRow>();
    const used = new Set<string>();
    const take = (id: string, row: InstalledSkillRow | undefined) => { if (row) { matched.set(id, row); used.add(row.id); } };
    for (const s of skills) take(s.id, rows.find((r) => r.componentId === s.id && !used.has(r.id)));
    for (const s of skills) if (!matched.has(s.id)) take(s.id, rows.find((r) => !used.has(r.id) && r.name === s.name && !skills.some((o) => o.id === r.componentId)));
    return matched;
}

export async function planSkills(ctx: PlanContext): Promise<PlanSkill[]> {
    const loaded = await mapConcurrent(listSkills(ctx), (ref) => loadSkill(ctx, ref));
    const bodyBytes = loaded.reduce((n, s) => n + (s.parsed ? Buffer.byteLength(s.parsed.adapted.content) : 0), 0);
    const assets = await loadAssets(ctx, loaded, Math.max(0, INSTALL_PLAN.MAX_BYTES / 2 - bodyBytes));
    const rows = matchRows(loaded, ctx.previous?.skills ?? []);
    return loaded.map((s) => toPlanSkill(ctx, s, assets.get(s.id) ?? [], rows.get(s.id) ?? null));
}

/** 도구 사용 규칙 — 같은 도구는 먼저 적힌 것, 이름순(저장된 것과 견준다) */
function declaredBindings(declared: ReadonlyArray<{ tool_name: string; mode: SkillToolBinding['mode']; args_schema?: Record<string, unknown> }>): SkillToolBinding[] {
    const byTool = new Map<string, SkillToolBinding>();
    for (const b of declared) if (!byTool.has(b.tool_name)) byTool.set(b.tool_name, { toolName: b.tool_name, mode: b.mode, argsSchema: b.args_schema ?? null });
    return [...byTool.values()].sort((a, b) => Buffer.compare(Buffer.from(a.toolName), Buffer.from(b.toolName)));
}

/** 올린 파일 — 한 판의 내용은 하나다. 고치려면 판을 올린다(판을 적지 않은 파일은 기본 판) */
function uploadedVersions(parsed: PreparedSkill, row: InstalledSkillRow | null): Record<string, string> {
    const { manifest, prompt_md } = parsed.validation;
    const seen = row?.uploadedVersions ?? {};
    const content = sha256(JSON.stringify([manifest, prompt_md]));
    if (seen[manifest.version] !== undefined && seen[manifest.version] !== content) {
        throw new InstallError('SKILL_VERSION_EXISTS', `스킬 "${manifest.name}" ${manifest.version} 은 이미 다른 내용으로 올렸습니다 — version 을 올려 다시 올리세요`);
    }
    return { ...seen, [manifest.version]: content };
}

function toPlanSkill(ctx: PlanContext, s: LoadedSkill, assets: PlanAsset[], row: InstalledSkillRow | null): PlanSkill {
    const manifest = s.parsed?.validation.manifest;
    const adapted = s.parsed?.adapted;
    const content = adapted ? (assets.length > 0 ? assetIndexBlock(assets.map((a) => a.relPath)) : '') + adapted.content : '';
    const description = manifest?.description ?? '';
    const blockedRun = adapted?.report.blockedReason ?? null;
    const fingerprint = installedSkillFingerprint({
        description, content, assets: assets.map((a) => ({ relPath: a.relPath, content: Buffer.from(a.content, 'utf8') })),
    });
    const toolBindings = declaredBindings(manifest?.tool_bindings ?? []);
    const archived = row?.status === 'archived';
    const state = { declared: ctx.source.isDeclared(s.path) && !blockedRun, blocked: !!s.problem, row: row ? { archived } : null };
    return {
        kind: 'skill',
        id: s.id,
        path: s.path,
        fromCommand: s.fromCommand,
        name: s.name,
        description,
        // 필수 도구가 없어 실행이 막힌 스킬은 기본으로 고르지 않는다 — 설치해도 안내만 남는다
        selected: defaultSelected(ctx, s.id, state),
        ...(s.problem ? { blocked: s.problem } : {}),
        notes: [...s.notes, ...keptNotes(state)],
        change: !row ? 'new'
            : row.fingerprint === fingerprint && row.name === s.name && isDeepStrictEqual(row.toolBindings, toolBindings) && !archived
                && row.modelInvocation === (adapted?.modelInvocation ?? 'enabled') ? 'same' : 'changed',
        existingId: row?.id ?? null,
        content,
        category: manifest?.category ?? 'general',
        manifest: { version: manifest?.version ?? UNVERSIONED, rawYaml: s.parsed?.validation.raw_yaml ?? '', checksum: sha256(content) },
        toolBindings,
        manifestMeta: adapted ? {
            modelInvocation: adapted.modelInvocation,
            version: '1.0',
            source: 'extension',
            createdAt: ctx.now,
            extensionName: ctx.extensionName,
            gitUrl: publicSourceUrl(ctx.source.url),
            gitRef: ctx.source.commit,
            gitPath: s.path,
            ...(ctx.source.kind === 'upload' ? { uploadedVersions: uploadedVersions(s.parsed!, row) } : {}),
            // 저장소 안에서 이 번들(플러그인)이 있는 폴더
            ...(ctx.source.files.root ? { bundleRoot: ctx.source.files.root } : {}),
            ...(adapted.compat ? { compat: adapted.compat } : {}),
            // 파일 형식 수용과 실제 실행 호환을 구분해 남긴다 — 필수 도구가 없으면 installable 로 올리지 않는다
            compatibility: {
                ...adapted.report,
                supportLevel: blockedRun ? adapted.report.supportLevel : 'installable',
                sourceSha256: sha256(s.parsed!.validation.prompt_md),
                sourceCommit: ctx.source.commit,
                verified: null,
            },
        } : {},
        assets,
    };
}
