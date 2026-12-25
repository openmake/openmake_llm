/**
 * 서버 모델을 쓸 수 없는 까닭 — `unavailableReason` 은 프로브가 적는 자유 글이라(한국어나 게이트웨이의 원문) 화면이 옮길 코드로 바꾼다.
 *
 * @module config/local-model-unavailable
 */
import { licenseBlockReason } from './model-profiles';

/** 카탈로그(또는 LLM_LOCAL_MODELS_JSON)가 명시적으로 비활성한 모델의 사유 — 프로브가 ping 을 건너뛰는 유일한 조건 */
export const EXPLICIT_DISABLED_REASON = 'explicit disabled';
/** 게이트웨이의 모델 목록에 없다 */
export const NOT_SERVED_REASON = 'proxy 카탈로그 미등록';

/** disabled: 운영자가 껐다 · license: 가중치의 라이선스가 막는다 · not_served: 게이트웨이에 없다 · unreachable: 불러 봤지만 답하지 않았다(저절로 풀릴 수 있다) */
export type LocalModelUnavailableCode = 'disabled' | 'license' | 'not_served' | 'unreachable';

/** PURE: 쓸 수 없는 서버 모델의 까닭 — 사유가 없으면 카탈로그가 꺼 둔 것이다(프로브가 내린 것에는 늘 사유가 있다) */
export function localModelUnavailableCode({ id, unavailableReason: reason }: { id: string; unavailableReason?: string }): LocalModelUnavailableCode {
    if (!reason || reason === EXPLICIT_DISABLED_REASON) return 'disabled';
    if (reason === NOT_SERVED_REASON) return 'not_served';
    return reason === licenseBlockReason(id) ? 'license' : 'unreachable';
}
