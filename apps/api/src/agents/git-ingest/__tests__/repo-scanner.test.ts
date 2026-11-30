/** 저장소 파일 목록에서 확장 매니페스트·마켓플레이스·설치할 수 없는 구성요소를 찾는다 */
import { detectUnsupportedComponents, resolveExtensionRoot, scanForExtensionManifests, scanForMarketplaceManifests } from '../repo-scanner';
import type { TreeEntry } from '../git-fetcher';

const tree = (...paths: string[]): TreeEntry[] => paths.map((path) => ({ path, sha: 'x', size: 100, type: 'blob' as const }));

describe('확장 매니페스트', () => {
    it('plugin.json(루트·하위·.claude-plugin)과 gemini-extension.json', () => {
        const hits = scanForExtensionManifests(tree('plugin.json', 'packs/a/plugin.json', 'b/.claude-plugin/plugin.json', 'README.md', 'some-plugin.json', 'gemini-extension.json'));
        expect(hits.map((c) => c.path)).toEqual(['plugin.json', 'packs/a/plugin.json', 'b/.claude-plugin/plugin.json', 'gemini-extension.json']);
    });

    it('매니페스트 위치에서 확장 루트를 정한다', () => {
        expect(resolveExtensionRoot('plugin.json')).toBe('');
        expect(resolveExtensionRoot('packs/a/plugin.json')).toBe('packs/a/');
        expect(resolveExtensionRoot('.claude-plugin/plugin.json')).toBe('');
        expect(resolveExtensionRoot('b/.claude-plugin/plugin.json')).toBe('b/');
    });
});

describe('마켓플레이스', () => {
    it('표준 자리가 더 짧은 다른 도구용 디렉터리보다 먼저다(superpowers)', () => {
        expect(scanForMarketplaceManifests(tree('.muse-plugin/marketplace.json', '.claude-plugin/marketplace.json'))[0].path).toBe('.claude-plugin/marketplace.json');
    });
    it('카탈로그 하위 경로에서도 그 루트 기준이다', () => {
        expect(scanForMarketplaceManifests(tree('c/.x/marketplace.json', 'c/.claude-plugin/marketplace.json'), 'c/')[0].path).toBe('c/.claude-plugin/marketplace.json');
    });
    it('표준 자리가 없으면 가까운 것', () => {
        expect(scanForMarketplaceManifests(tree('a/b/marketplace.json', 'a/marketplace.json'))[0].path).toBe('a/marketplace.json');
    });
});

describe('설치할 수 없는 구성요소', () => {
    it('라벨과 개수로 알린다 — commands·agents·skills 는 설치하므로 제외', () => {
        expect(detectUnsupportedComponents(tree('commands/a.md', 'agents/x.md', 'hooks/hooks.json', 'skills/s/SKILL.md'), '')).toEqual(['훅(hooks) 1개']);
    });
    it('확장 루트 밖은 보지 않는다', () => {
        expect(detectUnsupportedComponents(tree('other/hooks/a.json', 'design/hooks/b.json'), 'design/')).toEqual(['훅(hooks) 1개']);
    });
    it('매니페스트에 선언한 것도 알린다', () => {
        expect(detectUnsupportedComponents([], '', { contextFileName: 'GEMINI.md', excludeTools: ['x'] })).toEqual(['컨텍스트 파일 지정', '도구 제외 목록']);
    });
    it('없으면 빈 배열', () => {
        expect(detectUnsupportedComponents(tree('skills/a/SKILL.md'), '', { name: 'x' })).toEqual([]);
    });
});
