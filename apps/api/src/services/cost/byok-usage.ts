/**
 * 사용자 키(BYOK) 외부 모델 호출 1건의 사용량 기록 — 비용 원장(llm.external, cost_owner byok)과
 * 사용량 표(external_provider_usage, BYOK 대시보드)를 **같은 금액**으로 남긴다.
 *
 * 사용량 표 금액 = 원장이 그 호출에 매긴 금액 합계(recordLlmCost 반환값). 단가 해석(확정 비용 → DB 정확 → DB 와일드카드 →
 * 코드 상수표 → 0)과 반올림(단위 행마다)이 원장 한 곳에만 있다 — 채팅·역할(Planner 등)·오케스트레이터가 모두 이 함수를 쓴다.
 * 사용량 표의 0 은 미등록과 명시적 0 을 가르지 못한다 — 그 구분은 원장 meta.rateSource 와 명세서가 맡는다.
 *
 * @module services/cost/byok-usage
 */
import type { ExternalKeysRepository } from '../../data/repositories/external-keys-repo';
import { recordLlmCost } from './cost-ledger-service';

export interface ByokCallUsage {
    userId: string;
    providerId: string;
    /** 공급자 쪽 모델 id(접두 없는 bare id) — 원장 rate_key 는 `${providerId}:${modelId}` */
    modelId: string;
    inputTokens: number;
    outputTokens: number;
    thinkingTokens?: number;
    /** 공급자가 응답에 준 확정 비용(micros) — 쓸 수 없는 값(음수·NaN)은 원장이 버리고 단가로 매긴다 */
    directCostUsdMicros?: number;
    durationMs?: number;
    finishReason?: string;
    errorCode?: string;
    /** 원장 feature — chat · role:<역할> · orchestrator:<기능> */
    feature: string;
}

/** 원장에 적고, 원장이 매긴 금액으로 사용량 표 1행을 적는다. 사용량 표 쓰기가 실패하면 거절된다(호출부가 무시·로그). */
export async function recordByokCallUsage(repo: Pick<ExternalKeysRepository, 'recordUsage'>, u: ByokCallUsage): Promise<void> {
    const costUsdMicros = await recordLlmCost({
        userId: u.userId, model: `${u.providerId}:${u.modelId}`, external: true, costOwner: 'byok',
        promptTokens: u.inputTokens, completionTokens: u.outputTokens, thinkingTokens: u.thinkingTokens,
        directCostUsdMicros: u.directCostUsdMicros, ctx: { feature: u.feature },
    });
    await repo.recordUsage({
        userId: u.userId, providerId: u.providerId, modelId: u.modelId,
        inputTokens: u.inputTokens, outputTokens: u.outputTokens, thinkingTokens: u.thinkingTokens,
        costUsdMicros, durationMs: u.durationMs, finishReason: u.finishReason, errorCode: u.errorCode,
    });
}
