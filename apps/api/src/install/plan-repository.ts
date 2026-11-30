/**
 * 설치 계획 저장 — `extension_install_plans`. 계획은 만든 사람만 읽고, 한 번만 적용되며, 시간이 지나면 지워진다.
 *
 * @module install/plan-repository
 */
import { randomUUID } from 'crypto';
import type { Pool, PoolClient } from 'pg';
import { INSTALL_PLAN } from '../config/install';
import type { InstallPlan, InstallResult } from './types';

export interface StoredInstallPlan {
    id: string;
    userId: string;
    address: string;
    status: 'ready' | 'applied';
    /** 적용하면 비운다(본문을 두 번 두지 않는다). 주소의 `?…` 도 그때 지운다 */
    plan: InstallPlan | null;
    result: InstallResult | null;
    extensionId: string | null;
    createdAt: Date;
    expiresAt: Date;
    appliedAt: Date | null;
}

interface PlanRow {
    id: string; user_id: string; address: string; status: 'ready' | 'applied'; plan: InstallPlan | null; result: InstallResult | null;
    extension_id: string | null; created_at: Date; expires_at: Date; applied_at: Date | null;
}

const toStored = (r: PlanRow): StoredInstallPlan => ({
    id: r.id, userId: r.user_id, address: r.address, status: r.status, plan: r.plan, result: r.result,
    extensionId: r.extension_id, createdAt: r.created_at, expiresAt: r.expires_at, appliedAt: r.applied_at,
});

export class InstallPlanRepository {
    constructor(private readonly db: Pool | PoolClient) {}

    /** 저장하고, 확인하지 않은 계획이 상한을 넘으면 오래된 것부터 지운다 */
    async create(userId: string, plan: InstallPlan): Promise<StoredInstallPlan> {
        const r = await this.db.query<PlanRow>(
            `INSERT INTO extension_install_plans (id, user_id, address, plan, status, expires_at)
             VALUES ($1, $2, $3, $4::jsonb, 'ready', NOW() + ($5 || ' hours')::interval)
             RETURNING *`,
            [randomUUID(), userId, plan.source.address, JSON.stringify(plan), String(INSTALL_PLAN.TTL_HOURS)],
        );
        await this.db.query(
            `DELETE FROM extension_install_plans
              WHERE user_id = $1 AND status = 'ready'
                AND id NOT IN (SELECT id FROM extension_install_plans WHERE user_id = $1 AND status = 'ready' ORDER BY created_at DESC, id LIMIT $2)`,
            [userId, INSTALL_PLAN.MAX_OPEN_PER_USER],
        );
        return toStored(r.rows[0]);
    }

    async getForUser(id: string, userId: string, opts: { lock?: boolean } = {}): Promise<StoredInstallPlan | null> {
        const r = await this.db.query<PlanRow>(
            `SELECT * FROM extension_install_plans WHERE id = $1 AND user_id = $2${opts.lock ? ' FOR UPDATE' : ''}`, [id, userId],
        );
        return r.rows[0] ? toStored(r.rows[0]) : null;
    }

    async markApplied(id: string, input: { extensionId: string; result: InstallResult }): Promise<void> {
        await this.db.query(
            `UPDATE extension_install_plans
                SET status = 'applied', plan = NULL, address = split_part(address, '?', 1), result = $2::jsonb, extension_id = $3, applied_at = NOW(),
                    expires_at = NOW() + ($4 || ' days')::interval
              WHERE id = $1`,
            [id, JSON.stringify(input.result), input.extensionId, String(INSTALL_PLAN.APPLIED_KEEP_DAYS)],
        );
    }

    /** 확인하지 않은 계획만 지운다 */
    async discard(id: string, userId: string): Promise<boolean> {
        const r = await this.db.query(`DELETE FROM extension_install_plans WHERE id = $1 AND user_id = $2 AND status = 'ready'`, [id, userId]);
        return (r.rowCount ?? 0) > 0;
    }
}
