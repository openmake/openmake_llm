/**
 * 공유 브라우저 시험의 임시 스키마·호출 실행 도우미 — 실제 저장소(임시 PostgreSQL)와 호출 실행기를 함께 돌린다.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { Client, Pool } from 'pg';
import { AgentTaskBrowserRepository } from '../../data/repositories/agent-task-browser-repository';
import { newBrowserCallId } from '../../services/agent-task/browser-turn';
import { runBrowserActions, type UnresolvedWriteGate } from '../../services/task-sandbox/browser-call-runner';
import type { SharedBrowserSession } from '../../services/task-sandbox/browser-session-service';
import { runWithToolCallContext, type BrowserCallContext } from '../../utils/tool-call-context';

export const REPO_ROOT = resolve(__dirname, '../../../../..');
export const readMigration = (file: string) => readFileSync(resolve(REPO_ROOT, 'db/migrations', file), 'utf8');
export type Action = Record<string, unknown> & { type: string };
export const denyGate: UnresolvedWriteGate = { ask: async () => ({ decision: 'denied', waitedMs: 0 }) };

export interface Ran { text: string; payload: Record<string, unknown> | null; ctx: BrowserCallContext; notRun: boolean }

export async function runCall(
    session: SharedBrowserSession, callId: string, actions: Action[],
    opts: { checkpointSaved?: boolean; signal?: AbortSignal; gate?: UnresolvedWriteGate } = {},
): Promise<Ran> {
    const ctx: BrowserCallContext = { callId, userId: 'u1', checkpointSaved: opts.checkpointSaved ?? true, onWaited: () => undefined };
    const exec = await runWithToolCallContext({ browserCall: ctx }, () => runBrowserActions({ actions }, { signal: opts.signal }, {
        session, gate: opts.gate ?? denyGate, writeShot: async () => undefined,
    }));
    let payload: Record<string, unknown> | null = null;
    try { payload = JSON.parse(exec.stdout) as Record<string, unknown>; } catch { payload = null; }
    return { text: `${exec.stdout}\n${exec.stderr}`, payload, ctx, notRun: ctx.settlement?.notRun === true };
}
/** 결과 스텝이 저장됐다고 보고 정리(ack·화면 본 세대)를 부른다 */
export const settle = async (r: Ran): Promise<void> => { await r.ctx.settlement?.settle?.(); };
export const statuses = (r: Ran) => ((r.payload?.results ?? []) as Array<{ status?: string }>).map((x) => x.status);

/** 브라우저 두 표와 최소한의 agent_tasks 만 있는 스키마 */
export function browserSchema(connectionString: string) {
    const schema = 'shared_browser_' + randomUUID().replaceAll('-', '');
    const pool = new Pool({ connectionString, max: 6, options: `-c search_path=${schema}` });
    const repo = new AgentTaskBrowserRepository(pool);
    return {
        pool, repo,
        async create(): Promise<void> {
            await pool.query(`CREATE SCHEMA "${schema}"`);
            await pool.query('CREATE TABLE agent_tasks (id TEXT PRIMARY KEY, status TEXT NOT NULL)');
            await pool.query(readMigration('231_agent_task_browser.sql'));
            await pool.query(readMigration('232_agent_task_browser_call_write.sql'));
        },
        async drop(): Promise<void> {
            // 시험 공용 설정(jest.setup-after-env)이 파일 끝에서 풀을 먼저 닫는다 — 스키마는 따로 연결해 지운다
            const client = new Client({ connectionString });
            await client.connect();
            try { await client.query(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`); } finally { await client.end(); }
        },
        async newTask(status = 'running'): Promise<string> {
            const taskId = `t${randomBytes(5).toString('hex')}`;
            await pool.query('INSERT INTO agent_tasks VALUES ($1, $2)', [taskId, status]);
            return taskId;
        },
        async plan(taskId: string, n = 1): Promise<string[]> {
            const ids = Array.from({ length: n }, () => newBrowserCallId());
            await repo.planCalls(taskId, ids);
            return ids;
        },
    };
}
