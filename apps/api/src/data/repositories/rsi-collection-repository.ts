/**
 * @module data/repositories/rsi-collection-repository
 * @description `rsi_collection_prefs`(254·257) — 개선용 신호 수집을 끈 사용자와 고지를 본 사용자.
 *
 * 끄면 증거(rsi_evidence)뿐 아니라 답변 반응에서 만든 학습 기록(agent_feedback — 질문과 답의 사본)과 반응의 처리 정보(message_feedback.routing_metadata)도 지우고 더 남기지 않는다.
 * 누른 반응 자체는 다시 연 대화가 보여 주므로 남고, 대화를 지우면 함께 지워진다.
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

/**
 * 이 사용자가 수집을 끄지 않았는가 — 증거가 아니라 답변 반응의 학습 기록·처리 정보를 넣는 문장이 직접 본다. RSI 를 켜지 않은 서버에서도 쓰므로 고지는 따지지 않는다.
 * 사용자를 모르면(NULL) 참 — 끌 사람이 없다.
 */
export const NOT_TURNED_OFF = (userId: string): string =>
    `NOT EXISTS (SELECT 1 FROM rsi_collection_prefs cp WHERE cp.user_id = ${userId} AND NOT cp.collecting)`;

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
             plain AS (UPDATE message_feedback SET routing_metadata = NULL WHERE user_id = $1 AND routing_metadata IS NOT NULL),
             gone AS (DELETE FROM rsi_evidence WHERE user_id = $1 RETURNING 1),
             learned AS (DELETE FROM agent_feedback WHERE user_id = $1 RETURNING 1)
             SELECT ((SELECT COUNT(*) FROM gone) + (SELECT COUNT(*) FROM learned))::int AS deleted`, [userId]);
        return result.rows[0]?.deleted ?? 0;
    }

    /** 끄는 순간에 들어가던 것과, 학습 기록을 함께 지우지 않던 때에 끈 사용자의 것을 지운다 — 끄는 문장이 보지 못한 것이다. 보존 정리가 부르고, 끈 직후에는 그 사용자의 것만 지운다. */
    async purgeTurnedOff(userId: string | null = null): Promise<number> {
        const result = await this.query<{ deleted: number }>(
            `WITH turned_off AS (SELECT user_id FROM rsi_collection_prefs WHERE NOT collecting AND ($1::text IS NULL OR user_id = $1)),
             plain AS (UPDATE message_feedback f SET routing_metadata = NULL FROM turned_off t WHERE t.user_id = f.user_id AND f.routing_metadata IS NOT NULL RETURNING 1),
             gone AS (DELETE FROM rsi_evidence e USING turned_off t WHERE t.user_id = e.user_id RETURNING 1),
             learned AS (DELETE FROM agent_feedback f USING turned_off t WHERE t.user_id = f.user_id RETURNING 1)
             SELECT ((SELECT COUNT(*) FROM plain) + (SELECT COUNT(*) FROM gone) + (SELECT COUNT(*) FROM learned))::int AS deleted`, [userId]);
        return result.rows[0]?.deleted ?? 0;
    }

    /** 보존 기간이 지난 학습 기록을 지운다 — 사용자를 모르는 것도 지운다 */
    async purgeLearned(retentionDays: number): Promise<number> {
        const result = await this.query('DELETE FROM agent_feedback WHERE created_at < NOW() - make_interval(days => $1)', [retentionDays]);
        return result.rowCount ?? 0;
    }
}
