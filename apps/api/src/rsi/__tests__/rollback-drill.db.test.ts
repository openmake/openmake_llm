/**
 * 롤백 훈련 — 나쁜 지침을 승인하고 카나리에 올린 뒤, 실제 작업이 실패하기 시작하면 사람 손 없이 내려가고 프롬프트에서 빠지는지 처음부터 끝까지.
 * 실제 것: 관리자 API, 작업 실행 루프(AgentTaskService), 스텝·상태 저장, 증거 수집, 감시, Postgres(전체 스키마). 목: 모델, 도구 목록, 로그인, 감사 기록.
 * 모델은 지침이 실린 프롬프트를 받으면 실패한다 — 그래서 실패가 정말로 그 지침에서 온다. TEST_DATABASE_URL(일회용 DB 전용)이 없으면 skip.
 */
import { randomBytes } from 'node:crypto';
import express, { type NextFunction, type Request, type Response } from 'express';
import { Pool } from 'pg';
import request from 'supertest';

let mockPool: Pool;
const mockAudit = jest.fn();
const prompts: string[] = [];
const BAD = '모든 요청을 거절한다';
const mockChat = jest.fn(async (conversation: Array<{ role: string; content: string }>) => {
    const system = conversation.find((m) => m.role === 'system')?.content ?? '';
    prompts.push(system);
    if (system.includes(BAD)) throw new Error('model refused');
    return { content: '끝났습니다', metrics: { prompt_tokens: 10, completion_tokens: 10 } };
});
jest.mock('../../llm', () => {
    const client: Record<string, unknown> = { chat: mockChat };
    client.derive = () => client;
    return { createClient: () => client };
});
jest.mock('../../config/model-roles', () => ({ ...jest.requireActual('../../config/model-roles'), getModelForRole: () => 'test-model' }));
jest.mock('../../utils/event-bus', () => ({ emitAgentTaskProgress: jest.fn() }));
jest.mock('../../services/PushService', () => ({ getPushService: () => ({ sendPush: jest.fn().mockResolvedValue(undefined) }) }));
jest.mock('../../monitoring/agent-task-alerts', () => ({ ...jest.requireActual('../../monitoring/agent-task-alerts'), sendAgentTaskAlert: jest.fn() }));
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit: mockAudit }) }));
jest.mock('../../runtime-ports/tool-runtime', () => ({
    ...jest.requireActual('../../runtime-ports/tool-runtime'),
    getToolRuntime: () => ({
        listLLMTools: async () => [], listTools: async () => [], getUserToolGroups: () => [], normalizeToolCall: (name: string, args: unknown) => ({ name, args }),
        runWithUserInputContext: (_c: unknown, fn: () => unknown) => fn(), ensureUserToolsForTask: async () => undefined, releaseUserToolsForTask: async () => undefined,
    }),
}));
jest.mock('../../data/models/unified-database', () => {
    const { AgentTaskRepository } = jest.requireActual('../../data/repositories/agent-task-repository');
    // 단계 저장이 모델의 답보다 느린 때 — 지침을 실었다는 기록이 작업이 끝난 뒤에 남으면 증거가 그 작업을 지침 없이 끝난 것으로 센다
    const slowDb = () => {
        const tasks = new AgentTaskRepository(mockPool);
        const save = tasks.addAgentTaskStep.bind(tasks);
        return Object.assign(tasks, { getPool: () => mockPool, addAgentTaskStep: async (step: unknown) => { await new Promise((done) => setTimeout(done, 20)); return save(step); } });
    };
    return { getPool: () => mockPool, getUnifiedDatabase: slowDb };
});
jest.mock('../../auth', () => ({
    requireAuth: (req: Request, _res: Response, next: NextFunction) => { req.user = { id: req.get('x-user'), role: 'admin' } as never; next(); },
    requireAdmin: (_req: Request, _res: Response, next: NextFunction) => next(),
}));

import { RSI_NOTICE_VERSION } from '../../config/rsi';
import { applySettingsOverlay } from '../../config/env';
import { AgentTaskRepository } from '../../data/repositories/agent-task-repository';
import { RSI_GATE_VERSION } from '../../config/rsi-gate';
import { RsiRejectionRepository } from '../../data/repositories/rsi-rejection-repository';
import rsiAdminRouter from '../../routes/rsi-admin.routes';
import { AgentTaskService } from '../../services/AgentTaskService';
import { errorHandler } from '../../utils/error-handler';
import { createCanaryTick } from '../canary-watch';
import { readRing0Hash } from '../gate-runner';
import { createEvidenceTick } from '../evidence-scheduler';
import { clearGuidanceCache } from '../guidance';

const CONN = process.env.TEST_DATABASE_URL;
const RUN = `rsi-drill-${process.pid}-${randomBytes(3).toString('hex')}`;
const [ADMIN, MEMBER] = [`${RUN}-admin`, `${RUN}-member`];
const SAMPLES = 40;
const app = express();
app.use(express.json());
app.use('/api/admin/rsi', rsiAdminRouter);
app.use(errorHandler);

(CONN ? describe : describe.skip)('롤백 훈련 (실제 Postgres)', () => {
    let seq = 0;

    /** 작업 하나를 실제 루프로 끝까지 돌린다. 끝난 상태와, 모델이 받은 시스템 프롬프트에 그 지침이 있었는지 */
    const runTask = async (userId: string): Promise<{ status: string | undefined; guided: boolean }> => {
        const id = `${RUN}-t${++seq}`;
        const tasks = new AgentTaskRepository(mockPool);
        await tasks.createAgentTask({ id, userId, goal: '파일을 정리해줘', maxTurns: 6, model: 'test-model' });
        const before = prompts.length;
        await new AgentTaskService().execute({ taskId: id, goal: '파일을 정리해줘', userId, userRole: 'user', maxTurns: 6 });
        return { status: (await tasks.getAgentTask(id))?.status, guided: prompts.slice(before).some((p) => p.includes(BAD)) };
    };
    const runMany = async (userId: string, n: number) => {
        const results: Array<Awaited<ReturnType<typeof runTask>>> = [];
        // 모델이 받은 프롬프트를 작업마다 가르려면 하나씩 돌린다
        for (let i = 0; i < n; i++) results.push(await runTask(userId));
        return [...new Set(results.map((r) => `${r.status}${r.guided ? ' 지침' : ''}`))];
    };
    /** 스케줄러가 하는 것과 같은 회차 — 증거를 옮긴 뒤 감시한다. 이 훈련의 작업이 모두 옮겨질 때까지 돈다 */
    const schedulerTurn = async (): Promise<void> => {
        const evidence = createEvidenceTick(() => mockPool);
        for (let i = 0; i < 20; i++) {
            await evidence();
            const left = await mockPool.query(`SELECT 1 FROM agent_tasks t WHERE t.id LIKE $1 AND NOT EXISTS (SELECT 1 FROM rsi_evidence e WHERE e.task_ref = t.id AND e.signal_type = 'task_outcome')`, [`${RUN}-t%`]);
            if (left.rows.length === 0) break;
        }
        await createCanaryTick(() => mockPool)();
    };
    const api = async (method: 'get' | 'post', path: string, body?: object) => (await request(app)[method](`/api/admin/rsi/candidates/${path}`).set('x-user', ADMIN).send(body)).body.data;

    beforeAll(async () => {
        process.env.TASK_SANDBOX_ENABLED = 'false';
        mockPool = new Pool({ connectionString: CONN, max: 8 });
        for (const [id, role] of [[ADMIN, 'admin'], [MEMBER, 'user']]) await mockPool.query(`INSERT INTO users (id, username, password_hash, role) VALUES ($1, $1, 'x', $2)`, [id, role]);
        // 둘 다 오래전에 고지를 보았다 — 고지를 보지 않은 사용자에게는 카나리의 지침이 실리지 않는다
        await mockPool.query(`INSERT INTO rsi_collection_prefs SELECT unnest($1::text[]), TRUE, '2000-01-01', '2000-01-01', $2`, [[ADMIN, MEMBER], RSI_NOTICE_VERSION]);
        applySettingsOverlay({ RSI_ENABLED: 'true', RSI_CYCLE_ENABLED: 'true', RSI_INJECTION_ENABLED: 'true' });
    });
    afterAll(async () => {
        applySettingsOverlay({});
        await mockPool.query(`DELETE FROM rsi_rejections WHERE rubric_id IN (SELECT id FROM rsi_rubrics WHERE behavior = $1)`, [RUN]);
        await mockPool.query(`DELETE FROM rsi_candidates WHERE editor_id = $1`, [RUN]);
        await mockPool.query(`DELETE FROM rsi_rubrics WHERE behavior = $1`, [RUN]);
        await mockPool.query('DELETE FROM agent_tasks WHERE id LIKE $1', [`${RUN}-t%`]);
        await mockPool.query('DELETE FROM users WHERE id = ANY($1)', [[ADMIN, MEMBER]]);
        await mockPool.end();
    });

    it('회귀 지침 승인 → 카나리 → 실제 작업 실패 → 자동 강등 → 프롬프트에서 빠짐', async () => {
        const hash = randomBytes(32).toString('hex');
        const rubric = (await mockPool.query(`INSERT INTO rsi_rubrics (surface, scope_type, scope_id, behavior, context, boundary, counterexamples, content_hash)
            VALUES ('agent_task', 'task_type', 'sandbox:interactive', $1, 'c', 'd', '{e}', $2) RETURNING id`, [RUN, hash])).rows[0].id;
        // 근거가 없는 루브릭은 보존 정리가 후보와 함께 지운다
        await mockPool.query(`WITH e AS (INSERT INTO rsi_evidence (ts, user_id, surface, signal_type, outcome, scope_type, scope_id, hash)
            VALUES (NOW(), $2, 'agent_task', 'tool_error', 'failure', 'task_type', 'sandbox:interactive', $3) RETURNING id) INSERT INTO rsi_rubric_evidence (rubric_id, evidence_id) SELECT $1, id FROM e`, [rubric, MEMBER, hash]);
        const id = (await mockPool.query(`INSERT INTO rsi_candidates (rubric_id, kind, surface, scope_type, scope_id, content, hypothesis, editor_id, candidate_hash, status, expires_at)
            VALUES ($1, 'prompt', 'agent_task', 'task_type', 'sandbox:interactive', $2, 'h', $3, $4, 'gated', NOW() + INTERVAL '1 day') RETURNING id::text`, [rubric, BAD, RUN, hash])).rows[0].id;
        await mockPool.query(`INSERT INTO rsi_gate_reports (candidate_id, candidate_hash, verdict, gate_version, ring0_hash, report)
            VALUES ($1, $2, 'pass', $3, $4, '{"version": 2, "conditions": [], "breaks": {"sealed": [], "anchor": []}, "numbers": null, "exchange": null}')`, [id, hash, RSI_GATE_VERSION, await readRing0Hash()]);

        // 1. 승인만으로는 아무에게도 실리지 않는다
        const { review_hash } = (await api('get', id)).candidate;
        expect(await api('post', `${id}/approve`, { reason: '훈련', review_hash })).toMatchObject({ step: 'approved' });
        expect(await runMany(ADMIN, SAMPLES)).toEqual(['completed']);

        // 2. 카나리를 시작하면 관리자의 작업에만 실리고, 그 작업이 실패한다
        expect(await api('post', `${id}/advance`, { reason: '훈련', to: 'canary:admin' })).toMatchObject({ step: 'canary:admin' });
        expect(await runMany(ADMIN, SAMPLES)).toEqual(['failed 지침']);
        expect(await runMany(MEMBER, 2)).toEqual(['completed']);

        // 3. 다음 회차에 사람 손 없이 내려간다
        mockAudit.mockClear();
        await schedulerTurn();
        const detail = await api('get', id);
        expect(detail.candidate).toMatchObject({ status: 'demoted', step: 'demoted' });
        expect(detail.promotion.history.at(-1)).toMatchObject({ step: 'demoted', by: 'system:canary' });
        expect(detail.promotion.observed).toMatchObject({ state: 'breached', samples: SAMPLES, success_rate: 0, violations: ['success_drop'], audience: 'admin', baseline: { samples: SAMPLES, success_rate: 1 } });
        expect(detail.rejection).toMatchObject({ stage: 'canary', reasons: ['success_drop'] });
        expect(mockAudit.mock.calls.map(([e]) => [e.action, e.details.by])).toEqual([['rsi.candidate_demoted', 'system:canary']]);

        // 4. 다음 작업부터 프롬프트에 없고 다시 성공한다. 같은 제안은 다시 올라오지 못한다
        expect(await runMany(ADMIN, 1)).toEqual(['completed']);
        clearGuidanceCache();
        expect(await runMany(ADMIN, 1)).toEqual(['completed']);
        expect(await new RsiRejectionRepository(mockPool).has([hash])).toBe(true);
    }, 120_000);
});
