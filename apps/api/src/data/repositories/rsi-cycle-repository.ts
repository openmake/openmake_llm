/**
 * @module data/repositories/rsi-cycle-repository
 * @description `rsi_cycles`(246) — 진단·제안 사이클의 시작·끝 기록. 돌고 있는 사이클은 하나뿐이다(부분 고유 인덱스).
 */
import { RSI_CYCLE } from '../../config/rsi';
import { BaseRepository } from './base-repository';

export type CycleTrigger = 'schedule' | 'admin';

/** 사이클의 결과 — 건수와 이유만 담는다. 글은 싣지 않는다 */
export interface CycleResult {
    rubrics?: { saved: number; rejected: Record<string, number>; skipped_for_budget: number };
    proposals?: { saved: number; rejected: Record<string, number>; skipped_for_budget: number };
    /** 제안기와 비평가가 다른 모델이었는가 — 거짓이면 같은 모델이 자기 제안을 심사했다 */
    critic_independent?: boolean;
    /** 제안 단계를 건너뛴 이유 */
    proposals_blocked?: 'pending_full';
    /** 쌓인 지침의 정리(rsi/sleep) — checked 는 표면마다 훑은 모습의 지문이고, 다음 사이클이 읽는다. skipped_for_limit 은 열린 제안이 가득 차 올리지 못한 수다 */
    sleep?: { suggested: Record<string, number>; rejected: Record<string, number>; skipped_for_budget: number; skipped_for_limit: number; checked: Record<string, string> };
    /** 코드 결함으로 보이는 것의 이슈 초안(rsi/issue) — reviewed 는 모델에 물어본 루브릭이고, 다시 묻지 않는다 */
    issues?: { suggested: number; rejected: Record<string, number>; skipped_for_budget: number; reviewed: string[] };
    /** 이번에 제안에 실패한 루브릭 — 되풀이해 실패하면 더 시도하지 않는다 */
    failed_rubrics?: string[];
    error?: 'stale' | 'error' | 'aborted';
}

export interface CycleRow {
    id: string;
    trigger: CycleTrigger;
    status: 'running' | 'completed' | 'failed';
    budget_tokens: number;
    tokens_used: number;
    result: CycleResult;
    started_at: Date;
    completed_at: Date | null;
}

/**
 * 너무 오래 도는 것(프로세스가 죽은 것)은 읽을 때부터 실패로 보인다. 행을 닫는 것은 다음 begin 인데, RSI 를 끄면 다음이 없어 화면에 계속 도는 것으로 남는다.
 * $1 은 그 시간(초)
 */
const STALE = `status = 'running' AND started_at < NOW() - make_interval(secs => $1)`;
const STALE_ERROR = `result || '{"error":"stale"}'::jsonb`;
const COLUMNS = `id::text, trigger, CASE WHEN ${STALE} THEN 'failed' ELSE status END AS status, budget_tokens, tokens_used,
                 CASE WHEN ${STALE} THEN ${STALE_ERROR} ELSE result END AS result, started_at, completed_at`;

export class RsiCycleRepository extends BaseRepository {
    /**
     * 사이클을 연다. 이미 도는 것이 있거나, minIntervalSeconds 안에 시작한 것이 있으면 null.
     * staleSeconds 보다 오래 돌고 있는 것은 프로세스가 죽은 것으로 보고 먼저 닫는다.
     */
    async begin(p: { trigger: CycleTrigger; budgetTokens: number; minIntervalSeconds: number; staleSeconds: number }): Promise<string | null> {
        await this.query(
            `UPDATE rsi_cycles SET status = 'failed', completed_at = NOW(), result = ${STALE_ERROR} WHERE ${STALE}`, [p.staleSeconds],
        );
        const result = await this.query<{ id: string }>(
            `INSERT INTO rsi_cycles (trigger, budget_tokens)
             SELECT $1, $2 WHERE NOT EXISTS (SELECT 1 FROM rsi_cycles WHERE started_at > NOW() - make_interval(secs => $3))
             ON CONFLICT DO NOTHING RETURNING id::text`,
            [p.trigger, p.budgetTokens, p.minIntervalSeconds],
        );
        return result.rows[0]?.id ?? null;
    }

    /** 사이클을 닫는다 — 이미 닫힌 것은 바꾸지 않는다. */
    async finish(id: string, p: { status: 'completed' | 'failed'; tokensUsed: number; result: CycleResult }): Promise<void> {
        await this.query(
            `UPDATE rsi_cycles SET status = $2, tokens_used = $3, result = $4::jsonb, completed_at = NOW() WHERE id = $1 AND status = 'running'`,
            [id, p.status, p.tokensUsed, JSON.stringify(p.result)],
        );
    }

    async get(id: string): Promise<CycleRow | null> {
        const result = await this.query<CycleRow>(`SELECT ${COLUMNS} FROM rsi_cycles WHERE id = $2`, [RSI_CYCLE.STALE_SECONDS, id]);
        return result.rows[0] ?? null;
    }

    /** 최근 것부터 */
    async list(limit: number): Promise<CycleRow[]> {
        return (await this.query<CycleRow>(`SELECT ${COLUMNS} FROM rsi_cycles ORDER BY id DESC LIMIT $2`, [RSI_CYCLE.STALE_SECONDS, limit])).rows;
    }
}
