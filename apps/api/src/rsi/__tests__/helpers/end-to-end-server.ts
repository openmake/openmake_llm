/**
 * RSI 전 구간 시험의 서버 — 모듈을 바꿔 끼우지 않고, 서버가 부팅할 때와 같은 순서로 실제 라우터·add-on·DB 를 띄운다. 바깥은 둘뿐이다:
 *   · 모델: OpenAI 호환 HTTP 로 답하는 가짜 서버(LLM_BASE_URL 이 가리킨다)
 *   · DB: 이 시험만 쓰는 일회용 데이터베이스(TEST_DATABASE_URL 의 서버에 새로 만들고 끝나면 지운다)
 * 같은 DB 에 붙는 서버를 다른 프로세스로 하나 더 띄울 수 있다(end-to-end-process).
 *
 * 설정 상수는 모듈을 읽는 때에 env 를 보므로, 서버 코드는 env 를 채운 뒤에 불러온다. 그래서 이 파일과 시험 파일은 서버 모듈을 정적으로 import 하지 않는다.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { Client, type Pool } from 'pg';
import { WebSocket, WebSocketServer } from 'ws';
import { RSI_NOTICE_VERSION } from '../../../config/rsi';
import { bootStage } from './end-to-end-boot';

export interface ModelRequest {
    model: string;
    stream?: boolean;
    messages: Array<{ role: string; content: unknown }>;
    tools?: Array<{ function: { name: string } }>;
}
export interface ModelReply {
    content?: string;
    tool?: { name: string; args: Record<string, unknown> };
    /** 200 이 아니면 그 상태로 실패한다 */
    status?: number;
}

export const systemOf = (r: ModelRequest): string => r.messages.filter((m) => m.role === 'system').map((m) => String(m.content)).join('\n');
export const lastUserOf = (r: ModelRequest): string => String(r.messages.filter((m) => m.role === 'user').at(-1)?.content ?? '');

const USAGE = { prompt_tokens: 100, completion_tokens: 20, total_tokens: 120 };

/** OpenAI 호환 가짜 모델 — 받은 요청을 모두 남기고, 답은 reply 가 정한다 */
export class FakeModel {
    readonly requests: ModelRequest[] = [];
    private server: Server | null = null;

    constructor(private readonly models: readonly string[], private readonly reply: (r: ModelRequest) => ModelReply | Promise<ModelReply>) {}

    async start(): Promise<string> {
        const app = express();
        app.use(express.json({ limit: '50mb' }));
        app.get('/v1/models', (_req, res) => { res.json({ object: 'list', data: this.models.map((id) => ({ id, object: 'model' })) }); });
        app.post('/v1/chat/completions', async (req, res) => {
            const body = req.body as ModelRequest;
            this.requests.push(body);
            const { content = '', tool, status = 200 } = await this.reply(body);
            if (status !== 200) { res.status(status).json({ error: { message: 'fake model refused', type: 'invalid_request_error' } }); return; }
            const calls = tool && [{ index: 0, id: `call_${this.requests.length}`, type: 'function', function: { name: tool.name, arguments: JSON.stringify(tool.args) } }];
            const message = { role: 'assistant', content, ...(calls ? { tool_calls: calls } : {}) };
            const finish = calls ? 'tool_calls' : 'stop';
            const head = { id: `chatcmpl-${this.requests.length}`, created: 0, model: body.model };
            if (!body.stream) { res.json({ ...head, object: 'chat.completion', choices: [{ index: 0, message, finish_reason: finish }], usage: USAGE }); return; }
            res.setHeader('Content-Type', 'text/event-stream');
            const send = (chunk: object): void => { res.write(`data: ${JSON.stringify({ ...head, object: 'chat.completion.chunk', ...chunk })}\n\n`); };
            send({ choices: [{ index: 0, delta: message, finish_reason: null }] });
            send({ choices: [{ index: 0, delta: {}, finish_reason: finish }] });
            send({ choices: [], usage: USAGE });
            res.end('data: [DONE]\n\n');
        });
        const server = await new Promise<Server>((resolve) => { const s = createServer(app).listen(0, '127.0.0.1', () => resolve(s)); });
        this.server = server;
        return `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`;
    }

    async stop(): Promise<void> {
        this.server?.closeAllConnections();
        await new Promise<void>((resolve) => { if (this.server) this.server.close(() => resolve()); else resolve(); });
    }
}

export interface ApiReply { status: number; data: any; error?: { message?: string; code?: string }; etag: string | null }
export interface ChatEnd { messageId?: string; error?: string }

/** 바깥에서 서버를 모는 길 — HTTP 와 WebSocket 뿐이라 서버가 어느 프로세스에 있든 같다 */
export interface E2eClient {
    /** token 은 로그인 토큰이나 API 키 */
    api(method: 'GET' | 'POST' | 'PUT' | 'DELETE', path: string, token: string, body?: object, headers?: Record<string, string>): Promise<ApiReply>;
    /** 화면이 쓰는 WebSocket 으로 채팅 한 턴 — 끝나거나 실패할 때까지 */
    chat(token: string, message: string, more?: Record<string, unknown>): Promise<ChatEnd>;
    /** 에이전트 작업 하나를 만들어 끝날 때까지 돌린다 */
    runTask(token: string, goal: string): Promise<{ id: string; status: string }>;
}

export interface E2eServer extends E2eClient {
    /** 서버가 쓰는 풀 — 시험은 결과를 읽는 데만 쓴다 */
    pool: Pool;
    /** 그 계정의 Bearer 토큰. 계정은 서버의 계정 관리로 만든다 */
    /** 화면에서 고지를 확인한 사용자로 만든다. sawNotice 가 false 면 확인하지 않은 채로 둔다 */
    createUser(name: string, role: 'admin' | 'user', sawNotice?: boolean): Promise<{ id: string; token: string }>;
    /** DB 의 시계(NOW 와 DEFAULT NOW())를 처음보다 이만큼 앞으로 맞춘다 — 행은 고치지 않는다 */
    setClock(hoursAhead: number): Promise<void>;
    /** 앞서 부른 뒤로 rsi_* 표에 쓴 것 — `표 동작` 의 목록(행마다 하나) */
    takeRsiWrites(): Promise<string[]>;
    stop(): Promise<void>;
}

/** 시험용 시계와 쓰기 기록을 두는 스키마 */
const LAB = 'e2e_lab';
const TASK_ENDED: readonly string[] = ['completed', 'failed', 'cancelled'];
const TURN_TIMEOUT_MS = 15_000;
/** 화면의 주소 — WebSocket 은 허용한 Origin 만 받는다 */
const ORIGIN = 'http://localhost:3000';

/** 주기 작업의 한 회차 — schedulers/index 와 같은 순서. 새로 만들어 부르므로 한 시간·5분에 한 번 도는 것도 함께 돈다 */
async function schedulerRound(): Promise<void> {
    const { getPool } = await import('../../../data/models/unified-database');
    const { createEvidenceTick } = await import('../../evidence-scheduler');
    const { createCycleTimer } = await import('../../cycle');
    const { createCanaryTick } = await import('../../canary-watch');
    const stop = new AbortController();
    const cycle = createCycleTimer(getPool, stop.signal);
    cycle.sync();
    await createEvidenceTick(getPool)();
    await createCanaryTick(getPool)();
    stop.abort();
    cycle.sync();
}

/** 자동 사이클의 타이머가 한 번 울렸을 때 — 시작했으면 끝날 때까지 기다리고 true */
async function scheduledCycle(): Promise<boolean> {
    const { getPool } = await import('../../../data/models/unified-database');
    const { startRsiCycle } = await import('../../cycle');
    const started = await startRsiCycle(getPool(), { trigger: 'schedule' });
    await started?.done;
    return started !== null;
}

/** 다른 프로세스가 바꾼 관리자 설정을 한 번 확인한다. 따라갔으면 true */
async function followSettings(): Promise<boolean> {
    const { getSystemSettingsService } = await import('../../../services/system-settings-service');
    return getSystemSettingsService().followOthers();
}

/** 진입점이 없는 주기 작업 — 이 프로세스에서 부른다 */
export const JOBS = { round: schedulerRound, cycle: scheduledCycle, settings: followSettings };

/** env 가 가리키는 DB 에 붙어 서버를 띄운다 — server.ts 가 부팅할 때와 같은 순서 */
export async function bootServer(): Promise<{ host: string; stop: () => Promise<void> }> {
    bootStage('모듈 읽기');
    const { getUnifiedDatabase, getPool, closeDatabase } = await import('../../../data/models/unified-database');
    const { getConversationDB } = await import('../../../data/conversation-db');
    const { applyPendingWithLock } = await import('../../../data/migrations/runner');
    const { getUserManager } = await import('../../../data/user-manager');
    const { getSystemSettingsService } = await import('../../../services/system-settings-service');
    const { startAddonHost } = await import('../../../addon-host');
    const { getClusterManager } = await import('../../../cluster/manager');
    const { setupErrorHandling, setupParsersAndLimiting } = await import('../../../middlewares/setup');
    const { setupApiRoutes } = await import('../../../routes/setup');
    const { WebSocketHandler } = await import('../../../sockets/handler');

    const cluster = getClusterManager();
    bootStage('클러스터');
    await cluster.start();
    bootStage('기본 스키마');
    await getUnifiedDatabase().ensureReady();
    await getConversationDB().ensureReady();
    bootStage('마이그레이션');
    await applyPendingWithLock(getPool());
    bootStage('계정 관리');
    await getUserManager().ensureReady();
    bootStage('관리자 설정');
    await getSystemSettingsService().loadAndApply();
    bootStage('add-on');
    await startAddonHost();
    bootStage('HTTP·WebSocket');
    const app = express();
    setupParsersAndLimiting(app);
    setupApiRoutes(app, cluster, () => undefined);
    setupErrorHandling(app);
    const http = createServer(app);
    const wss = new WebSocketServer({ server: http });
    const sockets = new WebSocketHandler(wss, cluster);
    await new Promise<void>((resolve) => { http.listen(0, '127.0.0.1', resolve); });
    return {
        host: `127.0.0.1:${(http.address() as AddressInfo).port}`,
        async stop() {
            sockets.stopHeartbeat();
            wss.clients.forEach((c) => c.terminate());
            wss.close();
            http.closeAllConnections();
            await new Promise<void>((resolve) => { http.close(() => resolve()); });
            cluster.stop();
            await closeDatabase();
        },
    };
}

export function clientOf(host: string): E2eClient {
    const api: E2eClient['api'] = async (method, path, token, body, headers = {}) => {
        // fetch 는 If-None-Match 를 직접 주면 no-store 로 바꿔 서버가 304 로 답하지 않게 한다 — 되묻는 방식을 정해 둔다
        const res = await fetch(`http://${host}${path}`, { method, cache: 'no-cache', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', ...headers }, ...(body ? { body: JSON.stringify(body) } : {}) });
        const json = await res.json().catch(() => ({})) as { data?: unknown; error?: { message?: string; code?: string } };
        return { status: res.status, data: json.data, error: json.error, etag: res.headers.get('etag') };
    };
    return {
        api,
        async chat(token, message, more = {}) {
            const ws = new WebSocket(`ws://${host}`, { origin: ORIGIN, headers: { Authorization: `Bearer ${token}` } });
            const seen: string[] = [];
            let timer: NodeJS.Timeout | undefined;
            try {
                return await new Promise<ChatEnd>((resolve, reject) => {
                    timer = setTimeout(() => reject(new Error(`채팅이 끝나지 않았다: ${message} — 받은 것 ${seen.join(',')}`)), TURN_TIMEOUT_MS);
                    ws.on('error', reject);
                    ws.on('close', () => reject(new Error('답이 끝나기 전에 연결이 닫혔다')));
                    ws.on('open', () => ws.send(JSON.stringify({ type: 'chat', message, ...more })));
                    ws.on('message', (raw) => {
                        const m = JSON.parse(String(raw)) as { type: string; messageId?: string; message?: string };
                        seen.push(m.type);
                        if (m.type === 'done') resolve({ messageId: m.messageId });
                        if (m.type === 'error' || m.type === 'aborted') resolve({ error: m.message ?? m.type });
                    });
                });
            } finally {
                clearTimeout(timer);
                ws.removeAllListeners('close');
                ws.close();
            }
        },
        async runTask(token, goal) {
            const created = await api('POST', '/api/agent-tasks', token, { goal, maxTurns: 6 });
            const id = String(created.data?.task?.id);
            const started = await api('POST', `/api/agent-tasks/${id}/execute`, token, { approvalPolicy: 'none' });
            if (started.status >= 300) throw new Error(`작업을 시작하지 못했다(${started.status}): ${started.error?.message}`);
            for (const until = Date.now() + TURN_TIMEOUT_MS; Date.now() < until; await new Promise((r) => { setTimeout(r, 25); })) {
                const { status } = (await api('GET', `/api/agent-tasks/${id}`, token)).data.task as { status: string };
                if (TASK_ENDED.includes(status)) return { id, status };
            }
            throw new Error(`작업이 끝나지 않았다: ${goal}`);
        },
    };
}

export async function startE2eServer(p: { testDatabaseUrl: string; database: string; env: Record<string, string> }): Promise<E2eServer> {
    bootStage('시험 DB 만들기');
    const admin = new Client({ connectionString: p.testDatabaseUrl });
    await admin.connect();
    await admin.query(`CREATE DATABASE ${p.database}`);
    const url = new URL(p.testDatabaseUrl);
    url.pathname = `/${p.database}`;
    const lab = new Client({ connectionString: url.toString() });
    await lab.connect();
    const setClock = async (hoursAhead: number): Promise<void> => {
        await lab.query(`CREATE OR REPLACE FUNCTION ${LAB}.now() RETURNS timestamptz LANGUAGE sql STABLE AS 'SELECT pg_catalog.now() + interval ''${Number(hoursAhead)} hours'''`);
    };
    // 표를 만들기 전에 둔다 — 열의 기본값(DEFAULT NOW())도 이 시계를 쓴다. pg_catalog 를 뒤에 적으면 LAB 의 now() 가 먼저 잡힌다
    await lab.query(`CREATE SCHEMA ${LAB}`);
    await setClock(0);
    url.searchParams.set('options', `-c search_path=public,${LAB},pg_catalog`);
    Object.assign(process.env, { DATABASE_URL: url.toString(), CORS_ORIGINS: ORIGIN, ...p.env });

    const { getPool } = await import('../../../data/models/unified-database');
    const { getUserManager } = await import('../../../data/user-manager');
    const { generateToken } = await import('../../../auth');
    const { host, stop } = await bootServer();
    bootStage('쓰기 기록 트리거');
    await lab.query(`CREATE TABLE ${LAB}.writes (id bigserial, what text);
        CREATE FUNCTION ${LAB}.note() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN INSERT INTO ${LAB}.writes (what) VALUES (TG_TABLE_NAME || ' ' || TG_OP); RETURN NULL; END $$;
        DO $$ DECLARE t text; BEGIN FOR t IN SELECT tablename FROM pg_tables WHERE schemaname = 'public' AND tablename LIKE 'rsi\\_%' LOOP
            EXECUTE format('CREATE TRIGGER e2e_note AFTER INSERT OR UPDATE OR DELETE ON public.%I FOR EACH ROW EXECUTE FUNCTION ${LAB}.note()', t); END LOOP; END $$;`);

    return {
        ...clientOf(host),
        pool: getPool(),
        async createUser(name, role, sawNotice = true) {
            bootStage('계정 만들기');
            const user = await getUserManager().createUser({ username: name, email: `${name}@example.com`, password: `Pw-${name}-0000!`, role });
            if (!user) throw new Error(`계정을 만들지 못했다: ${name}`);
            const token = generateToken(user);
            if (sawNotice) {
                const seen = await clientOf(host).api('POST', '/api/rsi/collection/notice-seen', token, { version: RSI_NOTICE_VERSION });
                if (seen.status !== 200) throw new Error(`고지를 확인하지 못했다: ${name} ${seen.status}`);
                await lab.query(`DELETE FROM ${LAB}.writes WHERE what = 'rsi_collection_prefs INSERT'`);
            }
            return { id: String(user.id), token };
        },
        setClock,
        async takeRsiWrites() {
            return (await lab.query<{ what: string }>(`WITH gone AS (DELETE FROM ${LAB}.writes RETURNING id, what) SELECT what FROM gone ORDER BY id`)).rows.map((r) => r.what);
        },
        async stop() {
            await stop();
            await lab.end();
            await admin.query(`DROP DATABASE IF EXISTS ${p.database} WITH (FORCE)`);
            await admin.end();
        },
    };
}
