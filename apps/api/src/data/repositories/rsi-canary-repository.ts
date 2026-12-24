/**
 * @module data/repositories/rsi-canary-repository
 * @description `rsi_canary_opt_ins`(249) — 카나리에 참여하겠다고 한 사용자. 누구에게 적용할지 정하는 SQL 은 rsi-promotion-repository(Ring 0)에 있다.
 */
import { BaseRepository } from './base-repository';

export class RsiCanaryRepository extends BaseRepository {
    async setOptIn(userId: string, optIn: boolean): Promise<void> {
        await this.query(optIn ? 'INSERT INTO rsi_canary_opt_ins (user_id) VALUES ($1) ON CONFLICT DO NOTHING' : 'DELETE FROM rsi_canary_opt_ins WHERE user_id = $1', [userId]);
    }
}
