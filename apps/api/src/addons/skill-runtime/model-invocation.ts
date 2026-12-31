/**
 * 모델이 스스로 부를 수 없는 스킬(`disable-model-invocation: true`) — 저장된 행의 표시를 읽는 규칙(SQL 은 여기, 값은 config/skill-compat).
 * 새 설치는 `manifest_meta.modelInvocation` 에 적고, 옛 행은
 * `manifest_meta.compat.upstreamFrontmatter['disable-model-invocation']` 가 참이면 같은 뜻이다.
 *
 * @module addons/skill-runtime/model-invocation
 */
import type { ModelInvocation } from '../../config/skill-compat';

export { isModelInvocationDisabled } from '../../config/skill-compat';

/** SQL 조각 — 이 별칭의 agent_skills 행이 그 표시인가. 메타가 비었거나 두 자리가 다 없으면 'enabled' 다(NULL 이 되지 않는다). */
export function modelInvocationSql(alias: string, wanted: ModelInvocation): string {
    const disabled = `(COALESCE(${alias}.manifest_meta->>'modelInvocation', '') = 'disabled'`
        + ` OR COALESCE(${alias}.manifest_meta #>> '{compat,upstreamFrontmatter,disable-model-invocation}', '') = 'true')`;
    return wanted === 'disabled' ? disabled : `NOT ${disabled}`;
}
