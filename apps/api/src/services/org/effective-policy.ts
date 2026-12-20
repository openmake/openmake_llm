/**
 * 유효 정책 해석 (F22 Phase C-1) — 글로벌(system_settings/env) ⊕ 활성 조직 정책.
 *
 * 병합 규칙은 config/org-policy-registry.ts 머리말. 조직 정책 조회는 org 단위 60초 캐시(fail-open:
 * 실패 시 글로벌만). 소비처: provider-gate(외부 모델), 에이전트 작업 시작·재개(승인 하한 — services/agent-task/org-approval-floor),
 * 채팅 도구 승인(chat-approval), 카탈로그 설치(허용 서버).
 *
 * @module services/org/effective-policy
 */
import { createLogger } from '../../utils/logger';
import { parseBrowserSitePolicy, type BrowserSitePolicy } from '@openmake/config';
import { getConfig } from '../../config/env';
import { resolveExternalModelPolicy, type ExternalModelPolicy } from '../../config/external-model-policy';
import { APPROVAL_POLICY_STRICTNESS, ORG_POLICY_KEYS, ORG_POLICY_SCHEMAS, type OrgPolicyKey } from '../../config/org-policy-registry';
import { ORG_CONTEXT } from '../../config/runtime-limits';
import { parseExtensionSourcePolicy, type ExtensionSourcePolicyLayer } from '../../config/extension-source-policy';
import { parseExtensionMcpServerPolicy, type ExtensionMcpServerPolicyLayer } from '../../config/extension-mcp-server-policy';
import type { TaskSandboxApprovalPolicy } from '../../config/task-sandbox';
import type { RoleModelFallbackMode } from '../../config/role-model-fallback';
import { activeOrgForStrict, membershipsForStrict, type OrgContext } from './membership-cache';

const logger = createLogger('EffectivePolicy');

export interface OrgPolicySet {
    externalModel?: ExternalModelPolicy;
    approvalPolicyMin?: TaskSandboxApprovalPolicy;
    mcpAllowedServers?: string[];
    addonAllowlist?: string[];
    browserSite?: BrowserSitePolicy;
    /** 확장 원본 정책 조직 층 — 깨진 값도 전부 차단 층으로 남긴다(fail-closed) */
    extensionSource?: ExtensionSourcePolicyLayer;
    /** 확장 MCP 서버 정책 조직 층(§8-3) — 깨진 값도 전부 차단 층으로 남긴다(fail-closed) */
    extensionMcpServer?: ExtensionMcpServerPolicyLayer;
    /** 역할 모델 전환 방식 하한(config/role-model-fallback) */
    roleModelFallbackMin?: RoleModelFallbackMode;
}

export interface EffectivePolicy {
    externalModel: ExternalModelPolicy;
    /** undefined = 하한 없음 */
    approvalPolicyMin?: TaskSandboxApprovalPolicy;
    /** undefined = 제한 없음 */
    mcpAllowedServers?: string[];
    /** undefined = 제한 없음(전 add-on 사용 가능). 값이 있으면 그 목록만 사용권이 있다. */
    addonAllowlist?: string[];
    /** 로컬 브라우저 사이트 허용 목록(Companion P2) — 비어 있으면 모든 입력이 승인 대상 */
    browserSite: BrowserSitePolicy;
    /** 확장 원본 정책의 **조직 층**(전역 층은 소비처가 따로 읽어 층으로 겹친다) — undefined = 조직 층 없음 */
    extensionSource?: ExtensionSourcePolicyLayer;
    /** 확장 MCP 서버 정책의 **조직 층**(§8-3) — undefined = 조직 층 없음 */
    extensionMcpServer?: ExtensionMcpServerPolicyLayer;
    /** 역할 모델 전환 방식 하한 — undefined = 하한 없음(사용자 설정·관리자 기본값 그대로). 병합은 소비처가 더 엄격한 쪽으로(config/role-model-fallback) */
    roleModelFallbackMin?: RoleModelFallbackMode;
    orgId: string | null;
}

/** PURE: 저장 행 → 검증된 조직 정책 집합(잘못된 값은 무시). */
export function parseOrgPolicyRows(rows: Array<{ key: string; value: unknown }>): OrgPolicySet {
    const out: OrgPolicySet = {};
    for (const row of rows) {
        if (row.key === ORG_POLICY_KEYS.EXTENSION_SOURCE_POLICY) {
            out.extensionSource = parseExtensionSourcePolicy(row.value, 'organization');
            continue;
        }
        if (row.key === ORG_POLICY_KEYS.EXTENSION_MCP_SERVER_POLICY) {
            out.extensionMcpServer = parseExtensionMcpServerPolicy(row.value, 'organization');
            continue;
        }
        const schema = ORG_POLICY_SCHEMAS[row.key as OrgPolicyKey];
        if (!schema) continue;
        const parsed = schema.safeParse(row.value);
        if (!parsed.success) continue;
        if (row.key === ORG_POLICY_KEYS.EXTERNAL_MODEL_POLICY) {
            const v = parsed.data as { allow?: string[]; deny?: string[] };
            out.externalModel = { allow: v.allow ?? [], deny: v.deny ?? [] };
        } else if (row.key === ORG_POLICY_KEYS.TOOL_APPROVAL_POLICY_MIN) {
            out.approvalPolicyMin = parsed.data as TaskSandboxApprovalPolicy;
        } else if (row.key === ORG_POLICY_KEYS.MCP_ALLOWED_SERVERS) {
            const list = parsed.data as string[];
            if (list.length > 0) out.mcpAllowedServers = list;
        } else if (row.key === ORG_POLICY_KEYS.ADDON_ALLOWLIST) {
            const list = parsed.data as string[];
            if (list.length > 0) out.addonAllowlist = list;
        } else if (row.key === ORG_POLICY_KEYS.BROWSER_SITE_POLICY) {
            out.browserSite = parseBrowserSitePolicy(parsed.data);
        } else if (row.key === ORG_POLICY_KEYS.ROLE_MODEL_FALLBACK_MIN) {
            out.roleModelFallbackMin = parsed.data as RoleModelFallbackMode;
        }
    }
    return out;
}

/** PURE: deny 는 합집합, allow 는 둘 다 있으면 교집합·한쪽만 있으면 그쪽. */
export function mergeExternalModelPolicy(global: ExternalModelPolicy, org?: ExternalModelPolicy): ExternalModelPolicy {
    if (!org) return global;
    const deny = Array.from(new Set([...global.deny, ...org.deny]));
    let allow: string[];
    if (global.allow.length > 0 && org.allow.length > 0) {
        const g = new Set(global.allow.map((x) => x.toLowerCase()));
        allow = org.allow.filter((x) => g.has(x.toLowerCase()));
        // 교집합이 비면 "아무것도 허용 안 함" 이 돼야 한다 — 빈 allow 는 전부 허용이므로 불가능 패턴으로 대체
        if (allow.length === 0) allow = ['__none__'];
    } else {
        allow = global.allow.length > 0 ? global.allow : org.allow;
    }
    return { allow, deny };
}

/** PURE: 요청 승인 정책과 조직 하한 중 더 엄격한 쪽. */
export function strictestApprovalPolicy(
    requested: TaskSandboxApprovalPolicy | undefined,
    min: TaskSandboxApprovalPolicy | undefined,
): TaskSandboxApprovalPolicy | undefined {
    if (!min) return requested;
    if (!requested) return min;
    return APPROVAL_POLICY_STRICTNESS[requested] >= APPROVAL_POLICY_STRICTNESS[min] ? requested : min;
}

interface Entry { at: number; value: OrgPolicySet }
const orgPolicyCache = new Map<string, Entry>();

/** 조직 정책 묶음 (60초 캐시) — 조회 실패는 예외(실패는 캐시하지 않는다). */
async function orgPolicySetFor(orgId: string, now: number): Promise<OrgPolicySet> {
    const hit = orgPolicyCache.get(orgId);
    if (hit && now - hit.at < ORG_CONTEXT.CACHE_TTL_MS) return hit.value;
    const { OrganizationPolicyRepository } = await import('../../data/repositories/organization-policy-repository');
    const { getPool } = await import('../../data/models/unified-database');
    const rows = await new OrganizationPolicyRepository(getPool()).list(orgId);
    const value = parseOrgPolicyRows(rows);
    orgPolicyCache.set(orgId, { at: now, value });
    return value;
}

/** PURE: 사이트 허용 목록 병합 — deny 합집합, allow 는 둘 다 있으면 교집합 · 한쪽만 있으면 그쪽(외부 모델 정책과 같은 규칙). */
export function mergeBrowserSitePolicy(global: BrowserSitePolicy, org?: BrowserSitePolicy): BrowserSitePolicy {
    if (!org) return global;
    const deny = Array.from(new Set([...global.deny, ...org.deny]));
    const allow = global.allow.length > 0 && org.allow.length > 0
        ? org.allow.filter((x) => global.allow.includes(x)) // 교집합이 비면 빈 목록 = 모든 입력이 승인 대상(가장 엄격)
        : (global.allow.length > 0 ? global.allow : org.allow);
    return { allow, deny };
}

/** 정책 변경 직후 무효화. orgId 생략 시 전체. */
export function clearOrgPolicyCache(orgId?: string): void {
    if (orgId === undefined) orgPolicyCache.clear(); else orgPolicyCache.delete(orgId);
}

/**
 * 요청 사용자의 유효 정책 — 활성 조직이 없으면 글로벌 그대로.
 * 조직 조회가 실패하면 글로벌만 적용한다(fail-open — 조직은 선택 구조라 장애가 채팅·작업을 막지 않는다).
 * "확인하지 못하면 막아야" 하는 판정(add-on 사용권)은 `resolveEffectivePolicyStrict` 를 쓴다.
 */
export async function resolveEffectivePolicy(userId: string | undefined, now: number = Date.now()): Promise<EffectivePolicy> {
    let org: OrgContext | null;
    try {
        org = await activeOrgForStrict(userId, now);
    } catch (e) {
        logger.warn('활성 조직 조회 실패 (fail-open: 글로벌만 적용):', e);
        org = null;
    }
    let set: OrgPolicySet = {};
    if (org) {
        try {
            set = await orgPolicySetFor(org.orgId, now);
        } catch (e) {
            logger.warn('조직 정책 조회 실패 (fail-open: 글로벌만 적용):', e);
        }
    }
    return mergeEffectivePolicy(org, set);
}

/** 조직 축을 확인하지 못하면(활성 조직·멤버십·조직 정책 조회 실패) 예외 — 호출부가 '확인 불가'로 막는다. */
export async function resolveEffectivePolicyStrict(userId: string | undefined, now: number = Date.now()): Promise<EffectivePolicy> {
    const org = await activeOrgForStrict(userId, now);
    return mergeEffectivePolicy(org, org ? await orgPolicySetFor(org.orgId, now) : {});
}

/**
 * 지정한 조직 기준의 유효 정책 — 사용자의 지금 활성 조직과 무관하다(조직 자원 작업의 재검사용).
 * 그 조직의 멤버가 아니면 null. 조회 실패는 예외.
 */
export async function resolveOrgPolicyStrict(userId: string, orgId: string, now: number = Date.now()): Promise<EffectivePolicy | null> {
    const membership = (await membershipsForStrict(userId, now)).find((m) => m.orgId === orgId);
    if (!membership) return null;
    return mergeEffectivePolicy({ orgId, orgRole: membership.role }, await orgPolicySetFor(orgId, now));
}

function mergeEffectivePolicy(org: OrgContext | null, set: OrgPolicySet): EffectivePolicy {
    const global = resolveExternalModelPolicy(getConfig().externalModelPolicy);
    const globalSite = parseBrowserSitePolicy(getConfig().browserSitePolicy);
    if (!org) return { externalModel: global, browserSite: globalSite, orgId: null };
    return {
        externalModel: mergeExternalModelPolicy(global, set.externalModel),
        approvalPolicyMin: set.approvalPolicyMin,
        mcpAllowedServers: set.mcpAllowedServers,
        addonAllowlist: set.addonAllowlist,
        browserSite: mergeBrowserSitePolicy(globalSite, set.browserSite),
        extensionSource: set.extensionSource,
        extensionMcpServer: set.extensionMcpServer,
        roleModelFallbackMin: set.roleModelFallbackMin,
        orgId: org.orgId,
    };
}
