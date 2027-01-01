/**
 * 사용자별 쿼터 한도 해석 (213, F25 잔여).
 *
 * 유효 한도 = 덮어쓰기 칸이 있으면 그 값(0 = 무제한), 없으면(NULL·행 없음) 전역 설정.
 * 호출마다 DB 에서 한 번 읽는다(기본 키 조회 하나). 캐시가 없으므로 저장한 값은 어느 프로세스에서나 다음 호출부터 적용된다.
 * 조회 실패는 이 프로세스가 마지막으로 읽은 전역 값으로 판정한다 — 한도 표가 깨졌다고 채팅이 막히면 안 되고,
 * 전역 값은 종전에도 강제되던 값이라 "덜 막는" 쪽으로 새지 않는다.
 *
 * @module services/cost/quota-overrides
 */
import { createLogger } from '../../utils/logger';
import { getConfig } from '../../config';
import { getPool } from '../../data/models/unified-database';
import { isSettingOverlaid, readRawEnvValue } from '../../config/env';
import type { UserQuotaOverrideRow } from '../../data/repositories/user-quota-override-repository';

const logger = createLogger('QuotaOverrides');

export interface EffectiveUserLimits {
    hourlyTokenLimit: number;
    weeklyTokenLimit: number;
    monthlyCostBudgetMicros: number;
    /** 덮어쓰기 행이 적용됐는지(표시용) */
    overridden: boolean;
}

/** PURE: 덮어쓰기 칸(NULL = 전역) → 숫자. */
export function pickLimit(override: string | number | null | undefined, global: number): number {
    if (override === null || override === undefined) return global;
    const n = Number(override);
    return Number.isFinite(n) && n >= 0 ? n : global;
}

/** PURE: 전역 설정 + 덮어쓰기 행 → 유효 한도. */
export function resolveEffectiveLimits(
    global: { hourlyTokenLimit: number; weeklyTokenLimit: number; monthlyCostBudgetMicros: number },
    row: Pick<UserQuotaOverrideRow, 'hourly_token_limit' | 'weekly_token_limit' | 'monthly_cost_budget_micros'> | null,
): EffectiveUserLimits {
    if (!row) return { ...global, overridden: false };
    return {
        hourlyTokenLimit: pickLimit(row.hourly_token_limit, global.hourlyTokenLimit),
        weeklyTokenLimit: pickLimit(row.weekly_token_limit, global.weeklyTokenLimit),
        monthlyCostBudgetMicros: pickLimit(row.monthly_cost_budget_micros, global.monthlyCostBudgetMicros),
        overridden: true,
    };
}

/** 전역 한도의 설정 키 */
const SETTING = {
    hourlyTokenLimit: 'LLM_HOURLY_TOKEN_LIMIT',
    weeklyTokenLimit: 'LLM_WEEKLY_TOKEN_LIMIT',
    monthlyCostBudgetMicros: 'USER_MONTHLY_COST_BUDGET_MICROS',
} as const;

/** 저장된 값, 없으면 env 값(기본은 0 = 무제한). current 는 이 프로세스가 지금 들고 있는 값이다 */
function globalLimit(stored: string | undefined, key: string, current: number): number {
    if (stored !== undefined) return pickLimit(stored, current);
    return isSettingOverlaid(key) ? pickLimit(readRawEnvValue(key), 0) : current;
}

/** 사용자의 유효 한도 */
export async function effectiveUserLimits(userId: string): Promise<EffectiveUserLimits> {
    const cfg = getConfig();
    const current = {
        hourlyTokenLimit: cfg.llmHourlyTokenLimit,
        weeklyTokenLimit: cfg.llmWeeklyTokenLimit,
        monthlyCostBudgetMicros: cfg.userMonthlyCostBudgetMicros,
    };
    try {
        const { UserQuotaOverrideRepository } = await import('../../data/repositories/user-quota-override-repository');
        const { row, settings } = await new UserQuotaOverrideRepository(getPool()).getWithSettings(userId, Object.values(SETTING));
        const of = (name: keyof typeof SETTING) => globalLimit(settings[SETTING[name]], SETTING[name], current[name]);
        return resolveEffectiveLimits({
            hourlyTokenLimit: of('hourlyTokenLimit'),
            weeklyTokenLimit: of('weeklyTokenLimit'),
            monthlyCostBudgetMicros: of('monthlyCostBudgetMicros'),
        }, row);
    } catch (e) {
        logger.warn('사용자 한도 조회 실패 (마지막으로 읽은 전역 한도로 처리):', e);
        return { ...current, overridden: false };
    }
}
