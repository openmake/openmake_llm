/**
 * 계정 삭제의 스킬 몫 — 스킬 사용 기록·자동 선택 기록은 users FK 가 없어 데이터 모듈이 지운다.
 * 실제 Postgres(TEST_DATABASE_URL — 일회용 DB 전용, 없으면 skip). 한 트랜잭션에서 돌리고 되돌린다.
 */
import { randomUUID } from 'node:crypto';
import { Pool } from 'pg';

import { skillDataModule } from '../data-module';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;
const TAG = randomUUID().slice(0, 8);
const TARGET = `skdel-target-${TAG}`;
const OTHER = `skdel-other-${TAG}`;

describeOrSkip('skillDataModule.onUserDelete — 사용 기록 (실제 Postgres)', () => {
    it('그 사용자의 기록만 지운다', async () => {
        const pool = new Pool({ connectionString: CONN, max: 1 });
        const tx = await pool.connect();
        try {
            await tx.query('BEGIN');
            for (const id of [TARGET, OTHER]) {
                await tx.query(
                    `INSERT INTO skill_audit_log (user_id, skill_id, skill_version, tool_called, args_hash, result_status)
                     VALUES ($1, 's1', '1.0.0', 'load_skill', 'h', 'ok')`, [id]);
                await tx.query(`INSERT INTO skill_auto_select_log (user_id, event) VALUES ($1, 'called')`, [id]);
            }
            await skillDataModule.onUserDelete!(tx, TARGET);
            for (const table of ['skill_audit_log', 'skill_auto_select_log']) {
                const r = await tx.query(`SELECT user_id FROM ${table} WHERE user_id = ANY($1::text[])`, [[TARGET, OTHER]]);
                expect({ table, owners: r.rows.map((x) => x.user_id) }).toEqual({ table, owners: [OTHER] });
            }
        } finally {
            await tx.query('ROLLBACK').catch(() => undefined);
            tx.release();
            await pool.end();
        }
    });
});
