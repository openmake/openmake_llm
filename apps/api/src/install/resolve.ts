/**
 * 설치 원본 찾기 — 정식 주소의 종류마다 한 곳에서 처리한다.
 *
 * @module install/resolve
 */
import { resolveRepositorySource } from './repository';
import { resolveConfigSource, resolvePackageSource, resolveRegistrySource, resolveRemoteSource } from './serverless-source';
import { sourceKindOf, type InstallSource, type SourceDeps, type SourceRequest } from './source';
import { resolveTemplateSource } from './template-source';
import { resolveUploadSource } from './upload-source';
import type { InstallChoices, InstallSourceKind } from './types';

type Resolver = (deps: SourceDeps, req: SourceRequest) => Promise<InstallSource | InstallChoices>;

const RESOLVERS: Readonly<Record<InstallSourceKind, Resolver>> = {
    git: resolveRepositorySource,
    archive: resolveRepositorySource,
    internal: resolveRepositorySource,
    local: resolveRepositorySource,
    oci: resolveRepositorySource,
    package: resolvePackageSource,
    remote: resolveRemoteSource,
    registry: resolveRegistrySource,
    config: (_deps, req) => resolveConfigSource(req),
    template: resolveTemplateSource,
    upload: (_deps, req) => resolveUploadSource(req),
};

export function resolveInstallSource(deps: SourceDeps, req: SourceRequest): Promise<InstallSource | InstallChoices> {
    return RESOLVERS[sourceKindOf(req.url)](deps, req);
}
