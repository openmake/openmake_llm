/**
 * 작업의 캐시 적중 프롬프트 토큰 누적 — 관측용이고, 작업의 토큰 예산을 견줄 때 적중분을 낮게 세는 데 쓴다(budgetTokens). 과금에는 쓰지 않는다.
 *
 * 에이전트 작업은 턴마다 같은 시스템 프롬프트·도구 스키마·앞선 대화를 다시 보내므로, 모델 서버의
 * 프롬프트 캐시 적중률이 비용·지연을 좌우한다. 적중률 = 적중 토큰 / 값을 준 호출의 입력 토큰.
 * 값을 주지 않은 호출은 분모에도 넣지 않는다 — 넣으면 "모름"이 "적중 0"으로 섞여 적중률이 낮게 보인다.
 * 서버가 한 번도 값을 주지 않으면 저장할 것이 없다(칸은 NULL 로 남는다).
 */
import type { UsageMetrics } from '../../llm/types';
import { AGENT_TASK_LIMITS } from '../../config/runtime-limits';

export interface CacheUsageSnapshot {
    cachedPromptTokens?: number;
    cacheReportedPromptTokens?: number;
}

/** 실제 누적을 둘째 상한에 견준 몫 — MAX_TOTAL_TOKENS 와 견줄 수 있는 크기로 */
function actualShare(totalTokens: number): number {
    return Math.ceil(totalTokens / AGENT_TASK_LIMITS.ACTUAL_TOKEN_CEILING_RATIO);
}

/** PURE: 단계 기록에 적는 쓴 양 — 두 상한 가운데 어느 쪽에 견준 수인지 함께 적는다. */
export function describeSpentTokens(totalTokens: number, budgetTokens: number): string {
    const max = AGENT_TASK_LIMITS.MAX_TOTAL_TOKENS;
    if (budgetTokens === totalTokens) return `누적 ${totalTokens} 토큰(상한 ${max})`;
    return budgetTokens === actualShare(totalTokens)
        ? `누적 ${totalTokens} 토큰(실제 누적의 상한 ${Math.floor(max * AGENT_TASK_LIMITS.ACTUAL_TOKEN_CEILING_RATIO)})`
        : `누적 ${totalTokens} 토큰, 캐시 적중분을 낮게 세면 ${budgetTokens}(상한 ${max})`;
}

export class CacheUsageTally {
    private cached: number | undefined;
    private reported = 0;

    /** 재개: 저장된 값에서 이어 센다. 저장된 값이 없으면(NULL) 없는 채로 둔다. */
    restore(task: { cached_prompt_tokens?: number | null; cache_reported_prompt_tokens?: number | null } | null | undefined): void {
        if (task?.cached_prompt_tokens === undefined || task.cached_prompt_tokens === null) return;
        this.reported = Number(task.cache_reported_prompt_tokens ?? 0);
        this.cached = Math.min(Number(task.cached_prompt_tokens), this.reported);
    }

    add(metrics: UsageMetrics | undefined): void {
        if (metrics?.cached_prompt_tokens === undefined) return;
        // 적중분은 그 호출의 입력보다 많을 수 없다 — 누적으로 견주면 한 호출의 잘못된 보고가 다른 호출의 새 입력까지 깎는다
        const prompt = metrics.prompt_tokens ?? 0;
        this.cached = (this.cached ?? 0) + Math.min(metrics.cached_prompt_tokens, prompt);
        this.reported += prompt;
    }

    /**
     * 작업의 토큰 예산(MAX_TOTAL_TOKENS)과 견줄 수 — 실제 누적에서 캐시 적중분만 CACHED_TOKEN_WEIGHT 로 낮춘다.
     * 서버가 적중 수를 준 적이 없으면 실제 누적 그대로다.
     * 실제 누적에도 상한이 있다(MAX_TOTAL_TOKENS × ACTUAL_TOKEN_CEILING_RATIO): 실제 누적을 그 비율로 나눈 값보다 작게 세지 않으므로,
     * 실제 누적이 둘째 상한을 넘으면 이 수가 MAX_TOTAL_TOKENS 를 넘는다 — 하드 상한·마무리 전환·산출 턴·서브에이전트의 남은 예산이 모두 따른다.
     */
    budgetTokens(totalTokens: number): number {
        const discounted = totalTokens - Math.floor((this.cached ?? 0) * (1 - AGENT_TASK_LIMITS.CACHED_TOKEN_WEIGHT));
        return Math.max(discounted, actualShare(totalTokens));
    }

    /** updateAgentTask 에 펼쳐 넣을 값 — 서버가 준 적이 없으면 빈 객체. */
    snapshot(): CacheUsageSnapshot {
        return this.cached === undefined ? {} : { cachedPromptTokens: this.cached, cacheReportedPromptTokens: this.reported };
    }
}
