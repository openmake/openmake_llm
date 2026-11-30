/**
 * 저장소 파일 목록에서 확장 선언(plugin.json·marketplace.json)과 설치하지 않는 구성요소를 찾는다 (순수 함수).
 *
 * @module agents/git-ingest/repo-scanner
 */
import type { TreeEntry } from './git-fetcher';
import { UNSUPPORTED_EXTENSION_COMPONENTS } from '../../config/skill-compat';

export interface ManifestCandidate {
    path: string;
    sha: string;
    size: number;
}

/**
 * 확장 매니페스트 후보 탐지 — plugin.json (Agent Plugins v1) + gemini-extension.json
 * (Gemini CLI 확장 — name/version/mcpServers 동형 스키마, 2026-08-16 실측 호환).
 *
 * 자동 탐지 규칙:
 *   1. 명시 explicitPath 지정 시 그것만
 *   2. tree 어디든 plugin.json / gemini-extension.json (root, 서브디렉토리, .claude-plugin/ 포함)
 */
const EXTENSION_MANIFEST_PATTERN = /(^|\/)(plugin|gemini-extension)\.json$/;

export function scanForExtensionManifests(tree: TreeEntry[], explicitPath?: string): ManifestCandidate[] {
    if (explicitPath) {
        const hit = tree.find(e => e.path === explicitPath);
        return hit ? [{ path: hit.path, sha: hit.sha, size: hit.size }] : [];
    }
    return tree
        .filter(e => EXTENSION_MANIFEST_PATTERN.test(e.path))
        .map(e => ({ path: e.path, sha: e.sha, size: e.size }));
}

/**
 * marketplace.json (Claude Code 마켓플레이스 인덱스) 탐지.
 * .claude-plugin/marketplace.json (표준) 또는 root marketplace.json.
 * 첫 항목이 대표 인덱스다: 저장소 루트의 표준 자리(카탈로그 스냅샷과 같은 순서) → 그 밖은 root 에 가까운 순.
 * 길이만 보면 다른 도구용 사본(.muse-plugin/·.grok-plugin/ 등)이 표준 자리보다 앞선다.
 */
const MARKETPLACE_STANDARD_PATHS: readonly string[] = ['.claude-plugin/marketplace.json', 'marketplace.json'];
function marketplaceRank(path: string, root: string): number {
    const i = MARKETPLACE_STANDARD_PATHS.indexOf(path.slice(root.length));
    return i >= 0 ? i : MARKETPLACE_STANDARD_PATHS.length;
}

const MARKETPLACE_MANIFEST_PATTERN = /(^|\/)(\.claude-plugin\/)?marketplace\.json$/;

/** @param root 카탈로그 루트 prefix('' 또는 'dir/') — tree 는 그 아래로 이미 좁혀져 있어야 한다 */
export function scanForMarketplaceManifests(tree: TreeEntry[], root = ''): ManifestCandidate[] {
    return tree
        .filter(e => MARKETPLACE_MANIFEST_PATTERN.test(e.path))
        .map(e => ({ path: e.path, sha: e.sha, size: e.size }))
        .sort((a, b) => marketplaceRank(a.path, root) - marketplaceRank(b.path, root) || a.path.length - b.path.length);
}

/**
 * 확장 번들에서 **이 환경이 설치하지 않는 구성요소** 감지 (tree + 매니페스트 키).
 *
 * 스킬·명령·에이전트·MCP 서버만 설치한다. hooks 나 Gemini/Qwen 의 contextFileName·excludeTools 는 대응
 * 개념이 없어, 설치 화면이 무엇이 빠지는지 알리기 위한 스캔.
 *
 * @returns 사람이 읽는 라벨 목록 (예: ['슬래시 명령(commands/) 3개', '훅(hooks)'])
 */
export function detectUnsupportedComponents(
    entries: TreeEntry[],
    root: string,
    manifestRaw: Record<string, unknown> = {},
): string[] {
    const counts = new Map<string, number>();
    for (const e of entries) {
        if (root && !e.path.startsWith(root)) continue;
        const rel = root ? e.path.slice(root.length) : e.path;
        const seg = rel.includes('/') ? rel.slice(0, rel.indexOf('/')) : rel;
        // 디렉토리형 구성요소 (commands/foo.md, agents/bar.md, hooks/hooks.json)
        if (rel.includes('/') && seg in UNSUPPORTED_EXTENSION_COMPONENTS) {
            counts.set(seg, (counts.get(seg) ?? 0) + 1);
            continue;
        }
        // 파일형 (root 직하 hooks.json)
        if (rel === 'hooks.json') counts.set('hooks', (counts.get('hooks') ?? 0) + 1);
    }
    const notes: string[] = [];
    for (const [key, n] of counts) {
        notes.push(`${UNSUPPORTED_EXTENSION_COMPONENTS[key]} ${n}개`);
    }
    // 매니페스트 선언 키 (tree 에 파일이 없어도 선언만으로 감지)
    for (const key of Object.keys(manifestRaw)) {
        if (key in UNSUPPORTED_EXTENSION_COMPONENTS && !counts.has(key)) {
            notes.push(UNSUPPORTED_EXTENSION_COMPONENTS[key]);
        }
    }
    return notes;
}

/**
 * plugin.json 경로 → 확장 루트 디렉토리 prefix ('' = repo root, 아니면 'dir/').
 * Claude Code 마켓플레이스 레이아웃(.claude-plugin/plugin.json)은 그 부모가 루트.
 */
export function resolveExtensionRoot(manifestPath: string): string {
    const dir = manifestPath.includes('/')
        ? manifestPath.slice(0, manifestPath.lastIndexOf('/'))
        : '';
    if (dir === '.claude-plugin') return '';
    if (dir.endsWith('/.claude-plugin')) return dir.slice(0, -'.claude-plugin'.length);
    return dir === '' ? '' : `${dir}/`;
}
