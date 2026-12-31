/**
 * 배정된 스킬의 조회 — manifest 본문을 시스템 프롬프트 블록으로 만들고, 도구 바인딩을 읽는다.
 *
 * skill-manager.ts 가 Gate 3(600줄)에 닿아 분리했다 (2026-12-31). DB 연결(Pool)과 스킬 조회는 SkillManager 가 넘긴다 —
 * 이 파일은 Base 의 DB 싱글톤을 직접 가져오지 않는다.
 *
 * @module addons/skill-runtime/skill-manifest-prompt
 */
import type { Pool } from 'pg';
import { createLogger } from '../../utils/logger';
import { SKILL_MANIFEST_INJECT_MAX_CHARS, SKILL_MANIFEST_PER_SKILL_MAX_CHARS } from '../../config/runtime-limits';
import { AGENT_PERSONA_SKILL_ID_PREFIX } from './data/skill-repository';
import type { AgentSkill, SkillSearchOptions, SkillSearchResult } from './data/skill-repository';
import { assignmentVisibleSql } from './data/skill-authz';
import { SKILL_VERSION_LATEST_ORDER_SQL } from './data/skill-manifest-sync';
import { isModelInvocationDisabled, modelInvocationSql } from './model-invocation';
import { skillCallNames } from './skill-call-names';
import { recordSkillUsage } from './skill-usage-log';
import { filterByAddonEntitlement } from './skill-entitlement-filter';
import { shouldInjectManifestSkill } from './manifest-injection-filter';
import { planManifestInjection, buildManifestOfferBlock, manifestYamlField } from './manifest-injection-plan';
import { clipText, MAX_SKILL_CONTENT_LENGTH } from './skill-load-text';
import { matchesSkillTriggers, readMetaTriggers } from './skill-triggers';

/** 로그 이름은 나누기 전 그대로 — 운영 로그를 찾던 이름이 바뀌지 않게 */
const logger = createLogger('SkillManager');

/** SkillManager 가 넘기는 것 */
export interface ManifestPromptSource {
    pool: Pool;
    /** 모델이 load_skill 로 부를 수 있는 스킬 */
    searchCallable: (userId?: string, opts?: Pick<SkillSearchOptions, 'omitContent'>) => Promise<SkillSearchResult>;
    /** 사용자가 개인 지정한 스킬 */
    getUserSkills: (userId: string) => Promise<AgentSkill[]>;
}

/**
 * 활성화된 skill 의 단일 도구 binding row.
 * @see services/chat-service/tool-merger.ts 의 동일 타입
 */
export interface ActiveSkillBinding {
    skill_id: string;
    skill_version: string;
    tool_name: string;
    binding_mode: 'required' | 'allowed' | 'denied';
}

/**
 * Manifest 모델 (021 마이그레이션) 의 prompt_md 를 시스템 프롬프트 블록으로 구성.
 *
 * 활성화 기준 = `getActiveSkillBindings` 와 동일 (agent + global + user:{userId}).
 * 같은 skill 의 최신 version 만 사용.
 *
 * manifest 테이블 부재 시 null 반환 (graceful) — system-prompt 가 legacy
 * `buildSkillPrompt` 로 fallback.
 *
 * @returns prompt - 주입할 스킬 컨텍스트, skillNames - 실제로 주입된 스킬 이름(없으면 id).
 *
 * 종전에는 프롬프트 문자열만 돌려주고 어떤 스킬이 붙었는지는 버렸다. 그 탓에 호출부
 * (system-prompt)의 skillNames 가 항상 비었고 onSkillsActivated 콜백이 한 번도 호출되지
 * 않아 프론트의 "스킬 활성화" 표시가 뜨지 않았다(2026-08-02 실측: 21/21 주입인데 이름 0개).
 */
export async function buildManifestPrompt(
    source: ManifestPromptSource,
    agentId: string, userId?: string, agentCategory?: string, query?: string,
    options: { offerOnOverflow?: boolean } = {},
): Promise<{ prompt: string; skillNames: string[] } | null> {
    const params: unknown[] = [agentId, '__global__'];
    let userClause = '';
    if (userId) {
        userClause = ' OR asa.agent_id = $3';
        params.push(`user:${userId}`);
    }

    // agent_skills.status='active' 게이트 — git-ingest 가 draft 시점에 manifest 를 함께
    // 만들므로(2026-08-16 근본 개선) 승인 전 draft·확장 제거/업데이트로 archived 된
    // 스킬의 잔존 manifest 가 주입되지 않게 막는다. 할당된 manifest 는 전부
    // agent_skills 행을 가진다(git-ingest 동시 INSERT).
    //
    // 같은 스킬이 여러 배정(에이전트 + __global__ + user:)으로 중복 조회되면 DISTINCT ON 으로
    // 스킬당 1행만 남기되 **비-global 배정 행을 우선**한다 — global 행이 남으면 카테고리
    // 필터가 다시 걸려 명시 배정이 무시된다. LIMIT 은 dedupe 뒤에 걸어 중복 행이 15 슬롯을
    // 소모하지 않게 한다 (2026-08-30 — 종전엔 JS dedupe 가 priority 순 첫 행을 남겼고 LIMIT 이 먼저였다).
    const sql = `
        SELECT id, name, version, prompt_md, manifest_yaml, assigned_to, addon_id
        FROM (
            SELECT DISTINCT ON (sm.id)
                sm.id, sm.version, sm.prompt_md, sm.manifest_yaml,
                asa.agent_id AS assigned_to, asa.priority, ags.addon_id, ags.name
            FROM skill_manifests sm
            INNER JOIN agent_skill_assignments asa ON asa.skill_id = sm.id
            INNER JOIN agent_skills ags ON ags.id = sm.id AND ags.status = 'active'
            WHERE (asa.agent_id = $1 OR asa.agent_id = $2${userClause})
              AND ${assignmentVisibleSql('asa', 'ags')}
              AND ${modelInvocationSql('ags', 'enabled')}
              AND sm.version = (
                  SELECT version FROM skill_manifests WHERE id = sm.id
                  ORDER BY ${SKILL_VERSION_LATEST_ORDER_SQL} LIMIT 1
              )
            ORDER BY sm.id, (asa.agent_id = $2) ASC, asa.priority DESC NULLS LAST
        ) dedup
        ORDER BY priority DESC NULLS LAST, id ASC
        LIMIT 15
    `;
    let rows: Array<{ id: string; name: string; version: string; prompt_md: string; manifest_yaml: string; assigned_to: string; addon_id: string | null }>;
    try {
        const result = await source.pool.query<(typeof rows)[number]>(sql, params);
        rows = result.rows;
    } catch (e) {
        logger.debug('skill_manifests 조회 실패 (021 마이그레이션 미적용?) — null', e);
        return null;
    }
    if (rows.length === 0) return null;

    // 사용권(entitlement) 게이트 — 팩 스킬은 그 add-on 이 켜져 있고 조직 정책 `ADDON_ALLOWLIST` 에
    // 들어 있을 때만 주입한다(조직이 허용 목록을 둔 경우에만 걸린다 — add-on 은 전부 무료). 판정은 분리 모듈에.
    rows = await filterByAddonEntitlement(rows, userId);
    if (rows.length === 0) return null;

    // 주입 필터 — manifest-injection-filter.ts (순수): triggers 게이트 + `__global__` 배정만
    // 카테고리 필터. 에이전트/개인 명시 배정은 카테고리와 무관하게 주입한다 (2026-08-29 정정 —
    // 종전엔 명시 배정도 걸러 user 3 의 ecc 스킬이 배정돼 있어도 한 번도 주입되지 않았다).
    const filtered = rows.filter(r => shouldInjectManifestSkill(
        { id: r.id, manifestYaml: r.manifest_yaml, assignedTo: r.assigned_to },
        { agentId, agentCategory, query },
    ));
    if (filtered.length === 0) return null;

    // 주입 합계 상한 (프롬프트 다이어트 2026-09-05) — manifest-injection-plan.ts (순수): 페르소나 우선, 넘치면
    // 모델 선택(후보 목록 → load_skill) 또는 종전 결정적 규칙(순서대로 담고 나머지 건너뜀).
    // 모델이 load_skill 로 부르는 이름 — 조회(findSkillsByNames)가 보는 저장 이름이라야 부를 수 있다. 이름이 겹치면 가르는 이름
    // 조회에 없는 것(카탈로그 상한 밖, 조회 실패)은 부르라고 알리지 않는다 — 저장 이름으로 부르면 이름이 같은 다른 스킬이 열린다
    const callable = await source.searchCallable(userId, { omitContent: true }).then((r) => r.skills, (e: unknown): AgentSkill[] => {
        logger.warn(`부를 수 있는 스킬 조회 실패 — load_skill 안내 없이 배정된 본문만 싣는다: ${e instanceof Error ? e.message : String(e)}`);
        return [];
    });
    const callableIds = new Set(callable.map((s) => s.id));
    const callNames = skillCallNames(callable, userId);
    const nameOf = (r: { id: string; name: string }): string => callNames.get(r.id) ?? (r.name || r.id);
    const plan = planManifestInjection(filtered, {
        maxChars: SKILL_MANIFEST_INJECT_MAX_CHARS, perSkillMaxChars: SKILL_MANIFEST_PER_SKILL_MAX_CHARS,
        offerOnOverflow: options.offerOnOverflow === true,
        isPersona: (r) => r.id === AGENT_PERSONA_SKILL_ID_PREFIX + r.assigned_to,
        canLoad: (r) => callableIds.has(r.id),
        nameOf,
    });
    const injectedRows = plan.injected;
    if (plan.skipped.length > 0) logger.info(`manifest 주입 상한(${SKILL_MANIFEST_INJECT_MAX_CHARS}자) — agent=${agentId} 주입 ${injectedRows.length}개(${plan.injectedChars}자), 건너뜀: ${plan.skipped.map(r => r.id).join(', ')}`);
    if (plan.withheld.length > 0) logger.info(`load_skill 로 열 수 없어 후보에서 뺀 스킬 — agent=${agentId}: ${plan.withheld.map(r => r.id).join(', ')}`);
    const blocks = injectedRows.map(r => {
        const safeName = nameOf(r).replace(/[<>"&]/g, '');
        return `<skill_context name="${safeName}">\n${r.prompt_md}\n</skill_context>`;
    });
    const skillNames = injectedRows.map(r => manifestYamlField(r.manifest_yaml, 'name') || r.name || r.id);

    // 사용 기록 — 주입된 스킬 id/version (개인 union 분은 아래서 추가)
    const injected: Array<{ skillId: string; skillVersion?: string }> = injectedRows.map(r => ({ skillId: r.id, skillVersion: r.version }));

    // 개인 지정(user-assign) 스킬 중 manifest 미보유분 union — 확장 설치 스킬 등은
    // agent_skills 에만 존재하는데, manifest 스킬이 하나라도 있으면 legacy fallback 이
    // 실행되지 않아 지정해도 조용히 누락되던 갭 (2026-08-16). agent/global 스킬은
    // 기존대로 manifest 가 지배하고, 개인 지정분만 보충한다 (전체 15개 상한 유지).
    if (userId) {
        try {
            const manifestIds = new Set(rows.map(r => r.id));
            const userSkills = (await source.getUserSkills(userId)).filter(s =>
                !isModelInvocationDisabled(s.manifestMeta) &&
                !manifestIds.has(s.id) &&
                matchesSkillTriggers(readMetaTriggers(s.manifestMeta), query) &&
                (!agentCategory || s.category === agentCategory || s.category === 'general'));
            for (const s of userSkills.slice(0, Math.max(0, 15 - blocks.length))) {
                const safeName = nameOf(s).replace(/[<>"&]/g, '');
                blocks.push(`<skill_context name="${safeName}">\n${clipText(s.content, MAX_SKILL_CONTENT_LENGTH)}\n</skill_context>`);
                skillNames.push(s.name);
                injected.push({ skillId: s.id });
            }
        } catch (e) {
            logger.debug('개인 지정 스킬 union 실패 (manifest 분만 주입)', e);
        }
    }
    if (plan.offered.length > 0) {
        blocks.push(buildManifestOfferBlock(plan.offered, nameOf));
        logger.info(`manifest 합계 상한 초과 — 모델 선택: agent=${agentId} 후보 ${plan.offered.length}개 (${plan.offered.map(r => r.id).join(', ')})`);
    }
    recordSkillUsage(injected.map(i => ({ ...i, kind: 'inject' as const, userId, args: { agentId } })));
    return { prompt: `\n\n## 적용된 스킬 (manifest)\n${blocks.join('\n\n')}`, skillNames };
}

/**
 * 활성화된 skill 의 tool_bindings 조회.
 *
 * 활성화 기준 = agent_skill_assignments 의 agent_id 가 다음 중 하나:
 *   - 인자 agentId (현재 채팅의 에이전트)
 *   - '__global__' (모든 에이전트 공통)
 *   - 'user:{userId}' (사용자 개인 할당)
 *
 * manifest 테이블 (021 마이그레이션) 부재 시 빈 배열 반환 (graceful) —
 * ChatService.mergeToolsWithSkills() 가 빈 배열이면 기존 동작 그대로.
 */
export async function getActiveSkillBindings(pool: Pool, agentId: string, userId?: string): Promise<ActiveSkillBinding[]> {
    const params: unknown[] = [agentId, '__global__'];
    let userClause = '';
    if (userId) {
        userClause = ' OR asa.agent_id = $3';
        params.push(`user:${userId}`);
    }

    const sql = `
        SELECT stb.skill_id, stb.skill_version, stb.tool_name, stb.binding_mode
        FROM skill_tool_bindings stb
        INNER JOIN agent_skill_assignments asa ON asa.skill_id = stb.skill_id
        -- ⚠️ status 게이트 필수 — 확장을 지우거나 업데이트하면 구 스킬은 archived 가 되지만 배정 행은 남는다.
        -- 이 조인이 없으면 지운 스킬의 denied 바인딩이 계속 도구를 막는다 (2026-09-20 발견).
        INNER JOIN agent_skills ags ON ags.id = stb.skill_id AND ags.status = 'active'
        WHERE (asa.agent_id = $1 OR asa.agent_id = $2${userClause})
          AND ${assignmentVisibleSql('asa', 'ags')}
        ORDER BY stb.skill_id, stb.tool_name
    `;
    try {
        const result = await pool.query<ActiveSkillBinding>(sql, params);
        return result.rows;
    } catch (e) {
        logger.debug('skill_tool_bindings 조회 실패 (마이그레이션 021 미적용?) — 빈 배열 반환', e);
        return [];
    }
}
