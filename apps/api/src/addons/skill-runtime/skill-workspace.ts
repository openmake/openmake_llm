/**
 * 불러온 스킬에 딸린 파일을 에이전트 작업의 작업 공간에 놓는다 — 본문이 시키는 스크립트를 샌드박스에서 그대로 실행하고
 * 참고 파일을 파일 도구로 읽게 한다. 저장소에서의 자리를 지켜 본문의 상대 경로가 맞는다.
 *
 * @module addons/skill-runtime/skill-workspace
 */
import { posix } from 'path';
import { getToolWorkspace } from '../../runtime-ports/tool-workspace';
import { createLogger } from '../../utils/logger';

const logger = createLogger('SkillWorkspace');

/** 점으로 시작해 작업의 산출물 목록에 나오지 않는다 */
const ROOT = '.skills';
/** 다 놓은 뒤에 쓰는 표 — 어느 판을 놓았는지 */
const MARKER = '.placed';

export interface SkillFile { path: string; content: Buffer }
/** `root` = 번들(플러그인) 폴더, `dir` = 스킬 폴더 — 작업 공간 상대 경로 */
export interface PlacedSkill { root: string; dir: string }

/**
 * `#!` 로 시작하는 파일 — 본문이 경로만 적어 직접 실행시키므로 실행 권한을 준다(`scripts/task-start` 처럼 확장자가 없어도).
 * 이름·폴더가 아니라 내용으로 본다 — 커널이 직접 실행할 수 있는 것만 실행 권한을 받는다. 앞 2바이트만 본다(BOM 이 앞에 붙으면 커널도 실행하지 않는다).
 */
const isExecutable = (content: Buffer): boolean => content.subarray(0, 2).toString('latin1') === '#!';

/** 놓을 자리 — 같은 이름의 스킬이 섞이지 않게 id 끝을 붙인다 */
export function skillPlace(skill: { id: string; name: string; manifestMeta?: Record<string, unknown> }): PlacedSkill {
    const slug = skill.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 40) || 'skill';
    const root = `${ROOT}/${slug}-${skill.id.replace(/[^A-Za-z0-9]/g, '').slice(-6)}`;
    const { gitPath: git = '', bundleRoot = '' } = skill.manifestMeta ?? {};
    // 저장소 하위 폴더에 있는 플러그인 — 그 폴더를 root 로 삼아야 본문의 플러그인 폴더 변수와 자리가 맞는다
    const path = typeof git === 'string' && typeof bundleRoot === 'string' && git.startsWith(bundleRoot) ? git.slice(bundleRoot.length) : git;
    const dir = posix.join(root, typeof path === 'string' ? posix.dirname(path) : '.');
    return { root, dir: dir.startsWith(`${root}/`) ? dir : root };
}

/**
 * 작업 공간이 있으면 파일을 놓고 자리를 돌려준다. 이미 놓은 판이면 다시 쓰지 않는다 — 작업이 그 파일을 고쳤을 수 있다.
 * 없거나 놓지 못하면 null — 파일은 load_skill 의 asset_paths 로 열 수 있다.
 */
export async function placeSkillFiles(
    skill: { id: string; name: string; updatedAt: Date; manifestMeta?: Record<string, unknown> }, readFiles: () => Promise<SkillFile[]>,
): Promise<PlacedSkill | null> {
    const workspace = getToolWorkspace();
    if (!workspace) return null;
    try {
        const place = skillPlace(skill);
        const version = new Date(skill.updatedAt).toISOString();
        if (await workspace.read(`${place.root}/${MARKER}`) === version) return place;
        const files = await readFiles();
        if (files.length === 0) return null;
        await workspace.write(`${ROOT}/.gitignore`, Buffer.from('*\n'));
        for (const f of files) {
            const target = posix.join(place.dir, f.path);
            if (target.startsWith(`${place.root}/`)) await workspace.write(target, f.content, { executable: isExecutable(f.content) });
        }
        await workspace.write(`${place.root}/${MARKER}`, Buffer.from(version));
        return place;
    } catch (e) {
        logger.warn(`스킬 파일을 작업 공간에 놓지 못했습니다 (${skill.name}): ${e instanceof Error ? e.message : String(e)}`);
        return null;
    }
}
