/**
 * 사용자의 임베딩 배정(text.embed)이 지금 어떤 상태인지 — 모델 배정 API 가 설정 화면에 싣는다.
 * 최근 호출 결과(orchestrator/embed-health)와 도구 목록 채우기(agent-task/tool-vector-cache)를 한 상태로 합친다. 읽기만 하며 모델을 부르지 않는다.
 *
 * @module services/embed-model-status
 */
import type { EmbedModelProblemReason, EmbedModelStatus } from '@openmake/shared-types';
import { embedHealth } from './orchestrator/embed-health';
import type { TextEmbedTarget } from './orchestrator/text-embed';
import { toolListStatus } from './agent-task/tool-vector-cache';

/** 사용자가 키·권한·모델을 고쳐야 풀리는 까닭 — 나머지는 저절로 풀릴 수 있다 */
const NEEDS_USER: ReadonlySet<EmbedModelProblemReason> = new Set(['key_rejected', 'forbidden', 'not_found']);

const iso = (ms: number): string => new Date(ms).toISOString();

/** 해석된 배정의 최근 상태 — 여럿이 겹치면 사용자가 먼저 알아야 할 것 하나만 state 로 준다 */
export function embedModelStatus(te: TextEmbedTarget): EmbedModelStatus {
    const health = embedHealth(te);
    const list = toolListStatus(te);
    const base = {
        reason: null, since: null, until: null,
        fill: list ? { done: list.done, total: list.total } : null,
        budget: list ? { used: list.used, limit: list.limit } : null,
    };
    if (health?.problem) {
        const { reason, since, until } = health.problem;
        return {
            ...base, reason, since: iso(since), state: NEEDS_USER.has(reason) ? 'blocked' : 'resting',
            until: until !== undefined && until > Date.now() ? iso(until) : null,
        };
    }
    if (list?.fillingSince !== undefined) return { ...base, state: 'filling', since: iso(list.fillingSince) };
    if (list?.shortage === 'too_large') return { ...base, state: 'too_large' };
    if (list?.shortage === 'budget') return { ...base, state: 'budget_exhausted', until: iso(list.resetsAt!) };
    return { ...base, state: health ? 'ok' : 'unknown' };
}
