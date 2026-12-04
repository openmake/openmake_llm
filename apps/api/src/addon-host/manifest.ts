/**
 * Add-on 매니페스트 `openmake-addon.json` — 설치·활성화 단위의 신원과 호환 범위 (Add-on 전환 P2, 2026-09-18).
 *
 * 소비처는 내장 add-on 발견(`builtinAddonManifestSchema`)과 설치형 번들 검증(`parseInstallableAddonManifest`)이다.
 * 설치형의 구성요소(skills·mcp·agents) 해석은 기존 Agent Plugins v1 경로
 * (`agents/git-ingest/extension-manifest-validator.ts` 의 plugin.json)가 맡고, 이 파일은 그 위에 얹는
 * 식별·호환·범위 축만 정의한다. `server`·`ui` 구성요소는 받지 않는다 — 설치형의 인프로세스 코드 로딩은
 * 열지 않았다(strict 로 거절). `migrations` 는 2026-09-19 부터 받는다(add-on 전용 스키마, 네임스페이스 분리).
 *
 * @module addon-host/manifest
 */
import { z } from 'zod';
import { ADDON_PERMISSION_VALUES } from '../config/addon-permissions';

export const ADDON_MANIFEST_FILENAME = 'openmake-addon.json';

const ADDON_ID_PATTERN = /^[a-z0-9][a-z0-9.-]*$/;

export const ADDON_SCOPES = ['system', 'organization', 'user'] as const;
/** 매니페스트 `defaultState` 값 — 설치 표의 의도(`desired_state`)와 같은 두 값 */
export const ADDON_DEFAULT_STATES = ['enabled', 'disabled'] as const;
export type AddonDefaultState = typeof ADDON_DEFAULT_STATES[number];
/** 전용 라우트 마운트 경로 — `/` 로 나뉜 세그먼트가 영문·숫자·`_`·`-` 이거나 경로 매개변수(`:name`) */
export const MOUNT_PATH_PATTERN = /^(?:\/(?::[A-Za-z][A-Za-z0-9_]*|[A-Za-z0-9_-]*))+$/;

export const ADDON_KINDS = ['content', 'integration', 'runtime'] as const;

/**
 * 코드 진입점 참조 — `<모듈 경로>#<export 이름>`(export 생략 시 default). 모듈 경로는 add-on 코드 디렉토리
 * (`src/addons/<id>/`) 기준이고 소문자·숫자·하이픈·점으로 된 세그먼트만 받는다(`..`·절대 경로 불가).
 * ⚠️ **레포에 코드가 있는 내장 add-on 전용**이다 — 설치형 확장의 매니페스트에 있으면 설치를 거절한다
 * (인프로세스 코드 로딩은 열지 않았다, 아래 `parseInstallableAddonManifest`).
 */
const entryRefSchema = z.string().max(200).regex(/^[a-z0-9-]+(\.[a-z0-9-]+)*(\/[a-z0-9-]+(\.[a-z0-9-]+)*)*(#[A-Za-z_][A-Za-z0-9_]*)?$/);

const addonEntrySchema = z.object({
    /**
     * 런타임 구현 등록 — Base 포트(`runtime-ports/*`)에 구현을 꽂는 부팅 함수(`() => Promise<void>`).
     * 호스트가 팩 설치보다 **먼저** 부른다(스킬·도구 런타임이 서야 그 뒤 단계가 의미를 갖는다).
     */
    runtime: entryRefSchema.optional(),
    /** 채팅 턴 통합 (services/chat-service/turn-integrations.ts `ChatTurnIntegration`) */
    chatIntegration: entryRefSchema.optional(),
    /** 채팅 모드 (services/chat-service/chat-modes.ts `ChatModeExtension`) */
    chatMode: entryRefSchema.optional(),
    /** 설정·API key 스코프·도구 위험 등급 기여 (addon-host/contributions.ts `AddonContribution`) */
    contributions: entryRefSchema.optional(),
    /**
     * 데이터 의무(내보내기·사용자 삭제·메모리 격리·보존 정리 — runtime-ports/data-data.ts `AddonDataModule`).
     * 다른 진입점과 달리 **꺼진 add-on 도** 불러온다(addon-host/data-data.ts) — 런타임 없이 SQL 만 쓰는 가벼운 모듈로.
     */
    data: entryRefSchema.optional(),
    /**
     * 별도 프로세스 worker — Base 진입점(`workers/<이름>.ts`)이 이름으로 찾아 부른다(`addon-host/worker-entry.ts`).
     * 이름은 PM2 앱·진입점 파일과 짝인 계약이다(Base 코드에 add-on id 를 쓰지 않으려고 이름으로 찾는다).
     */
    workers: z.array(z.object({
        name: z.string().min(2).max(40).regex(/^[a-z][a-z0-9-]*$/),
        module: entryRefSchema,
    }).strict()).max(5).optional(),
    /** 전용 라우트 — `within: 'v1'` 은 v1 라우터(API 키 인증·스코프·rate limit 뒤) 안에 건다 */
    routes: z.array(z.object({
        // 경로 매개변수 세그먼트(`/:id`)도 받는다 — Base 라우트 사이의 한 경로만 add-on 이 가질 때(§8-2 공유 토글). 종전 형식은 그대로 통과
        mountPath: z.string().min(1).max(200).regex(MOUNT_PATH_PATTERN),
        module: entryRefSchema,
        within: z.enum(['v1']).optional(),
    }).strict()).max(20).optional(),
}).strict();

export const addonManifestSchema = z.object({
    id: z.string().min(1).max(120).regex(ADDON_ID_PATTERN),
    name: z.string().min(1).max(120),
    version: z.string().min(1).max(40),
    description: z.string().max(500).optional(),
    requires: z.object({
        openmake: z.string().min(1).max(80),
        /**
         * 이 add-on 이 제대로 도는 데 필요한 **모델 역량** (2026-09-19, S3). 모델 프로필
         * (`config/model-profiles.ts`)과 정적으로 대조한다 — 턴마다 LLM 에게 묻지 않는다(A형 금지).
         * 미충족이면 부팅 로그·관리자 화면이 충족 후보를 안내하고, 후보가 없으면 명시적으로 알린다.
         */
        model: z.object({
            /** 최소 컨텍스트 토큰 */
            minContext: z.number().int().min(1).max(10_000_000).optional(),
            /** 도구 호출 필요 */
            tools: z.boolean().optional(),
            /** 비전(이미지 입력) 필요 */
            vision: z.boolean().optional(),
        }).strict().optional(),
        /** 요구하는 capability 계약 버전(P02) — Registry 가 지원하는 버전과 다르면 그 add-on 을 제외한다 */
        capabilityContract: z.literal(1).optional(),
    }),
    scope: z.enum(ADDON_SCOPES),
    /**
     * content = 스킬·에이전트 정의를 싣는 팩, integration = 코드가 레포에 있는 통합 기능,
     * runtime = Base 포트에 구현을 꽂는 실행 런타임(스킬·도구). 생략하면 content
     */
    kind: z.enum(ADDON_KINDS).optional(),
    /** 로드 순서(작을수록 먼저) — "첫 건이 이기는" 확장점(첫 턴 도구 강제·모드 선점)의 우선순위. 같으면 id 순 */
    order: z.number().int().min(0).max(100000).optional(),
    /** 기존 설치형 매니페스트의 호환성을 위해 허용하는 시스템 스킬 경로 필드. */
    skillSourcePath: z.string().min(3).max(200).optional(),
    components: z.object({
        /** 설치형 번들의 스킬 위치 표기. 내장 add-on 은 거절한다(`builtinAddonManifestSchema`). */
        skills: z.string().optional(),
        agents: z.string().optional(),
        mcp: z.string().optional(),
        /** MCP 카탈로그 템플릿 목록 JSON (addon-host/pack-catalog.ts) */
        mcpCatalog: z.string().optional(),
        data: z.string().optional(),
        /** 에이전트 id → 키워드 라우팅 어휘 텍스트 JSON (agents/enhanced-keywords.ts) */
        routingVocabulary: z.string().optional(),
        /**
         * 이 add-on 전용 스키마의 마이그레이션 디렉토리(기본 `./migrations`) — 켜졌을 때만 적용되고
         * `migration_versions.version` 은 `addon:<id>:NNN` 네임스페이스를 쓴다 (2026-09-19, §10-5).
         * add-on 이 설치되지 않은 DB 에는 그 테이블이 아예 없다. **코어 테이블은 여기 두지 않는다.**
         */
        migrations: z.string().optional(),
        /**
         * 이 add-on 의 골든 eval 케이스 JSON(기본 `./evals.json`) — 켜졌을 때만 Base 골든셋에 합류한다.
         * "이 팩은 이 모델에서 검증됨" 을 팩과 함께 다니게 하려는 것이다 (2026-09-19, S3).
         */
        evals: z.string().optional(),
    }).strict(),
    entry: addonEntrySchema.optional(),
    /**
     * 이 add-on 이 Registry 에 게시하는 capability ID 목록(P02). 호스트가 부팅 전 소유권을 사전 검사하고(같은 ID 두 add-on
     * → 양쪽 거절, Base 예약 ID → 그 add-on 거절), 런타임 등록 결과가 이 목록과 정확히 일치해야 게시된다.
     */
    provides: z.object({
        capabilities: z.array(z.string().min(3).max(64).regex(/^[a-z][a-z0-9]*(\.[a-z][a-z0-9_]*)+$/)).max(32),
    }).strict().optional(),
    /**
     * 이 add-on 이 요구하는 권한 — 어휘는 `config/addon-permissions.ts`(집행 지점이 있는 값만).
     * 모르는 값은 거절한다: 선언만 있고 아무것도 막지 않는 권한을 받아 주면 거짓 안심이 된다.
     */
    permissions: z.array(z.enum(ADDON_PERMISSION_VALUES)).max(20).optional(),
    /**
     * 설치 표(`addon_installations`)에 **처음 들어갈 때**의 상태(2026-11-27, 마켓플레이스 계획 v3.4 A1). 생략하면 `enabled`(종전 동작).
     * `disabled` 면 첫 발견 시 꺼진 채 기록되고 관리자가 `/admin/addons` 에서 켠다 — 이미 있는 행은 건드리지 않는다
     * (발견 upsert 가 state 를 덮지 않는 규칙 그대로). 행이 없거나 아직 읽지 못한 동안의 켜짐 판정도 이 값을 따른다(fail-closed).
     * env `ADDON_BUILTIN_DISABLED` 가 이 값보다 우선한다.
     */
    defaultState: z.enum(ADDON_DEFAULT_STATES).optional(),
    entitlement: z.object({ sku: z.string().min(1).max(120) }).optional(),
}).strict();

export type AddonManifest = z.infer<typeof addonManifestSchema>;

/**
 * 내장 add-on 매니페스트 — 공통 계약에 내장 전용 제약을 더한다.
 * 내장 add-on 의 스킬 설치기는 없어졌다(2026-12-04). `components.skills` 를 받아 주면 선언한 스킬이 아무 오류 없이
 * 설치되지 않으므로 발견 단계에서 거절한다(`invalidBuiltinAddons()` 로 드러난다). 설치형 번들은 이 필드를 동봉한
 * 공개 팩이 있어 `addonManifestSchema` 그대로 받는다 — 설치형의 스킬은 plugin.json·디렉토리 탐색이 찾는다.
 */
export const builtinAddonManifestSchema = addonManifestSchema.superRefine((manifest, ctx) => {
    if (manifest.components.skills !== undefined) {
        ctx.addIssue({
            code: 'custom',
            path: ['components', 'skills'],
            message: '내장 add-on 은 스킬을 싣지 않는다 — 시스템 스킬은 Base 시더가, 그 밖의 스킬은 확장 설치가 들인다',
        });
    }
});

/**
 * 설치형 확장(Git·ZIP·마켓플레이스)에 동봉된 `openmake-addon.json` 검증 — 내장 add-on 과 **같은 계약**을 쓴다.
 * 구성요소 해석은 기존 plugin.json 경로가 그대로 맡고, 여기서는 호환 범위와 설치형에 허용되지 않는 선언만 본다:
 * 코드 진입점(`entry`)과 system 범위는 레포에 코드가 있는 내장 add-on 만 가질 수 있다. 반환값은 거절 사유(빈 배열 = 통과).
 */
export function parseInstallableAddonManifest(jsonText: string, appVersion: string): { errors: string[]; manifest?: AddonManifest } {
    let raw: unknown;
    try { raw = JSON.parse(jsonText); } catch { return { errors: ['JSON 파싱 실패'] }; }
    const parsed = addonManifestSchema.safeParse(raw);
    if (!parsed.success) return { errors: parsed.error.issues.map(i => `${i.path.join('.') || '(root)'} ${i.message}`) };
    const errors: string[] = [];
    if (parsed.data.entry) errors.push('entry: 설치형 add-on 은 인프로세스 코드 진입점을 선언할 수 없다 (코드 확장은 MCP 서버로)');
    if (parsed.data.scope === 'system') errors.push('scope: 설치형 add-on 은 system 범위를 가질 수 없다');
    if (!satisfiesOpenmakeRange(appVersion, parsed.data.requires.openmake)) {
        errors.push(`requires.openmake: 현재 버전 ${appVersion} 이 요구 범위 '${parsed.data.requires.openmake}' 밖`);
    }
    return { errors, ...(errors.length === 0 ? { manifest: parsed.data } : {}) };
}

/**
 * `requires.openmake` 범위 판정 — `>=a.b.c <x.y.z` 형태의 비교식 나열만 지원한다(semver 라이브러리 미도입).
 * 해석할 수 없는 식은 불충족으로 본다(조용히 통과시키지 않는다).
 */
export function satisfiesOpenmakeRange(version: string, range: string): boolean {
    const toNums = (v: string): number[] | null => {
        const m = /^(\d+)\.(\d+)\.(\d+)/.exec(v);
        return m ? [Number(m[1]), Number(m[2]), Number(m[3])] : null;
    };
    const cmp = (a: number[], b: number[]): number => a[0] - b[0] || a[1] - b[1] || a[2] - b[2];
    const current = toNums(version);
    if (!current) return false;
    const tests: Readonly<Record<string, (c: number) => boolean>> = {
        '>=': c => c >= 0, '>': c => c > 0, '<=': c => c <= 0, '<': c => c < 0, '=': c => c === 0,
    };
    const parts = range.trim().split(/\s+/).filter(Boolean);
    if (parts.length === 0) return false;
    return parts.every(part => {
        const m = /^(>=|<=|>|<|=)(\d+\.\d+\.\d+)$/.exec(part);
        const bound = m ? toNums(m[2]) : null;
        return !!m && !!bound && tests[m[1]](cmp(current, bound));
    });
}
