/**
 * 번들이 동봉한 add-on 매니페스트(openmake-addon.json) 읽기 — 내장 add-on 과 같은 계약으로 검증한다.
 *
 * @module install/addon-manifest
 */
import { ADDON_MANIFEST_FILENAME, parseInstallableAddonManifest } from '../addon-host/manifest';
import { APP_VERSION, EXTENSION_INGEST } from '../config/constants';
import { InstallError } from '../errors/install.error';
import type { SourceFiles } from './source';

/** 동봉하지 않았으면 둘 다 undefined(권한 집행 없음), 동봉했으면 권한은 선언한 것만 준다 */
export async function loadBundledAddonManifest(files: SourceFiles): Promise<{ addonPermissions: readonly string[] | undefined; addonScope: string | undefined }> {
    const path = `${files.root}${ADDON_MANIFEST_FILENAME}`;
    if (!files.entries.some((e) => e.path === path)) return { addonPermissions: undefined, addonScope: undefined };
    const { manifest, errors } = parseInstallableAddonManifest(await files.read(path, EXTENSION_INGEST.manifestMaxBytes), APP_VERSION);
    if (errors.length > 0) throw new InstallError('INVALID_ADDON_MANIFEST', errors.join('; '));
    return { addonPermissions: manifest?.permissions ?? [], addonScope: manifest?.scope };
}
