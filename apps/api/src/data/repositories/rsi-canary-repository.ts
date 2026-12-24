/**
 * @module data/repositories/rsi-canary-repository
 * @description `rsi_canary_opt_ins`(249) — 카나리에 참여하겠다고 한 사용자. 누구에게 적용할지 정하는 SQL 은 rsi-promotion-repository(Ring 0)에 있다.
 */
import { BaseRepository } from './base-repository';

export class RsiCanaryRepository extends BaseRepository {
    async setOptIn(userId: string, optIn: boolean): Promise<void> {
        await this.query(optIn ? 'INSERT INTO rsi_canary_opt_ins (user_id) VALUES ($1) ON CONFLICT DO NOTHING' : 'DELETE FROM rsi_canary_opt_ins WHERE user_id = $1', [userId]);
    }

    async isOptedIn(userId: string): Promise<boolean> {
        return (await this.query('SELECT 1 FROM rsi_canary_opt_ins WHERE user_id = $1', [userId])).rows.length > 0;
    }

    /** 참여자 목록 — 최근에 참여한 사람부터 */
    async list(limit: number): Promise<{ total: number; participants: Array<{ user_id: string; username: string; opted_in_at: Date }> }> {
        const [count, rows] = await Promise.all([
            this.query<{ n: number }>('SELECT COUNT(*)::int AS n FROM rsi_canary_opt_ins'),
            this.query<{ user_id: string; username: string; opted_in_at: Date }>(
                `SELECT o.user_id, u.username, o.opted_in_at FROM rsi_canary_opt_ins o JOIN users u ON u.id = o.user_id
                  ORDER BY o.opted_in_at DESC, o.user_id LIMIT $1`, [limit]),
        ]);
        return { total: count.rows[0]?.n ?? 0, participants: rows.rows };
    }
}
