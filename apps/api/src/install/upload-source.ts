/**
 * 올린 스킬 파일(SKILL.md) 원본 — 파일은 저장하지 않는다. 같은 이름의 스킬을 새 판으로 다시 올리면 그 설치가 새 내용으로 바뀐다.
 * 같은 판을 다른 내용으로 올리면 계획을 만들지 않는다(plan-skills).
 *
 * @module install/upload-source
 */
import { parseSkillFile } from '../agents/manifest-validator';
import { UNVERSIONED, UPLOADED_SKILL_PATH } from '../config/install';
import { EXTENSION_INGEST } from '../config/constants';
import { InstallError } from '../errors/install.error';
import { synthesizeManifest } from './declared';
import { digest, sourceOf } from './serverless-source';
import { SOURCE_SCHEMES, type InstallSource, type SourceRequest, type UploadedFile } from './source';

const NAME_MAX = 80;
const text = (v: unknown): string => (typeof v === 'string' ? v.trim() : '');

/** 스킬 이름 → 원본 이름. 영문으로 옮길 수 없는 이름은 내용이 아니라 이름에서 정한다(다시 올려도 같은 설치다) */
function slugOf(name: string): string {
    const slug = name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, NAME_MAX);
    return slug !== '' && /^[\x20-\x7e]+$/.test(name) ? slug : `skill-${digest(name).slice(0, 12)}`;
}

function read(file: UploadedFile): { name: string; version: string; description: string } {
    if (Buffer.byteLength(file.content) > EXTENSION_INGEST.markdownMaxBytes) throw new InstallError('SKILL_FILE_TOO_LARGE', '스킬 파일이 너무 큽니다');
    try {
        const front = parseSkillFile(file.content).frontmatter as unknown as Record<string, unknown>;
        return { name: text(front.name) || file.name.replace(/\.[^.]*$/, ''), version: text(front.version), description: text(front.description) };
    } catch (e) {
        throw new InstallError('SKILL_FILE_INVALID', e instanceof Error ? e.message : String(e));
    }
}

export function uploadUrl(file: UploadedFile): string {
    return `${SOURCE_SCHEMES.upload}${slugOf(read(file).name)}`;
}

export async function resolveUploadSource(req: SourceRequest): Promise<InstallSource> {
    const { file } = req;
    if (!file) throw new InstallError('UPLOAD_NOT_STORED', '올린 파일로 설치한 스킬입니다 — 새 파일을 올려 설치하세요');
    const skill = read(file);
    const name = slugOf(skill.name);
    const commit = digest(file.content);
    return {
        ...sourceOf(req, {
            owner: 'upload', repo: name, commit, path: UPLOADED_SKILL_PATH,
            manifest: synthesizeManifest({
                name, skills: '.', version: (skill.version || UNVERSIONED).slice(0, 40),
                ...(skill.description ? { description: skill.description.slice(0, EXTENSION_INGEST.manifestDescriptionMaxChars) } : {}),
            }),
        }),
        files: {
            entries: [{ path: UPLOADED_SKILL_PATH, sha: commit, size: Buffer.byteLength(file.content), type: 'blob' }], root: '',
            read: async (path) => { if (path !== UPLOADED_SKILL_PATH) throw new Error(`FILE_NOT_FOUND: ${path}`); return file.content; },
        },
    };
}
