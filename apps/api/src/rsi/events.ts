/**
 * 사람이 보지 않는 사이에 일어난 일 — 감시·만료 정리·보존 정리가 지침을 내리거나 멈추거나 만료일을 미룬 것과, 곧 만료될 지침.
 * 알림 채널이 콘솔뿐인 서버에서는 관리자 화면이 이것을 보여 주는 유일한 자리다(docs/rsi/runbook.md 3절).
 * 어디까지 봤는지는 서버가 기억하지 않는다 — 화면이 `seen_through` 를 두었다가 다음에 `since` 로 보낸다.
 */
import type { Pool } from 'pg';
import type { AuditAction } from '../config/audit-actions';
import { getConfig } from '../config/env';
import { RSI_EVENTS, RSI_EXPIRY } from '../config/rsi';
import { RSI_REEVALUATION_DAYS } from '../config/rsi-gate';
import { RsiEventRepository, type SystemChangeRow } from '../data/repositories/rsi-event-repository';
import { RsiExpiryRepository } from '../data/repositories/rsi-expiry-repository';
import { CANARY_ACTOR } from './canary-watch';
import { EXPIRY_ACTOR, listExpiringPromotions, reevaluationSince } from './expiry';
import { stepName } from './promotion';
import { RETENTION_ACTOR } from './retention';

/** demoted 는 카나리 감시가, expired 는 만료 정리가, evidence_lost 는 근거가 모두 지워져 내린 것이다 */
export const RSI_EVENT_KINDS = ['demoted', 'paused', 'held', 'expired', 'evidence_lost'] as const;
export type RsiEventKind = (typeof RSI_EVENT_KINDS)[number];

const ACTIONS: readonly AuditAction[] = ['rsi.candidate_demoted', 'rsi.candidate_paused', 'rsi.candidate_held'];
const ACTORS: readonly string[] = [CANARY_ACTOR, EXPIRY_ACTOR, RETENTION_ACTOR];

function kindOf({ action, by }: Pick<SystemChangeRow, 'action' | 'by'>): RsiEventKind {
    if (action === 'rsi.candidate_paused') return 'paused';
    if (action === 'rsi.candidate_held') return 'held';
    return by === RETENTION_ACTOR ? 'evidence_lost' : by === EXPIRY_ACTOR ? 'expired' : 'demoted';
}

export interface RsiEvents {
    events: Array<{ candidate_id: string; kind: RsiEventKind; at: string; step: string | null; reasons: string[] }>;
    /** 다시 재지 않으면 만료일에 내려갈 지침 — `since` 뒤에 가까워진 것만. 만료일을 미룬 것은 `events` 의 held 가 이미 알렸으므로 빠진다 */
    expiring: Array<{ candidate_id: string; step: string; expires_at: Date }>;
    /** 아직 보지 않은 수 — 목록은 잘려도 이것은 모두 센 것이다 */
    unread: number;
    /** 여기 실은 것 가운데 가장 나중의 때. 실은 것이 없으면 null */
    seen_through: string | null;
}

/** 다시 재지 않으면 내려갈 지침과, 만료가 가까워진 때(재평가 기간의 시작). 이미 한 번 미룬 것은 뺀다 */
async function listUnrenewed(pool: Pool): Promise<Array<{ candidate_id: string; step: string; expires_at: Date; near_since: Date }>> {
    const [near, judged] = await Promise.all([
        new RsiExpiryRepository(pool).listExpiring({ withinDays: RSI_REEVALUATION_DAYS, limit: RSI_EXPIRY.MAX_LISTED }), listExpiringPromotions(pool),
    ]);
    const renews = new Set(judged.filter((j) => j.reevaluated).map((j) => j.candidate_id));
    const { candidateTtlDays } = getConfig().rsi;
    return near.filter((p) => !p.held_from && !renews.has(p.candidate_id)).map((p) => ({
        candidate_id: p.candidate_id, step: stepName({ stage: p.stage, canaryStage: p.canary_stage }), expires_at: p.expires_at, near_since: reevaluationSince(p, candidateTtlDays),
    }));
}

/** 아직 보지 않은 것. `since` 가 없으면(처음 보는 화면) 최근 며칠 치다 */
export async function unseenRsiEvents(pool: Pool, since: string | null): Promise<RsiEvents> {
    const [{ rows, total }, unrenewed] = await Promise.all([
        new RsiEventRepository(pool).listSystemChanges({ actions: ACTIONS, actors: ACTORS, since, days: RSI_EVENTS.FIRST_VISIT_DAYS, limit: RSI_EVENTS.MAX_LISTED }),
        listUnrenewed(pool),
    ]);
    const expiring = unrenewed.filter((p) => since === null || p.near_since.getTime() > Date.parse(since));
    // 자릿수가 달라 글로 견주지 않는다 — 감사 기록은 마이크로초, 만료는 밀리초다
    const latest = [...(rows[0] ? [rows[0].at] : []), ...expiring.map((p) => p.near_since.toISOString())].sort((a, b) => Date.parse(b) - Date.parse(a))[0];
    return {
        events: rows.map((r) => ({ candidate_id: r.candidate_id, kind: kindOf(r), at: r.at, step: r.step, reasons: r.reasons ?? [] })),
        expiring: expiring.map(({ candidate_id, step, expires_at }) => ({ candidate_id, step, expires_at })),
        unread: total + expiring.length,
        seen_through: latest ?? null,
    };
}
