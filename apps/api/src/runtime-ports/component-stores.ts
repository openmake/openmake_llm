/**
 * 확장 구성요소 저장 계약 — Base 의 확장 플랫폼(설치·업데이트·제거·권한·마켓 게시·팩 카탈로그 설치)이 add-on 소유 테이블
 * (`config/addon-boundary.ts` `ADDON_OWNED_CORE_TABLES`)의 구성요소를 다룰 때 쓰는 연산 (2026-10-18, MCP·스킬 저장 계층 이전).
 *
 * 구현은 각 add-on 의 데이터 모듈(`AddonDataModule.stores`)이고, 데이터 모듈은 꺼진 add-on 도 호스트가 불러온다 — 그래서
 * add-on 을 꺼도 확장 설치·제거가 종전처럼 구성요소 행을 다룬다(동작은 SQL 이 Base 에 있던 때와 같다).
 * 저장 연산은 **호출자가 넘긴 DB 연결에 묶이는 팩토리**다(`stores.skills(db)`) — 풀이든 트랜잭션 클라이언트든 그 연결로
 * 같은 SQL 이 나가므로 트랜잭션 범위·테스트 주입이 종전과 같다. 구성요소 종류 이름(skills·mcpServers)은 확장 번들
 * 매니페스트의 구성요소 어휘다.
 *
 * @module runtime-ports/component-stores
 */
import { createHash } from 'crypto';
import type { PoolClient } from 'pg';
import type { ModelInvocation } from '../config/skill-compat';
import type { McpBundleFileRef, McpBundleMeta } from './mcp-bundle';

/** 값이 아니라 자리표시자인 접속 값 — 암호화하지 않는다 */
export { isEnvPlaceholder } from '../tool-contract/env-placeholder';

/** 저장 연산이 쓰는 DB 연결 — 풀 또는 트랜잭션 클라이언트 */
export type StoreDb = Pick<PoolClient, 'query'>;

/** 확장 수명주기 공통 — 상세·제거 */
export interface ExtensionLinkedStore {
    listLinked(extensionId: string): Promise<Array<{ id: string; name: string; status: string; enabled?: boolean }>>;
    /** 확장이 제거됐다 — 묶인 구성요소를 회수한다(스킬은 보관, MCP 서버는 삭제) */
    removeLinked(extensionId: string): Promise<void>;
}

/** 스킬의 판과 도구 사용 규칙 — 스킬 행이 아니라 주입 기록에 있다 */
export interface SkillFileRecord {
    /** 저장된 글 그대로 — 파일의 판 형식에 맞지 않을 수 있다. 기록이 없으면 null */
    version: string | null;
    tool_bindings: SkillToolBinding[];
}
export interface ExportSkill extends SkillFileRecord {
    id: string;
    name: string;
    description: string | null;
    content: string;
    category: string | null;
    manifest_meta: Record<string, unknown> | null;
}
/** 게시 후보 목록의 한 줄 — 파일에 쓸 내용은 고른 뒤에 읽는다 */
export type ExportSkillCandidate = Pick<ExportSkill, 'id' | 'name' | 'description' | 'category'>;
export interface ExportSkillAsset { skill_id: string; rel_path: string; content_type: string | null; content: Buffer }
export interface ExportMcpServer {
    id: string;
    name: string;
    transport_type: 'stdio' | 'sse' | 'streamable-http';
    command: string | null;
    args: unknown[] | null;
    url: string | null;
    /** env 키 목록만 — 값은 절대 읽지 않는다 */
    env_keys: string[];
}

export interface ImportedSkillRow {
    id: string;
    name: string;
    description: string;
    category: string;
    content: string;
    manifest_meta: Record<string, unknown>;
}

export interface SkillToolBinding { toolName: string; mode: 'required' | 'allowed' | 'denied'; argsSchema: Record<string, unknown> | null }

/** 설치 엔진(`install/`)이 저장하는 스킬 하나 — 본문은 검토한 최종본(적응·번들 안내 포함)이다 */
export interface InstalledSkillInput {
    extensionId: string;
    /** 원본 안의 구성요소 식별자(`skill:<경로>`) — 업데이트 때 같은 행을 찾는 열쇠 */
    componentId: string;
    name: string;
    description: string;
    content: string;
    category: string;
    createdBy: string;
    /** active = 설치 확인이 곧 승인, draft = 사용자 확인 없이 들어온 설치(조직 배포) */
    status: 'active' | 'draft';
    /** 최초 활성 설치 때만 소유자의 개인 자동 적용에 추가한다 */
    assignToOwner?: true;
    manifestMeta: Record<string, unknown>;
    manifest: { version: string; rawYaml: string; checksum: string };
    /** 스킬이 선언한 도구 사용 규칙 — 교체하면 새 선언으로 바뀐다 */
    toolBindings: readonly SkillToolBinding[];
    assets: ReadonlyArray<{ relPath: string; contentType: string; content: Buffer }>;
}

/**
 * 스킬 내용 지문 — 설명·본문·번들 파일(경로 + 바이트 sha256, 경로 바이트순). 스킬 저장소의 SQL 식과 같은 값이라
 * 저장된 스킬과 설치 계획의 스킬을 값으로 비교할 수 있다(하나라도 바뀌면 달라진다).
 */
export function installedSkillFingerprint(
    skill: { description: string; content: string; assets: ReadonlyArray<{ relPath: string; content: Buffer }> },
): string {
    const sha = (data: string | Buffer) => createHash('sha256').update(data).digest('hex');
    const assets = [...skill.assets]
        .sort((a, b) => Buffer.compare(Buffer.from(a.relPath), Buffer.from(b.relPath)))
        .map((a) => `${a.relPath}:${sha(a.content)}`)
        .join('\n');
    return sha(`${skill.description}\u001f${skill.content}\u001e${assets}`);
}

export interface InstalledSkillRow {
    id: string;
    name: string;
    status: string;
    componentId: string | null;
    /** 내용 지문(설명·본문·번들 파일) — `installedSkillFingerprint` 와 같은 식 */
    fingerprint: string;
    /** 저장된 도구 사용 규칙(도구 이름순) */
    toolBindings: SkillToolBinding[];
    /** 올린 적 있는 판 → 그때의 내용(올린 파일로 설치한 스킬만) */
    uploadedVersions: Record<string, string>;
    /** 모델이 스스로 부를 수 있는가 — 머리말의 `disable-model-invocation` */
    modelInvocation: ModelInvocation;
}

export interface SkillComponentStore extends ExtensionLinkedStore {
    /** 설치 — 스킬·주입 manifest·번들 파일을 호출자의 연결(트랜잭션)로 한 번에 쓴다. 실패는 던진다(부분 설치 없음) */
    insertInstalled(input: InstalledSkillInput): Promise<{ id: string }>;
    /** 업데이트 — 같은 id 를 제자리에서 바꾼다(배정·바인딩 유지, 직전 내용은 수정 이력에 남긴다) */
    replaceInstalled(id: string, input: InstalledSkillInput, replacedBy: string | null): Promise<void>;
    /** 확장에 묶인 스킬과 내용 지문 — 업데이트 계획이 새것·바뀜·그대로를 가른다 */
    listInstalled(extensionId: string): Promise<InstalledSkillRow[]>;
    /** 새 판에 없거나 선택을 푼 스킬 — 배정을 걷고 보관하며 확장 링크를 끊는다 */
    removeByIds(ids: readonly string[]): Promise<void>;
    getImportedSkill(skillId: string): Promise<ImportedSkillRow | null>;
    /** 마켓 게시 후보 — 사용자가 직접 만든 active 스킬(확장 유래 제외) */
    listExportCandidates(userId: string): Promise<ExportSkillCandidate[]>;
    getForExport(userId: string, ids: readonly string[]): Promise<ExportSkill[]>;
    getAssetsForExport(skillIds: readonly string[]): Promise<ExportSkillAsset[]>;
}

export interface CatalogTemplateInstall {
    id: string;
    displayName: string;
    description: string;
    transportType: 'stdio' | 'streamable-http';
    commandTemplate?: string;
    urlTemplate?: string;
    argsSchema: Record<string, unknown>;
    envSchema: Record<string, unknown>;
    toolAllowlist?: string[];
    /** 이전 판의 연결 필드 — 관리자가 고치지 않은 행을 지금 판으로 이관할 때 비교한다 */
    supersedes?: ReadonlyArray<{ transportType: 'stdio' | 'sse' | 'streamable-http'; commandTemplate?: string; urlTemplate?: string }>;
    defaultEnabled: boolean;
}

/** 카탈로그 템플릿이 받는 접속 값 한 칸 */
export interface McpTemplateInput {
    key: string;
    title?: string;
    description?: string;
    sensitive: boolean;
    required: boolean;
    /** 비워 두면 쓰는 값 */
    defaultValue?: string;
}

/** 실행 인자를 채운 카탈로그 템플릿 — 이대로 저장되고 실행된다 */
export interface McpServerTemplate {
    id: string;
    displayName: string;
    description: string;
    transport: 'stdio' | 'sse' | 'streamable-http';
    command: string | null;
    args: string[];
    url: string | null;
    inputs: McpTemplateInput[];
}

/** MCP 서버 정책 미리보기(§8-3)가 판정하는 연결 설정 — env 는 읽지 않는다 */
export interface McpLinkedServerConnection {
    id: string;
    extensionId: string;
    name: string;
    transport: string;
    command: string | null;
    args: unknown[] | null;
    url: string | null;
}

/** 관리자 확장 현황(M3)이 보는 MCP 서버 구성요소 — 연결 설정 값(명령·env·URL)은 싣지 않는다 */
export interface McpLinkedServerDetail {
    id: string;
    extensionId: string;
    name: string;
    status: string;
    enabled: boolean;
    transport: string;
    /** 마지막 협상 관측 — 관측 기록이 없거나(플래그 OFF·미연결) 기록 표가 없으면 null */
    negotiation: {
        authMethod: string;
        protocolEra: string | null;
        protocolVersion: string | null;
        sdkGeneration: string;
        observedAt: string;
    } | null;
}

/** 설치 엔진이 저장하는 MCP 서버 하나 */
export interface InstalledMcpServerInput {
    extensionId: string;
    userId: string;
    /** 원본 안의 서버 키 — 업데이트 때 같은 행을 찾는 열쇠(manifest_meta.serverKey) */
    serverKey: string;
    name: string;
    transportType: 'stdio' | 'sse' | 'streamable-http';
    command: string | null;
    args: string[] | null;
    url: string | null;
    /** 선언 값 + 이번에 입력한 값 */
    env: Record<string, string> | null;
    /** 암호화해 저장할 env 키 */
    sensitiveKeys: readonly string[];
    sandboxNetwork: 'full' | 'none';
    manifestMeta: Record<string, unknown>;
    /** 카탈로그 템플릿으로 설치한 서버 — 도구 노출 범위·접속 값 교체·통합 연결이 이 값으로 찾는다 */
    catalogTemplateId: string | null;
    /** true = 설치 확인이 곧 승인(바로 사용), false = draft(사용자 확인 없이 들어온 설치) */
    activate: boolean;
    /**
     * 플러그인 폴더의 스크립트를 실행하는 서버의 동봉 파일 — 해시를 확인한 내용. 저장소는 서버 행에 묶어 두고(서버를 지우면 함께 지워진다)
     * 요약을 manifest_meta.bundle 에 둔다. 없으면(null·생략) 동봉 파일이 없는 서버다 — 있던 파일은 지운다.
     */
    bundle?: InstalledMcpBundle | null;
}

/** 저장할 동봉 파일 묶음 */
export interface InstalledMcpBundle extends McpBundleMeta {
    files: Array<McpBundleFileRef & { content: Buffer }>;
}

/** 설치된 서버를 바꾼다 */
export interface ReplacedMcpServerInput extends Omit<InstalledMcpServerInput, 'name' | 'activate'> {
    /** 저장된 값을 그대로 둘 env 키(값은 저장소 밖으로 나오지 않는다) */
    keepEnvKeys: readonly string[];
    /** 같은 서버인가 — 아니면 로그인과 관리자의 브리지 허용을 걷는다 */
    sameTarget: boolean;
}

/** 확장에 묶인 MCP 서버 — env 는 값이 채워진 키 이름만 */
export interface InstalledMcpServerRow {
    id: string;
    name: string;
    status: string;
    enabled: boolean;
    serverKey: string | null;
    transport: string;
    command: string | null;
    args: string[];
    url: string | null;
    /** 저장된 그대로 — 비밀 값은 암호문, 빈 자리는 자리표시자 */
    env: Readonly<Record<string, string>>;
    sandboxNetwork: string;
    /** 네트워크 권한을 거두며 꺼 둔 서버 */
    offByPermission: boolean;
    /** 동봉 파일 묶음 지문 — 동봉 파일이 없는 서버는 null(생략) */
    bundleDigest?: string | null;
}

export interface McpServerComponentStore extends ExtensionLinkedStore {
    /** 저장된 계획을 적용할 때 관리자가 껐거나 폐기한 템플릿인지 다시 확인하고, 쓰기 트랜잭션이 끝날 때까지 행을 잠근다. */
    lockInstallableCatalogTemplate(id: string): Promise<boolean>;
    /**
     * 설치할 서버 이름 — 후보 중 비어 있는 첫 이름. 보관된 행이 잡은 이름은 그 행을 비켜 주고 쓴다(지운 뒤 다시 설치해도 이름이 같다).
     * 후보가 모두 쓰이면 마지막 후보에 번호를 붙인다.
     */
    claimName(userId: string, candidates: readonly string[]): Promise<string>;
    insertInstalled(input: InstalledMcpServerInput): Promise<{ id: string }>;
    /** 제자리 교체(사용자가 확인한 것이라 바로 쓴다) — id·이름·사용자가 끈 상태를 유지한다. 실행 설정이 그대로면 떠 있는 연결을 끊지 않아도 된다 */
    replaceInstalled(id: string, input: ReplacedMcpServerInput): Promise<{ launchChanged: boolean }>;
    listInstalled(extensionId: string): Promise<InstalledMcpServerRow[]>;
    /** 새 판에 없거나 선택을 푼 서버 — 지운다. 접속 값과 로그인 토큰도 함께 없어진다 */
    removeByIds(ids: readonly string[]): Promise<void>;
    /** 여러 확장의 MCP 서버 구성요소 + 협상 관측(있으면) — 관리자 현황용 읽기. 없으면 현황이 listLinked 로 대신한다 */
    listLinkedDetails?(extensionIds: readonly string[]): Promise<McpLinkedServerDetail[]>;
    /**
     * 여러 확장의 보관되지 않은 MCP 서버의 연결 설정(env 제외) — 관리자 MCP 서버 정책 미리보기(§8-3)가 설치 때와 같은 값으로
     * 판정하는 읽기. 응답에는 싣지 않는다(미리보기는 정규화 식별만 돌려준다). 없으면 미리보기가 MCP 판정을 건너뛴다(unavailable).
     */
    listLinkedConnections?(extensionIds: readonly string[]): Promise<McpLinkedServerConnection[]>;
    /** 사용자의 보관되지 않은 MCP 서버 이름(승인 대기 포함) — 설치 안내(스킬이 부르는 서버 유무)용 읽기. 없으면 안내를 건너뛴다 */
    listActiveNamesForUser?(userId: string): Promise<string[]>;
    /** 네트워크 권한이 닫혔다 — stdio 는 --network none, 원격은 끈다 */
    restrictNetworkForExtension(extensionId: string): Promise<{ sandboxed: number; disabled: number }>;
    /** 네트워크 권한이 열렸다 — 권한 때문에 막았던 stdio 만 되돌린다 */
    restoreNetworkForExtension(extensionId: string): Promise<number>;
    listExportCandidates(userId: string): Promise<ExportMcpServer[]>;
    getForExport(userId: string, ids: readonly string[]): Promise<ExportMcpServer[]>;
    /** 켜져 있는 카탈로그 템플릿을 실행 인자까지 채워 돌려준다 — 없거나 꺼져 있으면 null. 잘못된 인자는 McpCatalogInputError */
    renderCatalogTemplate?(id: string, args: Readonly<Record<string, string>>): Promise<McpServerTemplate | null>;
    /** 팩 카탈로그 템플릿 — 이미 있는 행(관리자 수정 포함)은 덮어쓰지 않는다 */
    installCatalogTemplate(template: CatalogTemplateInstall): Promise<void>;
    /**
     * 행의 연결 필드(transport·command·url)가 `template.supersedes` 중 하나와 정확히 같을 때만 지금 판으로 바꾼다
     * (관리자가 고친 행·지운 행은 그대로). 이름·설명·스키마·켜짐은 건드리지 않는다. 바꿨으면 true.
     */
    upgradeSupersededCatalogTemplate?(template: CatalogTemplateInstall): Promise<boolean>;
}

/** 구성요소 종류 → DB 연결에 묶이는 저장 연산 팩토리 */
export interface AddonComponentStores {
    skills?: (db: StoreDb) => SkillComponentStore;
    mcpServers?: (db: StoreDb) => McpServerComponentStore;
}

/** 그 종류를 저장하는 add-on 이 빌드에 없거나 데이터 모듈을 불러오지 못했다 */
export class ComponentStoreUnavailableError extends Error {
    constructor(readonly kind: keyof AddonComponentStores, reason: string) {
        super(`구성요소 '${kind}' 를 저장하는 add-on 데이터 모듈이 없습니다 — ${reason}`);
        this.name = 'ComponentStoreUnavailableError';
    }
}
