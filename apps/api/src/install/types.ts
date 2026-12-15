/**
 * 설치 계획 — 사람이 확인하고 그대로 적용되는 불변 내용 (설계 `docs/architecture/install.md`).
 *
 * 계획 한 건이 설치의 유일한 입력이다: 검토 화면은 계획을 보여 주고, 적용은 계획을 쓴다. 적용할 때 원본을 다시 읽지 않으므로
 * 그 사이 원본이 바뀌어도 본 것이 그대로 설치된다.
 *
 * @module install/types
 */
import type { ExtensionPermissionState } from '../config/addon-permissions';
import type { SkillToolBinding } from '../runtime-ports/component-stores';
import type { McpBundleFileRef, McpBundleMeta } from '../runtime-ports/mcp-bundle';

export type InstallComponentKind = 'skill' | 'agent' | 'mcp';

/** 이미 설치된 것과 비교한 결과 */
export type InstallChange = 'new' | 'changed' | 'same';

/** 사람에게 보일 안내 — 화면은 code 로 문구를 고르고, 모르는 code 는 message 를 그대로 보인다 */
export interface InstallNotice {
    code: string;
    message: string;
    /** 언어와 상관없이 덧붙일 값(도구 이름·날짜·주소 등) */
    detail?: string;
}

interface PlanComponentBase {
    /** `skill:<경로>` · `command:<경로>` · `agent:<경로>` · `mcp:<키>` — 선택·업데이트 대조의 열쇠 */
    id: string;
    name: string;
    description: string;
    /** 기본 선택 여부 */
    selected: boolean;
    /** 있으면 선택할 수 없다 */
    blocked?: InstallNotice;
    /** 이 구성요소에 대한 안내(호환·제한) */
    notes: InstallNotice[];
    change: InstallChange;
    /** 제자리에서 바꿀 기존 행 id(업데이트) */
    existingId: string | null;
}

export interface PlanAsset { relPath: string; contentType: string; content: string }

export interface PlanSkill extends PlanComponentBase {
    kind: 'skill';
    path: string;
    /** `commands/<이름>.md` 를 스킬로 바꾼 것 */
    fromCommand: boolean;
    /** 검증된 세션 시작 지침 — 처음 활성화할 때 개인 자동 적용에 추가한다 */
    sessionStart?: true;
    /** 저장할 본문 — 호환 안내·딸린 파일 안내까지 붙은 최종본 */
    content: string;
    category: string;
    manifest: { version: string; rawYaml: string; checksum: string };
    toolBindings: SkillToolBinding[];
    manifestMeta: Record<string, unknown>;
    assets: PlanAsset[];
}

export interface PlanAgent extends PlanComponentBase {
    kind: 'agent';
    path: string;
    systemPrompt: string;
    /** 저장할 이름 — `<확장>-<이름>` */
    storedName: string;
    /** 설치 기록에 남길 내용의 지문 — 새 판을 설치할 수 없으면 지금 설치된 것의 지문 */
    recordHash: string | null;
}

/** 설치할 때 사용자가 채우는 값(접속 키 등) */
export interface PlanMcpInput {
    key: string;
    title?: string;
    description?: string;
    sensitive: boolean;
    required: boolean;
    /** 이미 값이 있다(업데이트에서 저장된 값 유지, 붙여 넣은 설정에 들어 있던 값) — 비워 두어도 된다 */
    satisfied: boolean;
    /** 비워 두면 쓰는 값 */
    defaultValue?: string;
}

export type McpTransport = 'stdio' | 'streamable-http';

export interface PlanMcpServer extends PlanComponentBase {
    kind: 'mcp';
    serverKey: string;
    transport: McpTransport;
    command: string | null;
    args: string[];
    url: string | null;
    /** 선언에 적힌 env — 비밀 값은 싣지 않는다(입력 칸으로) */
    env: Record<string, string>;
    /** 붙여 넣은 설정에 들어 있던 비밀 값 — 암호화한 채로만 계획에 머문다 */
    sealedEnv: Record<string, string>;
    inputs: PlanMcpInput[];
    /** 업데이트 — 저장된 값을 그대로 둘 env 키 */
    keepEnvKeys: string[];
    sandboxNetwork: 'full' | 'none';
    nameCandidates: string[];
    manifestMeta: Record<string, unknown>;
    /** 카탈로그 템플릿으로 설치하는 서버 */
    catalogTemplateId: string | null;
    /**
     * 플러그인 폴더의 스크립트를 실행하는 서버 — 계획을 만들 때 고정 커밋에서 받은 동봉 파일 목록.
     * 내용은 계획 본문에 싣지 않고 내용 해시로 따로 둔다(`extension_install_blobs`) — 적용은 원본을 다시 읽지 않고 그것만 쓴다.
     */
    bundle?: PlanMcpBundle;
}

export interface PlanMcpBundle extends McpBundleMeta {
    /** 원본 안 플러그인 폴더(끝 '/' 없음, 저장소 루트면 '') — 보여 주기용 */
    root: string;
    files: McpBundleFileRef[];
}

export type PlanComponent = PlanSkill | PlanAgent | PlanMcpServer;

export type InstallSourceKind = 'git' | 'archive' | 'internal' | 'local' | 'oci' | 'package' | 'remote' | 'registry' | 'config' | 'template' | 'upload';

/** 업데이트 때 같은 원본을 다시 찾는 값 — 사람이 고른 것까지 포함한다. 자격증명은 저장하지 않는다 */
export interface StoredSourceRequest {
    url: string;
    ref: string | null;
    path: string | null;
    choice: string | null;
    catalogSubpath: string | null;
    pinEntrySha: boolean;
}

export interface InstallPlan {
    version: 1;
    source: {
        kind: InstallSourceKind;
        /** 사람이 입력한 주소(자격증명 제거) */
        address: string;
        /** 실제로 구성요소를 읽은 원본 */
        url: string;
        /** 고정 커밋(내용 해시·버전) */
        commit: string;
        /** 매니페스트·선언 경로 */
        path: string;
        trackingRef: string | null;
        request: StoredSourceRequest;
    };
    extension: {
        /** 저장할 이름 — 다른 원본이 같은 이름을 쓰고 있으면 구분이 붙는다 */
        name: string;
        /** 원본이 선언한 이름 — 업데이트 대조의 기준 */
        declaredName: string;
        version: string;
        description: string;
    };
    components: PlanComponent[];
    /** 새 판에서 사라져 적용하면 지워질 것 — `id` 는 저장된 행 */
    removals: Array<{ kind: InstallComponentKind; id: string; name: string }>;
    permissions: {
        /** 번들이 요청한 권한 — openmake-addon.json 이 없으면 null(집행 없음) */
        requested: string[] | null;
        granted: string[] | null;
        /** 이전 승인 범위를 넘어 막힌 권한 */
        blocked: string[];
        state: ExtensionPermissionState;
        reviewedNow: boolean;
    };
    /** 바꿀 기존 설치 — 적용할 때 이 값과 다르면 계획이 낡은 것이다 */
    existing: {
        extensionId: string;
        version: string;
        commit: string;
        updatedAt: string;
        permissionState: ExtensionPermissionState;
        permissionsGranted: string[] | null;
    } | null;
    mode: 'install' | 'update' | 'current';
    /** 조직 범위를 선언한 매니페스트의 새 설치가 공개될 조직(계획을 만들 때의 활성 조직). 공개하지 않으면 null */
    publishOrgId: string | null;
    /** user_extensions.manifest 에 남길 매니페스트 원문 */
    manifest: Record<string, unknown>;
    notices: InstallNotice[];
}

/** 원본 하나로 정해지지 않았다 — 이름을 골라 다시 부른다 */
export interface InstallChoices {
    name: string;
    /** path 가 있으면 이름 대신 그 경로를 골라 다시 부른다(매니페스트가 여럿인 저장소) */
    choices: Array<{ name: string; description?: string; path?: string }>;
}

/** 적용 결과(계획 행의 result) */
export interface InstallResult {
    extensionId: string;
    name: string;
    version: string;
    mode: InstallPlan['mode'];
    skills: Array<{ id: string; name: string; change: InstallChange }>;
    agents: Array<{ id: string; name: string; change: InstallChange }>;
    mcpServers: Array<{ id: string; name: string; change: InstallChange }>;
    removed: Array<{ kind: InstallComponentKind; name: string }>;
    notices: InstallNotice[];
}
