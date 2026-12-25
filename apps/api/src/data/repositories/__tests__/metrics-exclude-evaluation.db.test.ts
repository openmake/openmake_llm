/**
 * 관리자 화면의 작업 통계와 멈춘 작업 감시(알림)는 평가가 돌린 작업을 세지 않는다 — 똑같은 작업을 사용자의 것으로 넣으면 수가 바뀌고, 평가의 것으로 넣으면 하나도 바뀌지 않는다.
 *
 * 한 트랜잭션 안에서 넣고 되돌린다. 다른 시험이 넣는 행은 보이지 않고 NOW() 도 멈춰 있어, 수가 달라지면 여기서 넣은 것 때문이다.
 */
import { randomUUID } from 'crypto';
import { Pool, type PoolClient } from 'pg';
import { AGENT_TASK_MODEL_WAIT_REASON } from '../../../config/agent-task-park-reasons';
import { evalTaskKey } from '../../../config/evaluation-run';
import { sampleQueueDepth } from '../../../monitoring/queue-depth-sampler';
import { AgentTaskMetricsRepository } from '../agent-task-metrics-repository';
import { AgentTaskOutcomeMetricsRepository } from '../agent-task-outcome-metrics-repository';
import { AgentTaskProgressRepository } from '../agent-task-progress-repository';
import { AgentTaskRepository } from '../agent-task-repository';
import { AgentTaskStabilityMetricsRepository } from '../agent-task-stability-metrics-repository';
import { OpsMetricsRepository } from '../ops-metrics-repository';
import { SloRepository } from '../slo-repository';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;
const USER = `metrics-${randomUUID().slice(0, 8)}`;
const MANY = 10_000;

describeOrSkip('관리자 화면의 작업 통계·멈춘 작업 감시와 평가의 작업', () => {
    let pool: Pool, tx: PoolClient;

    beforeAll(async () => {
        pool = new Pool({ connectionString: CONN });
        tx = await pool.connect();
        await tx.query('BEGIN ISOLATION LEVEL REPEATABLE READ');
        await tx.query(`INSERT INTO users (id, username, password_hash) VALUES ($1, $1, 'x')`, [USER]);
    });

    afterAll(async () => {
        await tx.query('ROLLBACK');
        tx.release();
        await pool.end();
    });

    /** 통계와 감시마다 걸리는 것이 하나씩은 있는 작업들 */
    async function addTasks(kind: 'user' | 'eval'): Promise<void> {
        const add = async (name: string, status: string, over: Record<string, unknown> = {}): Promise<string> => {
            const id = randomUUID();
            const row = { id, user_id: USER, goal: name, status, create_idempotency_key: kind === 'eval' ? evalTaskKey(id) : null, total_tokens: 100, ...over };
            const cols = Object.keys(row);
            await tx.query(`INSERT INTO agent_tasks (${cols.join(', ')}) VALUES (${cols.map((_, i) => `$${i + 1}`).join(', ')})`, Object.values(row));
            return id;
        };
        const step = (id: string, n: number, type: string, content: string) => tx.query(
            `INSERT INTO agent_task_steps (task_id, step_number, step_type, tool_name, content, plan_step_index) VALUES ($1, $2, $3, 'bash', $4, 0)`, [id, n, type, content]);
        const event = (id: string, from: string, to: string, reason: string | null) => tx.query(
            'INSERT INTO agent_task_events (task_id, from_status, to_status, reason) VALUES ($1, $2, $3, $4)', [id, from, to, reason]);
        const done = await add('done', 'completed', { completed_at: new Date(), completion_path: 'terminate', judge_verdict: 'achieved', verification_status: 'passed', plan: JSON.stringify([{ title: 'a' }]) });
        await event(done, 'queued', 'running', null);
        await step(done, 1, 'retry', '일시적 LLM 오류 — 재시도 1');
        await step(done, 2, 'tool_result', 'ok');
        const failed = await add('failed', 'failed', { completed_at: new Date(), error: 'server restarted', failure_class: 'interrupted', verification_status: 'failed' });
        await event(failed, 'running', 'failed', 'server restarted');
        await step(failed, 1, 'tool_result', 'Error: boom');
        await add('queued', 'queued');
        await add('running', 'running');
        const longAgo = { updated_at: new Date(Date.now() - 3_600_000) };
        await add('stalled', 'running', longAgo);
        await add('forgotten', 'pending', longAgo);
        await event(await add('model-wait', 'paused'), 'running', 'paused', AGENT_TASK_MODEL_WAIT_REASON);
    }

    /** 화면과 감시가 읽는 조회 모두 */
    async function read(): Promise<Record<string, unknown>> {
        const db = tx as unknown as Pool;
        const tasks = new AgentTaskMetricsRepository(db), ops = new OpsMetricsRepository(db), queue = new AgentTaskRepository(db);
        const watch = new AgentTaskProgressRepository(db);
        const outcome = await new AgentTaskOutcomeMetricsRepository(db).getMetrics({ days: 1, failureTopN: MANY });
        return {
            toolErrors: await tasks.getToolErrorSummary(1),
            toolErrorStatuses: await tasks.getToolErrorTaskStatusDistribution(1),
            toolErrorSignatures: await tasks.getToolErrorSignatures(1, MANY),
            toolErrorTools: await tasks.getToolErrorByToolName(1, MANY),
            completion: await tasks.getCompletionVerdictDistribution(1),
            verification: await tasks.getVerificationStatusDistribution(1),
            failureReasons: await tasks.getFailureReasons(1, MANY),
            interventions: await tasks.getInterventionCounts(1),
            planCoverage: await tasks.getPlanAttributionCoverage(1),
            outcomeOverall: outcome.overall,
            outcomeByExecutor: outcome.byExecutor,
            outcomeByThinkingLevel: outcome.byThinkingLevel,
            outcomeFailures: outcome.topFailures,
            stability: await new AgentTaskStabilityMetricsRepository(db).getStability(1),
            failedRuns: await ops.getFailedRuns(1, MANY, 80, 80),
            slowestRuns: await ops.getSlowestRuns(1, MANY, 80, 80),
            runsSummary: await ops.getRunsSummary(1),
            runsByModel: await ops.getRunsByModel(1),
            tokensByUser: await ops.getTaskTokensByUser(1, MANY),
            slo: [...(await new SloRepository(db).agentTaskCounts([1])).entries()],
            failedQueue: await queue.listFailedAgentTasks({ sinceDays: 1, limit: MANY }),
            activeQueue: await queue.countActiveAgentTasksByStatus(),
            watchStalled: await watch.listStaleRunningTasks(60_000, MANY),
            watchModelWait: await watch.summarizeParkedByReason(AGENT_TASK_MODEL_WAIT_REASON, 0, MANY),
            watchForgotten: await watch.summarizeStalePendingTasks(60_000, MANY),
            queueDepth: (await sampleQueueDepth(db, { queueStats: () => ({ globalActive: 0, pending: 0 }), vllmWaiting: () => 0, now: 0 })).snapshot.agent_task_queued_db,
        };
    }

    it('사용자의 작업은 모든 통계와 감시에 들고, 평가의 작업은 어디에도 들지 않는다', async () => {
        const before = await read();
        await addTasks('user');
        const withUser = await read();
        const unchanged = Object.keys(before).filter((k) => JSON.stringify(before[k]) === JSON.stringify(withUser[k]));
        expect(unchanged).toEqual([]);
        await addTasks('eval');
        expect(await read()).toEqual(withUser);
    });
});
