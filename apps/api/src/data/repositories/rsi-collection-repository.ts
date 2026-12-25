/**
 * @module data/repositories/rsi-collection-repository
 * @description `rsi_collection_prefs`(254·257) — 개선용 신호 수집을 끈 사용자와 고지를 본 사용자.
 *
 * 지금 판의 고지를 보았고 수집을 끄지 않은 사용자의 신호만 모은다. 행이 없으면 고지를 보지 않은 것이다. 이 조건은 증거를 넣는 문장(rsi-evidence-repository)이 직접 본다. 부르는 쪽이 저마다 확인하면 한 길을 빠뜨리기 쉽다.
 */
import { RSI_NOTICE_VERSION } from '../../config/rsi';
import { BaseRepository } from './base-repository';

export interface CollectionPreference {
    collecting: boolean;
    /** 마지막으로 바꾼 때 — 바꾼 적이 없으면 null */
    changedAt: Date | null;
    /** 마지막으로 본 고지의 판과 그때 — 본 적이 없으면 null */
    noticeVersion: number | null;
    noticeSeenAt: Date | null;
}

/**
 * 이때 시작한 이 사용자의 일에서 신호를 모아도 되는가 — 지금 판의 고지를 보지 않았거나 꺼 두었으면 거짓이고, 고지를 보기 전과 다시 켜기 전에 시작한 것도 거짓이다.
 * 사용자를 모르면(NULL) 거짓. 아래 collectedSince 와 같은 규칙이다.
 */
export const COLLECTED = (userId: string, at: string): string =>
    `EXISTS (SELECT 1 FROM rsi_collection_prefs cp WHERE cp.user_id = ${userId} AND cp.collecting AND cp.notice_version >= ${RSI_NOTICE_VERSION}
        AND ${at} >= cp.changed_at AND ${at} >= cp.notice_seen_at)`;

export const sawNotice = (p: CollectionPreference): boolean => p.noticeVersion !== null && p.noticeVersion >= RSI_NOTICE_VERSION;

/** 이 사용자의 신호를 모으기 시작한 때 — 지금 모으지 않으면 null */
export function collectedSince(p: CollectionPreference): Date | null {
    if (!p.collecting || !sawNotice(p) || !p.noticeSeenAt) return null;
    return p.changedAt && p.changedAt > p.noticeSeenAt ? p.changedAt : p.noticeSeenAt;
}

export class RsiCollectionRepository extends BaseRepository {
    async get(userId: string): Promise<CollectionPreference> {
        const result = await this.query<{ collecting: boolean; changed_at: Date; notice_version: number | null; notice_seen_at: Date | null }>(
            'SELECT collecting, changed_at, notice_version, notice_seen_at FROM rsi_collection_prefs WHERE user_id = $1', [userId]);
        const row = result.rows[0];
        return row ? { collecting: row.collecting, changedAt: row.changed_at, noticeVersion: row.notice_version, noticeSeenAt: row.notice_seen_at }
            : { collecting: true, changedAt: null, noticeVersion: null, noticeSeenAt: null };
    }

    /** 지금 판의 고지를 보았다고 적는다. 이미 보았으면 처음 본 때를 그대로 두고 false 를 돌려준다. 꺼 둔 수집을 켜지 않는다. */
    async markNoticeSeen(userId: string): Promise<boolean> {
        const result = await this.query(
            `INSERT INTO rsi_collection_prefs (user_id, collecting, notice_seen_at, notice_version) VALUES ($1, TRUE, NOW(), $2)
             ON CONFLICT (user_id) DO UPDATE SET notice_seen_at = NOW(), notice_version = $2
              WHERE rsi_collection_prefs.notice_version IS NULL OR rsi_collection_prefs.notice_version < $2`, [userId, RSI_NOTICE_VERSION]);
        return (result.rowCount ?? 0) > 0;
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
