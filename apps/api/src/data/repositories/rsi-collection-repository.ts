/**
 * @module data/repositories/rsi-collection-repository
 * @description `rsi_collection_prefs`(254) — 개선용 신호 수집을 끈 사용자. 행이 없으면 모은다.
 *
 * 끄고 켠 것은 증거를 넣는 문장(rsi-evidence-repository)이 직접 본다. 부르는 쪽이 저마다 확인하면 한 길을 빠뜨리기 쉽다.
 */
import { BaseRepository } from './base-repository';

export interface CollectionPreference {
    collecting: boolean;
    /** 마지막으로 바꾼 때 — 바꾼 적이 없으면 null */
    changedAt: Date | null;
}

/** 이때 난 이 사용자의 신호를 모아도 되는가 — 꺼 두었거나, 다시 켜기 전에 난 것이면 거짓. 사용자가 없는 신호(NULL)는 참 */
export const COLLECTED = (userId: string, at: string): string =>
    `NOT EXISTS (SELECT 1 FROM rsi_collection_prefs cp WHERE cp.user_id = ${userId} AND (NOT cp.collecting OR ${at} < cp.changed_at))`;

export class RsiCollectionRepository extends BaseRepository {
    async get(userId: string): Promise<CollectionPreference> {
        const result = await this.query<{ collecting: boolean; changed_at: Date }>('SELECT collecting, changed_at FROM rsi_collection_prefs WHERE user_id = $1', [userId]);
        const row = result.rows[0];
        return row ? { collecting: row.collecting, changedAt: row.changed_at } : { collecting: true, changedAt: null };
    }

    /** 다시 모은다. 끈 적이 없으면 아무것도 바꾸지 않는다. */
    async turnOn(userId: string): Promise<void> {
        await this.query('UPDATE rsi_collection_prefs SET collecting = TRUE, changed_at = NOW() WHERE user_id = $1 AND NOT collecting', [userId]);
    }

    /** 그만 모으고 이미 모은 것을 지운다 — 한 문장이라 하나만 되는 일이 없다. 지운 수를 돌려준다. */
    async turnOff(userId: string): Promise<number> {
        const result = await this.query<{ deleted: number }>(
            `WITH pref AS (
                INSERT INTO rsi_collection_prefs (user_id, collecting) VALUES ($1, FALSE)
                ON CONFLICT (user_id) DO UPDATE SET collecting = FALSE, changed_at = NOW() WHERE rsi_collection_prefs.collecting),
             gone AS (DELETE FROM rsi_evidence WHERE user_id = $1 RETURNING 1)
             SELECT COUNT(*)::int AS deleted FROM gone`, [userId]);
        return result.rows[0]?.deleted ?? 0;
    }

    /** 끄는 순간에 들어가던 신호를 지운다 — 끄는 문장이 보지 못한 것이다. 보존 정리가 부른다. */
    async purgeTurnedOff(): Promise<number> {
        const result = await this.query('DELETE FROM rsi_evidence e USING rsi_collection_prefs cp WHERE cp.user_id = e.user_id AND NOT cp.collecting');
        return result.rowCount ?? 0;
    }
}
