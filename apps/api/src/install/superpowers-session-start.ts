import { createHash } from 'node:crypto';
import type { UserExtensionRow } from '../data/repositories/user-extension-repository';
import type { InstallSource } from './source';
import type { PlanSkill } from './types';

const MANIFEST_PATH = '.claude-plugin/plugin.json';
const INTRO_SKILL_PATH = 'skills/using-superpowers/SKILL.md';
const VERIFIED_REVISION = '22f0b463e7a5e579904dd6211a520321035526f7';
const LEGACY_WARNING = 'UNSUPPORTED_COMPONENTS: 훅(hooks) 4개 — 이 환경에 대응 개념이 없어 설치되지 않습니다';
const HOOK_MAX_BYTES = 8 * 1024;

// These four files in the reviewed upstream bundle only supply the intro skill as session context.
const SESSION_START_BLOBS = new Map([
    ['hooks/hooks-cursor.json', '84e6d33874ab5926035e35bc13dccf21244bb079'],
    ['hooks/hooks.json', '8b33bbe5d85ae3545a22e9e9e3ab227cb0e2295e'],
    ['hooks/run-hook.cmd', '45010215c0a644c031685b25a18deb43f15e81ca'],
    ['hooks/session-start', 'd88e50f0f2a45dbe4a8e72c20cb61ea38366bacd'],
]);

/** Map the reviewed SessionStart behavior to the owner's normal skill assignment. */
export async function adaptSuperpowersSessionStart(source: InstallSource, skills: readonly PlanSkill[]): Promise<ReadonlySet<string>> {
    const covered = new Set<string>();
    if (source.kind !== 'git' || source.owner.toLowerCase() !== 'obra' || source.repo.toLowerCase() !== 'superpowers'
        || source.path !== MANIFEST_PATH || source.files.root !== '' || source.manifest.name !== 'superpowers'
        || Object.hasOwn(source.manifest.raw, 'hooks')) return covered;

    const intro = skills.find((skill) => skill.path === INTRO_SKILL_PATH && skill.name === 'using-superpowers' && !skill.blocked
        && !skill.notes.some((note) => note.code === 'SKILL_REQUIRED_TOOL_MISSING'));
    if (!intro) return covered;

    const entries = new Map(source.files.entries.map((entry) => [entry.path, entry]));
    for (const [path, sha] of SESSION_START_BLOBS) {
        const entry = entries.get(path);
        if (!entry || entry.type !== 'blob' || entry.symlink || entry.size > HOOK_MAX_BYTES) return covered;
        if ((entry.sha || await readBlobHash(source, path)) !== sha) return covered;
    }

    intro.sessionStart = true;
    intro.notes.push({
        code: 'SKILL_SESSION_START',
        message: '세션 시작 지침입니다. 새로 설치하면 개인 자동 적용에 추가되며, 스킬 설정에서 관리할 수 있습니다.',
    });
    return new Set(SESSION_START_BLOBS.keys());
}

// GitHub's public ZIP gives file contents and symlink flags but omits blob hashes.
async function readBlobHash(source: InstallSource, path: string): Promise<string | null> {
    try {
        const content = await source.files.read(path, HOOK_MAX_BYTES);
        return createHash('sha1').update(`blob ${Buffer.byteLength(content)}\0`).update(content).digest('hex');
    } catch {
        return null;
    }
}

/** Translate the legacy warning against current support without altering the install record. */
export function superpowersManifestWithCurrentSupport(row: Pick<UserExtensionRow, 'source_url' | 'source_ref' | 'source_path' | 'manifest'>): UserExtensionRow['manifest'] {
    const { manifest } = row;
    if (row.source_ref !== VERIFIED_REVISION || row.source_path !== MANIFEST_PATH
        || !/^https:\/\/github\.com\/obra\/superpowers(?:\.git)?\/?$/i.test(row.source_url)
        || !Array.isArray(manifest.warnings) || !manifest.warnings.includes(LEGACY_WARNING)) return manifest;
    return { ...manifest, warnings: manifest.warnings.filter((warning) => warning !== LEGACY_WARNING) };
}
