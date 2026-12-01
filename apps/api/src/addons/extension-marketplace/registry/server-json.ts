/**
 * 레지스트리 응답 항목(`{ server, _meta }`) → 저장할 값. 순수 함수 — 네트워크·DB 없음.
 *
 * - `$schema` 가 고정 스키마와 다르면 건너뛴다(`unknown_schema`) — 모르는 형식을 추측해서 담지 않는다.
 * - 이름은 `<역DNS 네임스페이스>/<이름>` — 레지스트리가 게시 때 그 네임스페이스 소유(GitHub·DNS·HTTP)를 확인했다는 뜻뿐이다.
 *   그래서 화면은 "게시자 확인" 만 표시한다(코드·보안 검토를 뜻하지 않는다).
 * - 설치 정보는 원격(`remotes`)과 패키지(`packages`)의 **선언값만** 담는다. env 는 이름·설명·필수·비밀 여부만(기본값 제외).
 *
 * @module addons/extension-marketplace/registry/server-json
 */
import { OFFICIAL_META_KEY, PINNED_SERVER_SCHEMA } from './constants';
import {
    declHttpUrl, declObject, declText, parseDeclaredPackages, parseDeclaredRemotes,
    type DeclaredEnvVar, type DeclaredPackage, type DeclaredRemote,
} from '../../../utils/mcp-server-declaration';

export type RegistryStatus = 'active' | 'deprecated' | 'deleted';

/** 선언 형식은 Base 공용(utils/mcp-server-declaration) — 저장소 설치와 같은 규칙이다 */
export type RegistryRemote = DeclaredRemote;
export type RegistryEnvVar = DeclaredEnvVar;
export type RegistryPackage = DeclaredPackage;

export interface RegistryEntry {
    serverName: string;
    namespace: string;
    version: string;
    schemaUrl: string;
    title: string | null;
    description: string | null;
    websiteUrl: string | null;
    repositoryUrl: string | null;
    remotes: RegistryRemote[];
    packages: RegistryPackage[];
    status: RegistryStatus;
    statusMessage: string | null;
    isLatest: boolean;
    publishedAt: string | null;
    updatedAt: string | null;
}

export type ParseResult =
    | { ok: true; entry: RegistryEntry }
    | { ok: false; reason: 'unknown_schema' | 'malformed' };

const NAME_PATTERN = /^[a-zA-Z0-9.-]+\/[a-zA-Z0-9._-]+$/;
const STATUSES: ReadonlySet<string> = new Set(['active', 'deprecated', 'deleted']);

function iso(v: unknown): string | null {
    if (typeof v !== 'string') return null;
    const t = Date.parse(v);
    return Number.isFinite(t) ? new Date(t).toISOString() : null;
}

export function parseRegistryItem(item: unknown): ParseResult {
    const root = declObject(item);
    const server = declObject(root?.server);
    if (!server) return { ok: false, reason: 'malformed' };
    if (server.$schema !== PINNED_SERVER_SCHEMA) return { ok: false, reason: 'unknown_schema' };
    const serverName = declText(server.name, 200);
    const version = declText(server.version, 100);
    const meta = declObject(declObject(root?._meta)?.[OFFICIAL_META_KEY]);
    const status = typeof meta?.status === 'string' && STATUSES.has(meta.status) ? meta.status as RegistryStatus : null;
    if (!serverName || !NAME_PATTERN.test(serverName) || !version || !status) return { ok: false, reason: 'malformed' };
    return {
        ok: true,
        entry: {
            serverName,
            namespace: serverName.slice(0, serverName.indexOf('/')),
            version,
            schemaUrl: PINNED_SERVER_SCHEMA,
            title: declText(server.title, 200),
            description: declText(server.description),
            websiteUrl: declHttpUrl(server.websiteUrl),
            repositoryUrl: declHttpUrl(declObject(server.repository)?.url),
            remotes: parseDeclaredRemotes(server.remotes),
            packages: parseDeclaredPackages(server.packages),
            status,
            statusMessage: declText(meta?.statusMessage, 500),
            isLatest: meta?.isLatest === true,
            publishedAt: iso(meta?.publishedAt),
            updatedAt: iso(meta?.updatedAt),
        },
    };
}
