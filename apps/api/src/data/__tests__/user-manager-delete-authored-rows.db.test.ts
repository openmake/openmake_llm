/**
 * 계정 삭제 시 사용자가 쓴 글이 남지 않는다 — 실제 Postgres(TEST_DATABASE_URL — 일회용 DB 전용, 없으면 skip).
 *
 * agent_feedback(코멘트·질문·답변)·agent_usage_logs(질문·응답 미리보기)는 users FK 가 ON DELETE SET NULL 이라
 * deleteUser 가 지우지 않으면 user_id 만 NULL 이 된 채 글이 남는다. 그래서 행을 user_id 가 아니라 **행 id·글 표식**으로 확인한다
 * (SET NULL 이 되면 `WHERE user_id = 지운 사용자` 는 수정이 없어도 0 이다).
 *  ① 지운 사용자의 두 표 행이 없다(행 id·글 표식 모두 0)
 *  ② 다른 사용자의 행은 user_id 와 글이 그대로 남는다
 */
import { Pool } from 'pg';
import { randomUUID } from 'crypto';

const CONN = process.env.TEST_DATABASE_URL;
let mockPool: Pool;
jest.mock('../models/unified-database', () => ({
    getPool: () => mockPool,
    getUnifiedDatabase: () => ({ getPool: () => mockPool }),
}));
jest.mock('../../services/local-bridge/registry', () => ({ getLocalBridgeRegistry: () => ({ disconnectByUser: jest.fn() }) }));

import { getUserManager } from '../user-manager';
import { getAddonDataModules } from '../../addon-host/addon-data';

const describeOrSkip = CONN ? describe : describe.skip;
const TAG = randomUUID().replace(/-/g, '').slice(0, 10);
const ids = { target: `erase-target-${TAG}`, other: `erase-other-${TAG}` };
/** 지운 사용자의 글 표식 — SET NULL 로 남았는지 글로도 찾는다 */
const MARK = `erase-mark-${TAG}`;
const AGENT = `erase-agent-${TAG}`;

describeOrSkip('UserManager.deleteUser — 사용자가 쓴 글(agent_feedback·agent_usage_logs) 삭제 (실제 Postgres)', () => {
    const feedbackIds = { target: [`fb-t1-${TAG}`, `fb-t2-${TAG}`], other: `fb-o-${TAG}` };
    const usageIds: { target: number[]; other: number } = { target: [], other: 0 };

    beforeAll(async () => {
        mockPool = new Pool({ connectionString: CONN, max: 4 });
        for (const id of Object.values(ids)) {
            await mockPool.query(`INSERT INTO users (id, username, password_hash, role) VALUES ($1, $1, 'x', 'user')`, [id]);
        }
        await getUserManager().ensureReady().catch(() => undefined);

        for (const id of feedbackIds.target) {
            await mockPool.query(
                `INSERT INTO agent_feedback (id, agent_id, user_id, rating, comment, query, response)
                 VALUES ($1, $2, $3, 1, $4, $4, $4)`,
                [id, AGENT, ids.target, `${MARK} 사용자가 쓴 글`],
            );
        }
        await mockPool.query(
            `INSERT INTO agent_feedback (id, agent_id, user_id, rating, comment, query, response)
             VALUES ($1, $2, $3, 5, '다른 사용자 코멘트', '다른 사용자 질문', '다른 사용자 답변')`,
            [feedbackIds.other, AGENT, ids.other],
        );
        for (let i = 0; i < 2; i++) {
            const r = await mockPool.query(
                `INSERT INTO agent_usage_logs (user_id, agent_id, query, response_preview) VALUES ($1, $2, $3, $3) RETURNING id`,
                [ids.target, AGENT, `${MARK} 질문 ${i}`],
            );
            usageIds.target.push(Number(r.rows[0].id));
        }
        const o = await mockPool.query(
            `INSERT INTO agent_usage_logs (user_id, agent_id, query, response_preview) VALUES ($1, $2, '다른 사용자 질문', '다른 사용자 응답') RETURNING id`,
            [ids.other, AGENT],
        );
        usageIds.other = Number(o.rows[0].id);
    });

    afterAll(async () => {
        await mockPool.query(`DELETE FROM agent_feedback WHERE agent_id = $1`, [AGENT]);
        await mockPool.query(`DELETE FROM agent_usage_logs WHERE agent_id = $1`, [AGENT]);
        await mockPool.query(`DELETE FROM users WHERE id = ANY($1::text[])`, [Object.values(ids)]);
        await mockPool.end();
    });

    it('① 지운 사용자의 두 표 행이 없다 ② 다른 사용자의 행은 그대로', async () => {
        // 실제 add-on 데이터 모듈(fail-closed) 그대로 — 불러오지 못한 모듈이 있으면 삭제가 거절돼 이 테스트가 깨진다
        expect(getAddonDataModules().filter((m) => m.error)).toEqual([]);
        expect(await getUserManager().deleteUser(ids.target)).toBe(true);

        const fb = await mockPool.query(
            `SELECT id, user_id, comment FROM agent_feedback WHERE agent_id = $1 OR comment LIKE $2 ORDER BY id`, [AGENT, `${MARK}%`]);
        expect(fb.rows).toEqual([{ id: feedbackIds.other, user_id: ids.other, comment: '다른 사용자 코멘트' }]);

        const usage = await mockPool.query(
            `SELECT id, user_id, query FROM agent_usage_logs WHERE agent_id = $1 OR query LIKE $2 OR response_preview LIKE $2 ORDER BY id`,
            [AGENT, `${MARK}%`]);
        expect(usage.rows).toEqual([{ id: usageIds.other, user_id: ids.other, query: '다른 사용자 질문' }]);
        expect(usageIds.target).toHaveLength(2);
    });
});
