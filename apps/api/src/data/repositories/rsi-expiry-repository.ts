/**
 * @module data/repositories/rsi-expiry-repository
 * @description 승격한 지침의 만료일 — 만료가 가까운 것을 찾고, 다시 잰 것의 만료일을 늘린다. 만료일은 rsi_candidates.expires_at 하나다.
 */
import type { RsiCanaryStage } from '../../config/rsi';
import { LIVE_STATUSES } from '../../rsi/candidate-types';
import type { PromotionStage } from '../../rsi/promotion';
import { BaseRepository } from './base-repository';

export interface ExpiringPromotion {
    id: string;
    candidate_id: string;
    stage: PromotionStage;
    canary_stage: RsiCanaryStage | null;
    approved_at: Date;
    expires_at: Date;
    /** 늘리는 동안 바뀌지 않았는지 견줄 값 — Date 는 마이크로초를 버린다 */
    expires_exact: string;
    /** 만료일이 지났는가(DB 시계) */
    lapsed: boolean;
}

export class RsiExpiryRepository extends BaseRepository {
    /** 승인됐거나 적용 중이고, withinDays 안에 만료되거나 이미 지난 것 — 급한 것부터 */
    async listExpiring(p: { withinDays: number; limit: number }): Promise<ExpiringPromotion[]> {
        const result = await this.query<ExpiringPromotion>(
            `SELECT p.id::text, p.candidate_id::text, p.stage, p.canary_stage, p.approved_at, c.expires_at, c.expires_at::text AS expires_exact, c.expires_at <= NOW() AS lapsed
               FROM rsi_promotions p JOIN rsi_candidates c ON c.id = p.candidate_id
              WHERE p.stage = ANY($1::text[]) AND c.status = p.stage AND c.expires_at <= NOW() + make_interval(days => $2)
              ORDER BY c.expires_at, p.id LIMIT $3`, [[...LIVE_STATUSES], p.withinDays, p.limit]);
        return result.rows;
    }

    /**
     * 만료일을 ttlDays 늘리고 이력에 남긴다(이미 지났으면 지금부터 센다). 그사이 단계나 만료일이 바뀌었으면 false.
     * 만료일은 고치는 행에서 견준다 — 잠금을 기다린 뒤 다시 보는 것은 그 행뿐이라, 하위 조회로 견주면 두 프로세스가 모두 늘린다.
     */
    async renew(p: Pick<ExpiringPromotion, 'id' | 'stage' | 'expires_exact'> & { ttlDays: number; by: string; reason: string }): Promise<boolean> {
        const result = await this.query(
            `WITH p AS (SELECT id, candidate_id FROM rsi_promotions WHERE id = $1 AND stage = $2 FOR UPDATE),
             c AS (UPDATE rsi_candidates c SET expires_at = GREATEST(c.expires_at, NOW()) + make_interval(days => $4), updated_at = NOW() FROM p
                    WHERE c.id = p.candidate_id AND c.status = $2 AND c.expires_at = $3::timestamptz RETURNING p.id)
             UPDATE rsi_promotions SET history = history || jsonb_build_array(jsonb_strip_nulls(jsonb_build_object('stage', stage, 'canary_stage', canary_stage, 'by', $5::text, 'at', NOW(), 'reason', $6::text)))
              WHERE id IN (SELECT id FROM c) RETURNING id`,
            [p.id, p.stage, p.expires_exact, p.ttlDays, p.by, p.reason]);
        return result.rows.length > 0;
    }
}
