/**
 * 서버를 띄우면 이전 서버가 끊긴 채 남긴 작업과 리서치가 정리된다 — 실제 Postgres(TEST_DATABASE_URL — 일회용 DB 전용, 없으면 skip).
 * DB 밖의 것(모델 서버·라우트·add-on)만 대역이고, 스키마·정리·대화 DB·마이그레이션은 서버가 부르는 그대로 돈다.
 */
import { randomUUID } from 'node:crypto';
import { createServer, type AddressInfo } from 'node:net';
import { Pool } from 'pg';
import { evalTaskKey } from '../config/evaluation-run';
import { BootExit, loadServer } from './helpers/server-boot';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;
const TAG = `boot-${randomUUID().slice(0, 8)}`;

const freePort = (): Promise<number> => new Promise((resolve, reject) => {
    const probe = createServer().once('error', reject).listen(0, () => {
        const { port } = probe.address() as AddressInfo;
        probe.close(() => resolve(port));
    });
});

describeOrSkip('서버를 띄우면 끊긴 작업이 정리된다', () => {
    let pool: Pool;
    const id = (name: string): string => `${TAG}-${name}`;

    beforeAll(() => { pool = new Pool({ connectionString: CONN, max: 2 }); });
    beforeEach(async () => {
        jest.resetModules();
        const add = (name: string, status: string, key: string | null = null) => pool.query(
            `INSERT INTO agent_tasks (id, goal, status, create_idempotency_key) VALUES ($1, 'g', $2, $3)`, [id(name), status, key]);
        await add('running', 'running');
        await add('done', 'completed');
        await add('eval', 'running', evalTaskKey(id('eval')));
        await pool.query(`INSERT INTO research_sessions (id, topic, status) VALUES ($1, 't', 'running')`, [id('research')]);
    });
    afterEach(async () => {
        jest.restoreAllMocks();
        await (require('../data/models/unified-database') as typeof import('../data/models/unified-database')).closeDatabase();
        await pool.query('DELETE FROM agent_tasks WHERE id LIKE $1', [`${TAG}-%`]);
        await pool.query('DELETE FROM research_sessions WHERE id LIKE $1', [`${TAG}-%`]);
    });
    afterAll(async () => { await pool.end(); });

    /** 이름 → 상태(작업은 오류까지) */
    async function planted(): Promise<Record<string, string>> {
        const { rows } = await pool.query<{ id: string; state: string }>(
            `SELECT id, concat_ws(': ', status, error) AS state FROM agent_tasks WHERE id LIKE $1
             UNION ALL SELECT id, status FROM research_sessions WHERE id LIKE $1`, [`${TAG}-%`]);
        return Object.fromEntries(rows.map((r) => [r.id.slice(TAG.length + 1), r.state]));
    }
    const CLEANED = { running: 'failed: server restarted', done: 'completed', eval: 'running', research: 'failed' };

    it('끝까지 뜬 서버 — 사용자의 작업과 리서치는 실패로 적히고, 끝난 작업과 평가의 작업은 그대로다', async () => {
        expect(await planted()).toEqual({ running: 'running', done: 'completed', eval: 'running', research: 'running' });
        const trace: string[] = [];
        const server = loadServer({ trace }, await freePort());
        await server.start();
        await server.stop();
        expect(trace).toEqual(['클러스터', '모델 검증', '계정', '스케줄러']);
        expect(await planted()).toEqual(CLEANED);
        const { rows } = await pool.query('SELECT from_status, to_status, reason FROM agent_task_events WHERE task_id = $1', [id('running')]);
        expect(rows).toEqual([{ from_status: 'running', to_status: 'failed', reason: 'server restarted' }]);
    });

    it('모델 검증에서 죽은 부팅 — 그래도 정리는 끝나 있다', async () => {
        const trace: string[] = [];
        await expect(loadServer({ trace, validateModels: async () => { throw new Error('등록되지 않은 모델'); } }).start()).rejects.toThrow(BootExit);
        expect(trace).toEqual(['클러스터', '모델 검증', '종료 1']);
        expect(await planted()).toEqual(CLEANED);
    });
});
