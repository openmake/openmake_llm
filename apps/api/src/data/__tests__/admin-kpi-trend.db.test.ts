/**
 * 관리자 "오늘 요청" 카드의 추세(시안 v2 AD2, 2026-12-13) — 실제 Postgres.
 * TEST_DATABASE_URL 이 없으면 skip 한다(일회용 컨테이너 전용). 일회용 스키마에 필요한 표만 만들고 끝나면 지운다.
 *
 *  ① 일별 집계의 queries — 그날의 사용자 질문(role 'user')만 센다(messages 는 종전대로 전체)
 *  ② /api/admin/stats 의 today_queries_prev_week — 지난주 같은 요일 0시부터 같은 시각까지만 센다
 */
jest.mock('../models/unified-database', () => ({ getPool: jest.fn() }));
jest.mock('../../utils/logger', () => ({
    createLogger: () => ({ info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() }),
    logger: { info: jest.fn(), warn: jest.fn(), error: jest.fn(), debug: jest.fn() },
}));

import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import type { Request, Response } from 'express';
import { getPool } from '../models/unified-database';
import { ConversationRepository } from '../repositories/conversation-repository';
import { getStats, statsWindows } from '../../controllers/admin-conversations.controller';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;
const SCHEMA = `t_admin_kpi_${randomUUID().replace(/-/g, '').slice(0, 12)}`;

describeOrSkip('관리자 오늘 요청 추세 — 일회용 스키마', () => {
    let admin: Pool;
    let pool: Pool;

    async function message(role: string, at: Date) {
        await pool.query(`INSERT INTO conversation_messages (session_id, role, content, created_at) VALUES ('s1', $1, 'x', $2)`, [role, at.toISOString()]);
    }

    beforeAll(async () => {
        admin = new Pool({ connectionString: CONN, max: 1 });
        await admin.query(`CREATE SCHEMA ${SCHEMA}`);
        await admin.query(`CREATE TABLE ${SCHEMA}.conversation_sessions (id TEXT PRIMARY KEY, created_at TIMESTAMPTZ DEFAULT NOW())`);
        await admin.query(`CREATE TABLE ${SCHEMA}.conversation_messages (
            id SERIAL PRIMARY KEY, session_id TEXT NOT NULL REFERENCES ${SCHEMA}.conversation_sessions(id) ON DELETE CASCADE,
            role TEXT NOT NULL, content TEXT NOT NULL, created_at TIMESTAMPTZ DEFAULT NOW(), interrupted BOOLEAN NOT NULL DEFAULT FALSE)`);
        await admin.query(`INSERT INTO ${SCHEMA}.conversation_sessions (id) VALUES ('s1')`);
        pool = new Pool({ connectionString: CONN, max: 4, options: `-c search_path=${SCHEMA},public` });
        (getPool as jest.Mock).mockReturnValue(pool);
    });

    afterAll(async () => {
        await pool?.end();
        await admin?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
        await admin?.end();
    });

    beforeEach(async () => {
        await pool.query('DELETE FROM conversation_messages');
    });

    it('① 일별 queries 는 사용자 질문만 — messages·sessions 는 종전 그대로', async () => {
        const now = new Date();
        await message('user', now);
        await message('assistant', now);
        await message('user', now);
        await message('system', now);
        const rows = await new ConversationRepository(pool).getDailyConversationCounts(14);
        expect(rows).toHaveLength(1);
        expect({ messages: Number(rows[0].messages), sessions: Number(rows[0].sessions), queries: Number(rows[0].queries) })
            .toEqual({ messages: 4, sessions: 1, queries: 2 });
    });

    it('② 지난주 같은 요일 0시 ~ 같은 시각까지의 사용자 질문만 센다', async () => {
        const now = new Date();
        const { todayStart, prevWeekStart, prevWeekNow } = statsWindows(now);
        // 오늘: 질문 2(답 1은 세지 않음)
        await message('user', now);
        await message('user', new Date(Math.max(todayStart.getTime(), now.getTime() - 1000)));
        await message('assistant', now);
        // 지난주 같은 요일: 0시 정각(포함) · 같은 시각 1분 전(포함) · 답(제외) · 같은 시각 1분 뒤(제외 — 아직 오지 않은 시각)
        await message('user', prevWeekStart);
        await message('user', new Date(Math.max(prevWeekStart.getTime(), prevWeekNow.getTime() - 60_000)));
        await message('assistant', prevWeekStart);
        await message('user', new Date(prevWeekNow.getTime() + 60_000));
        // 지난주 그 전날 끝(제외)
        await message('user', new Date(prevWeekStart.getTime() - 1000));

        const json = jest.fn();
        await getStats({} as Request, { json, status: () => ({ json }) } as unknown as Response);
        const data = json.mock.calls[0][0].data;
        expect(data.today_queries).toBe(2);
        expect(data.today_queries_prev_week).toBe(2);
        expect(data.total_messages).toBe(8);
    });
});
