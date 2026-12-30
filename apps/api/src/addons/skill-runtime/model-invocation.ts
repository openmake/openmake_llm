/**
 * 모델이 스스로 부를 수 없는 스킬(`disable-model-invocation: true`) — 저장된 표시를 읽는 곳은 여기 하나다.
 * 새 설치는 `manifest_meta.modelInvocation` 에 적고, 옛 행은
 * `manifest_meta.compat.upstreamFrontmatter['disable-model-invocation']` 가 참이면 같은 뜻이다.
 *
 * @module addons/skill-runtime/model-invocation
 */
import { modelInvocationOf, type ModelInvocation } from '../../config/skill-compat';

/** 저장된 `manifest_meta` 가 모델 호출을 막는가 — 새 자리와 옛 자리를 함께 본다. */
export function isModelInvocationDisabled(meta: Record<string, unknown> | null | undefined): boolean {
    if (!meta) return false;
    if (meta.modelInvocation === 'disabled') return true;
    const compat = meta.compat as { upstreamFrontmatter?: Record<string, unknown> } | null | undefined;
    return modelInvocationOf(compat?.upstreamFrontmatter ?? {}) === 'disabled';
}

/** SQL 조각 — 이 별칭의 agent_skills 행이 그 표시인가. 메타가 비었거나 두 자리가 다 없으면 'enabled' 다(NULL 이 되지 않는다). */
export function modelInvocationSql(alias: string, wanted: ModelInvocation): string {
    const disabled = `(COALESCE(${alias}.manifest_meta->>'modelInvocation', '') = 'disabled'`
        + ` OR COALESCE(${alias}.manifest_meta #>> '{compat,upstreamFrontmatter,disable-model-invocation}', '') = 'true')`;
    return wanted === 'disabled' ? disabled : `NOT ${disabled}`;
}
