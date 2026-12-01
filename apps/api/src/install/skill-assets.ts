/**
 * 스킬에 딸린 번들 파일 고르기 — 순수 함수.
 *
 * 본문이 가리키는 파일 → 그 스크립트 옆의 파일 → 스킬 폴더(scripts·references·assets 먼저) 순으로 본다. 담을 수 없는 것을 먼저
 * 거르고 상한까지 담는다 — 담지 못할 파일이 자리를 차지하지 않는다.
 *
 * @module install/skill-assets
 */
import { posix } from 'path';
import { SKILL_ASSET_LIMITS, SKILL_ASSET_RULES } from '../config/skill-compat';

/** 확장자 → content_type (저장 메타. 목록 표시·후속 처리용) */
const ASSET_CONTENT_TYPES: Readonly<Record<string, string>> = {
    md: 'text/markdown', markdown: 'text/markdown',
    json: 'application/json', jsonc: 'application/json',
    yaml: 'application/yaml', yml: 'application/yaml',
    csv: 'text/csv', tsv: 'text/tab-separated-values',
    html: 'text/html', css: 'text/css', svg: 'image/svg+xml',
    sh: 'text/x-shellscript', bash: 'text/x-shellscript',
    py: 'text/x-python', sql: 'application/sql',
};

/** 경로 확장자 (소문자, 없으면 ''). */
function extensionOf(path: string): string {
    const base = path.slice(path.lastIndexOf('/') + 1);
    const dot = base.lastIndexOf('.');
    return dot > 0 ? base.slice(dot + 1).toLowerCase() : '';
}

/** 저장 메타용 content_type (미지 확장자는 text/plain). */
export function assetContentType(path: string): string {
    return ASSET_CONTENT_TYPES[extensionOf(path)] ?? 'text/plain';
}

/** 저장할 수 있는 글인가 — 원본 조회가 UTF-8 문자열만 줘서 바이너리는 왕복에서 깨진다(치환 문자·NUL) */
export function isTextContent(content: string): boolean {
    return !/[\u0000\uFFFD]/.test(content);
}

const folderOf = (path: string): string => path.slice(0, path.lastIndexOf('/') + 1);
/** 스크립트인가 — 확장자로 알거나, 스크립트 폴더에 있는 확장자 없는 파일(`scripts/task-start`) */
function isScript(path: string): boolean {
    const [name, folder = ''] = path.split('/').reverse();
    return SKILL_ASSET_RULES.scriptExtensions.has(extensionOf(path)) || (!name.includes('.') && SKILL_ASSET_RULES.scriptFolders.has(folder));
}
const SKILL_FILE_RE = /(^|\/)SKILL\.md$/i;

/** 번들의 파일 — 목록은 얕은 것부터, 같으면 이름순 */
export interface AssetFiles {
    /** 경로 → 크기 */
    sizes: ReadonlyMap<string, number>;
    /** 폴더 → 바로 그 안의 파일 */
    inFolder: ReadonlyMap<string, readonly string[]>;
    /** 스킬 폴더 → 그 안의 파일. 안쪽에 다른 스킬이 있으면 그 스킬의 것이다 */
    ofSkill: ReadonlyMap<string, readonly string[]>;
}

/** git 심링크는 링크 문자열만 내려와 파일이 아니다 */
export function assetFiles(entries: ReadonlyArray<{ path: string; size: number; symlink?: boolean }>): AssetFiles {
    const files = entries.filter((e) => !e.symlink)
        .map(({ path, size }) => ({ path, size, depth: path.split('/').length }))
        .sort((a, b) => a.depth - b.depth || (a.path < b.path ? -1 : 1));
    const inFolder = new Map<string, string[]>();
    const ofSkill = new Map(files.filter((f) => SKILL_FILE_RE.test(f.path)).map((f): [string, string[]] => [folderOf(f.path), []]));
    for (const { path } of files) {
        let folder = folderOf(path);
        if (!inFolder.has(folder)) inFolder.set(folder, []);
        inFolder.get(folder)!.push(path);
        while (folder && !ofSkill.has(folder)) folder = folderOf(folder.slice(0, -1));
        ofSkill.get(folder)?.push(path);
    }
    return { sizes: new Map(files.map((f) => [f.path, f.size])), inFolder, ofSkill };
}

/** 담기로 한 파일 — `relPath` 는 스킬 파일 기준 상대 경로(모델이 load_skill asset_paths 로 그대로 부른다) */
export interface AssetPick { path: string; size: number; relPath: string }

export interface SkillSource {
    path: string;
    /** `commands/` 변환분 — 폴더를 여러 명령이 함께 써서 본문이 가리키는 파일만 본다 */
    fromCommand: boolean;
    /** 프론트매터를 뺀 본문 */
    body: string;
}

/** 담지 않은 이유 */
export type AssetSkipCode = 'ASSET_BINARY_SKIPPED' | 'ASSET_TOO_LARGE' | 'ASSETS_TRUNCATED' | 'ASSETS_BUDGET_EXCEEDED' | 'ASSET_FAILED';

export interface AssetSkip { code: AssetSkipCode; relPath: string }

/** 설치된 자리를 뜻하는 앞부분 — `${CLAUDE_PLUGIN_ROOT}/` · `{baseDir}/` · `<스킬 폴더>/` · `$SKILL_DIR/` */
const PLACE = String.raw`(?:\$\{[^{}\n]{1,60}\}|\{[^{}\n]{1,60}\}|<[^<>\n]{1,60}>|\$\w{1,60})["']?\/`;
const SEGMENT = String.raw`[\p{L}\p{N}_.@+~%-]+`;
const PLACED_RE = new RegExp(`^${PLACE}`, 'u');
/** 마크다운 링크의 주소, 또는 경로로 읽을 수 있는 조각 — `/` 뒤에서 시작하는 것(URL·절대 경로)은 아니다 */
const REFERENCE_RE = new RegExp(
    String.raw`\]\(\s{0,4}<?([^)\s>#?]+)|(?<![\p{L}\p{N}_.@+~%/-])((?:${PLACE})?(?:${SEGMENT}\/)*${SEGMENT}\/?)`, 'gu',
);
/** 이 자리는 번들 루트다 — 나머지 자리는 스킬 폴더 */
const BUNDLE_PLACE_RE = /plugin|extension/i;

function decoded(path: string): string {
    if (!path.includes('%')) return path;
    try { return decodeURIComponent(path); } catch { return path; }
}

/** 적힌 경로 → 저장소 안 경로(폴더면 `/` 로 끝난다). 절대 경로와 번들 밖은 null */
function resolveReference(written: string, dir: string, root: string): string | null {
    const place = PLACED_RE.exec(written)?.[0] ?? null;
    if (!place && written.startsWith('/')) return null;
    const rest = decoded(place ? written.slice(place.length) : written).replace(/([^./])\.+$/, '$1');
    const path = posix.join(place && BUNDLE_PLACE_RE.test(place) ? root : dir, rest);
    return path.startsWith(root) ? path : null;
}

/** 본문이 가리키는 파일과 폴더 — 번들에 실재하는 것만, 나온 순서대로 */
function referencesIn(body: string, dir: string, root: string, files: AssetFiles['sizes'], folders: ReadonlySet<string>): { files: Set<string>; folders: Set<string> } {
    const found = { files: new Set<string>(), folders: new Set<string>() };
    for (const [, link, word] of body.matchAll(REFERENCE_RE)) {
        const written = link ?? word;
        // 흔한 낱말과 지나치게 긴 글은 경로가 아니다
        if (written.length > SKILL_ASSET_RULES.maxReferenceChars || (link === undefined && !/[./]/.test(word))) continue;
        const path = resolveReference(written, dir, root);
        if (path === null) continue;
        if (files.has(path)) found.files.add(path);
        else if (folders.has(path)) found.folders.add(path);
    }
    return found;
}

/** 후보 경로 — 앞에 있는 것부터 담는다 */
function candidatePaths(files: AssetFiles, root: string, skill: SkillSource): Set<string> {
    const dir = folderOf(skill.path);
    const standard = SKILL_ASSET_RULES.folders.map((f) => `${dir}${f}/`);
    const mentioned = referencesIn(skill.body, dir, root, files.sizes, new Set(standard));

    // 스크립트는 옆의 파일을 불러온다. 스킬을 담은 폴더는 다른 것과 함께 쓰는 자리라 빼고 본다
    const scripts = [...mentioned.files].filter(isScript);
    const beside = [...new Set(scripts.map(folderOf))].filter((f) => !dir.startsWith(f)).flatMap((f) => files.inFolder.get(f) ?? []);

    // commands/ 와 저장소 루트도 함께 쓰는 폴더다 — 본문이 말하는 것만
    const whole = dir !== '' && !skill.fromCommand;
    const folders = whole ? standard : skill.fromCommand ? [] : standard.filter((f) => mentioned.folders.has(f));
    const all = [...files.sizes.keys()];
    const own = [...folders.flatMap((f) => all.filter((p) => p.startsWith(f))), ...(whole ? files.ofSkill.get(dir) ?? [] : [])];

    const paths = new Set([...mentioned.files, ...beside, ...own]);
    paths.delete(skill.path);
    return paths;
}

const isIgnored = (path: string): boolean => path.split('/').some((s) => SKILL_ASSET_RULES.ignoredNames.has(s));

/** 스킬 하나에 담을 파일. `budget` 은 계획에 남은 자리 */
export function selectAssets(files: AssetFiles, root: string, skill: SkillSource, budget: { bytes: number; files: number }): { picks: AssetPick[]; skipped: AssetSkip[] } {
    const from = posix.dirname(skill.path);
    const picks: AssetPick[] = [];
    const skipped: AssetSkip[] = [];
    let left = Math.min(budget.bytes, SKILL_ASSET_LIMITS.maxAssetTotalBytes);
    const maxFiles = Math.min(budget.files, SKILL_ASSET_LIMITS.maxAssetsPerSkill);
    for (const path of candidatePaths(files, root, skill)) {
        const relPath = posix.relative(from === '.' ? '' : from, path);
        if (isIgnored(relPath)) continue;
        const size = files.sizes.get(path)!;
        const skip = (code: AssetSkipCode) => skipped.push({ code, relPath });
        if (SKILL_ASSET_RULES.binaryExtensions.has(extensionOf(path))) skip('ASSET_BINARY_SKIPPED');
        else if (size > SKILL_ASSET_LIMITS.maxAssetBytes) skip('ASSET_TOO_LARGE');
        else if (picks.length >= maxFiles) skip('ASSETS_TRUNCATED');
        else if (size > left) skip('ASSETS_BUDGET_EXCEEDED');
        else { picks.push({ path, size, relPath }); left -= size; }
    }
    return { picks, skipped };
}

const SKIP_TEXT: Readonly<Record<AssetSkipCode, (n: number) => string>> = {
    ASSET_BINARY_SKIPPED: (n) => `텍스트가 아닌 파일 ${n}개는 담지 않습니다`,
    ASSET_TOO_LARGE: (n) => `너무 큰 파일 ${n}개는 담지 않습니다`,
    ASSETS_TRUNCATED: (n) => `딸린 파일이 많아 ${n}개를 뺐습니다`,
    ASSETS_BUDGET_EXCEEDED: (n) => `크기 합계 상한 때문에 파일 ${n}개를 담지 못했습니다`,
    ASSET_FAILED: (n) => `파일 ${n}개를 읽지 못했습니다`,
};

/** 담지 않은 파일의 안내(`CODE: 문구`) — 이유마다 한 줄 */
export function assetWarnings(skillName: string, skipped: readonly AssetSkip[]): string[] {
    return (Object.keys(SKIP_TEXT) as AssetSkipCode[]).flatMap((code) => {
        const names = skipped.filter((s) => s.code === code).map((s) => s.relPath);
        if (names.length === 0) return [];
        const shown = names.slice(0, SKILL_ASSET_RULES.noticeNames).join(', ');
        const more = names.length - SKILL_ASSET_RULES.noticeNames;
        return [`${code}: ${skillName} — ${SKIP_TEXT[code](names.length)} (${shown}${more > 0 ? ` 외 ${more}개` : ''})`];
    });
}

/**
 * 본문 앞에 붙이는 딸린 파일 안내 — 파일을 보존만 하면 모델이 그 존재를 모른다. 여는 방법까지 적어야 본문의
 * "see references/rules.md" 가 이어진다. 본문을 일부만 싣는 자리(에이전트 배정)에서도 남도록 앞에 둔다.
 */
export function assetIndexBlock(relPaths: readonly string[]): string {
    const more = relPaths.length - SKILL_ASSET_RULES.indexNames;
    return [
        '> **[이 스킬에 딸린 파일]** 내용이 필요하면 `load_skill` 을 이 스킬 이름과 `asset_paths: ["<경로>"]` 로 호출해 여세요. 에이전트 작업에서 `load_skill` 을 부르면 파일이 작업 공간에 놓여 스크립트를 실행할 수 있습니다.',
        ...relPaths.slice(0, SKILL_ASSET_RULES.indexNames).map((p) => `> - \`${p}\``),
        ...(more > 0 ? [`> - 그 밖에 ${more}개 — 본문에 적힌 경로로 여세요.`] : []),
        '',
        '',
    ].join('\n');
}
