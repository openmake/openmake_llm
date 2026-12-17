/**
 * 작업 지표의 넘겨받기 두 종류 — **실제 Postgres**. 로컬 기기 넘겨받기는 주차 이벤트(browser_takeover), 서버 샌드박스
 * 공유 브라우저 넘겨받기는 넘겨받기 완료 감사(audit_logs)를 작업·세대마다 한 번 센다(같은 세대의 중복 감사, 시작 감사,
 * 기간 밖 작업은 빠진다). 시험 DB 에 다른 시험의 작업이 있을 수 있어 넣기 전·뒤의 차이로 본다.
 * TEST_DATABASE_URL(격리 시험 DB) 이 없으면 skip. 만든 행은 이 파일이 만든 id 로만 지운다.
 */
import { randomUUID } from 'crypto';
import { Pool } from 'pg';
import { AgentTaskOutcomeMetricsRepository, type AgentTaskOutcomeMetrics } from '../agent-task-outcome-metrics-repository';
import { AGENT_TASK_BROWSER_TAKEOVER_REASON } from '../../../config/agent-task-park-reasons';
import { AGENT_TASK_BROWSER_TAKEOVER_COMPLETED_ACTION } from '../../../config/audit-actions';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;

describeOrSkip('작업 지표 — 넘겨받기 두 종류 (실제 Postgres)', () => {
    let pool: Pool;
    const tag = `sbm-${randomUUID().slice(0, 8)}`;
    const userId = `${tag}-user`;
    const id = (name: string) => `${tag}-${name}`;
    const taskIds = ['sb-a', 'sb-b', 'local-c', 'old-d'].map(id);

    beforeAll(async () => {
        pool = new Pool({ connectionString: CONN, max: 2 });
        await pool.query(`INSERT INTO users (id, username, password_hash) VALUES ($1, $1, 'x')`, [userId]);
    });
    afterAll(async () => {
        await pool.query(`DELETE FROM audit_logs WHERE resource_type = 'agent_task' AND resource_id = ANY($1::text[])`, [taskIds]);
        await pool.query('DELETE FROM agent_tasks WHERE id = ANY($1::text[])', [taskIds]);
        await pool.query('DELETE FROM users WHERE id = $1', [userId]);
        await pool.end();
    });

    const metrics = (): Promise<AgentTaskOutcomeMetrics> => new AgentTaskOutcomeMetricsRepository(pool).getMetrics({ days: 7, failureTopN: 5 });
    const takeovers = (m: AgentTaskOutcomeMetrics) => {
        const of = (executor: string) => m.byExecutor.find((g) => g.executor === executor);
        const off = m.byThinkingLevel.find((g) => g.thinkingLevel === 'off')!;
        return {
            overall: [m.overall.browserTakeovers, m.overall.sharedBrowserTakeovers],
            sandbox: [of('sandbox')?.browserTakeovers ?? 0, of('sandbox')?.sharedBrowserTakeovers ?? 0],
            local: [of('local')?.browserTakeovers ?? 0, of('local')?.sharedBrowserTakeovers ?? 0],
            off: [off.browserTakeovers, off.sharedBrowserTakeovers],
        };
    };
    const audit = (taskId: string, action: string, details: Record<string, unknown>) => pool.query(
        `INSERT INTO audit_logs (action, user_id, resource_type, resource_id, details) VALUES ($1, $2, 'agent_task', $3, $4::jsonb)`,
        [action, userId, taskId, JSON.stringify(details)]);

    it('공유 브라우저 넘겨받기는 완료 감사를 작업·세대마다 한 번, 로컬 기기 넘겨받기와 따로 센다', async () => {
        const before = takeovers(await metrics());
        const [a, b, c, d] = taskIds;
        await pool.query(
            `INSERT INTO agent_tasks (id, user_id, goal, status, executor, created_at)
             SELECT x.id, $2, 'metrics fixture', 'completed', x.executor, NOW() - x.age
               FROM unnest($1::text[], $3::text[], $4::interval[]) AS x(id, executor, age)`,
            [[a, b, c, d], userId, ['sandbox', 'sandbox', 'local', 'sandbox'], ['1 hour', '1 hour', '1 hour', '40 days']]);
        // A: 세대 1 을 두 번(재시도 등) + 세대 2 → 2건. 시작 감사(세대 1·2·3)와 취소한 세대 3 은 세지 않는다.
        await audit(a, AGENT_TASK_BROWSER_TAKEOVER_COMPLETED_ACTION, { epoch: 1 });
        await audit(a, AGENT_TASK_BROWSER_TAKEOVER_COMPLETED_ACTION, { epoch: 1 });
        await audit(a, AGENT_TASK_BROWSER_TAKEOVER_COMPLETED_ACTION, { epoch: 2 });
        for (const epoch of [1, 2, 3]) await audit(a, 'agent_task_browser_takeover', { epoch });
        await audit(a, 'agent_task_browser_release', { epoch: 3, cancelled: true });
        // B: 강제 인계 한 번 → 1건
        await audit(b, AGENT_TASK_BROWSER_TAKEOVER_COMPLETED_ACTION, { epoch: 4, force: true });
        // C(로컬 실행): 로컬 브리지 넘겨받기 주차 한 번
        await pool.query(`INSERT INTO agent_task_events (task_id, from_status, to_status, reason) VALUES ($1, 'running', 'paused', $2)`,
            [c, AGENT_TASK_BROWSER_TAKEOVER_REASON]);
        // D: 기간(7일) 밖에 만든 작업 → 빠진다
        await audit(d, AGENT_TASK_BROWSER_TAKEOVER_COMPLETED_ACTION, { epoch: 1 });

        const after = takeovers(await metrics());
        const delta = (k: keyof typeof after) => after[k].map((v, i) => v - before[k][i]);
        expect(delta('overall')).toEqual([1, 3]);
        expect(delta('sandbox')).toEqual([0, 3]);
        expect(delta('local')).toEqual([1, 0]);
        expect(delta('off')).toEqual([1, 3]);
    });
});
