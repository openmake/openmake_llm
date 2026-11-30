/**
 * 번들이 동봉한 openmake-addon.json — 내장 add-on 과 같은 계약으로 검증하고, 선언한 권한만 준다.
 */
import { EXTENSION_INGEST } from '../../config/constants';
import { loadBundledAddonManifest } from '../addon-manifest';
import type { SourceFiles } from '../source';

const MANIFEST = {
    id: 'acme-pack', name: 'Acme', version: '1.0.0', scope: 'user', requires: { openmake: '>=1.0.0' }, components: {},
};

function files(content: string | null, root = ''): SourceFiles & { read: jest.Mock } {
    const path = `${root}openmake-addon.json`;
    return {
        root, entries: content === null ? [] : [{ path, type: 'blob', sha: 's', size: content.length }], owner: 'acme', repo: 'pack', sha: 'c', url: 'https://github.com/acme/pack',
        read: jest.fn(async () => content ?? ''),
    } as unknown as SourceFiles & { read: jest.Mock };
}
const load = (manifest: object, root = '') => loadBundledAddonManifest(files(JSON.stringify(manifest), root));

it('동봉하지 않았으면 권한을 집행하지 않는다', async () => {
    const f = files(null);
    expect(await loadBundledAddonManifest(f)).toEqual({ addonPermissions: undefined, addonScope: undefined });
    expect(f.read).not.toHaveBeenCalled();
});

it('동봉했으면 선언한 권한만 준다 — 선언이 없으면 빈 목록(기본 거부)', async () => {
    expect(await load(MANIFEST)).toEqual({ addonPermissions: [], addonScope: 'user' });
    expect(await load({ ...MANIFEST, scope: 'organization', permissions: ['network:internet'] })).toEqual({ addonPermissions: ['network:internet'], addonScope: 'organization' });
});

it('플러그인 폴더의 매니페스트를 읽고 크기 상한을 건다', async () => {
    const f = files(JSON.stringify(MANIFEST), 'plugins/a/');
    await loadBundledAddonManifest(f);
    expect(f.read).toHaveBeenCalledWith('plugins/a/openmake-addon.json', EXTENSION_INGEST.manifestMaxBytes);
});

it.each([
    ['코드 진입점', { entry: { chatMode: 'mode#x' } }, /entry/],
    ['system 범위', { scope: 'system' }, /scope/],
    ['모르는 권한', { permissions: ['disk:all'] }, /permissions/],
    ['지원하지 않는 버전', { requires: { openmake: '>=99.0.0' } }, /requires\.openmake/],
])('%s 은 설치를 막는다', async (_name, over, reason) => {
    await expect(load({ ...MANIFEST, ...over })).rejects.toMatchObject({ installCode: 'INVALID_ADDON_MANIFEST', statusCode: 400, message: expect.stringMatching(reason) });
});

it('깨진 JSON 도 설치를 막는다', async () => {
    await expect(loadBundledAddonManifest(files('{'))).rejects.toMatchObject({ installCode: 'INVALID_ADDON_MANIFEST' });
});
