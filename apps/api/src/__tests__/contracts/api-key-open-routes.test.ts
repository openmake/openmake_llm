/**
 * 좁힌 API 키(bridge·chat)로 열리는 경로를 못박는다(보안 점검 후속) — 실제 라우터와 키 인증 미들웨어를 쓰고 DB 경계만 막는다.
 *
 * /api/agent-tasks 는 앱이 부르는 경로만 bridge 키로 열고(config/api-key-scopes 의 BRIDGE_TASK_ROUTES) 나머지는 전체 권한 키를
 * 요구한다. 이 시험은 라우터에 등록된 경로를 모두 세어, 목록과 다르게 열리거나 닫히면 실패한다. 새 경로는 저절로 닫혀 있다 —
 * CLI·데스크톱 앱이 부르게 될 때만 두 목록에 함께 더한다.
 */
import express from 'express';
import request from 'supertest';

const mockKeys: Record<string, string[]> = { bridge: ['bridge'], chat: ['chat'], full: ['*'], empty: [] };
jest.mock('../../data/models/unified-database', () => ({
    ...jest.requireActual('../../data/models/unified-database'),
    getUnifiedDatabase: () => ({
        getApiKeyByHash: async (hash: string) => (mockKeys[hash] ? { id: `key-${hash}`, user_id: 'u1', is_active: true, scopes: mockKeys[hash] } : undefined),
        // 관리자의 키로 본다 — 역할 검사가 아니라 스코프가 막는지 가른다
        getUserById: async () => ({ id: 'u1', username: 'u', email: 'u@example.com', role: 'admin', is_active: true }),
        recordApiKeyUsage: async () => undefined,
    }),
    getPool: () => ({ query: async () => ({ rows: [], rowCount: 0 }), connect: async () => { throw new Error('no db in test'); } }),
}));
jest.mock('../../auth/api-key-utils', () => ({
    ...jest.requireActual('../../auth/api-key-utils'),
    isValidApiKeyFormat: () => true,
    hashApiKey: (k: string) => k.replace('omk_live_', ''),
}));
jest.mock('../../security/security-audit', () => ({ ...jest.requireActual('../../security/security-audit'), auditHttpDenied: jest.fn() }));

import agentTaskRouter from '../../routes/agent-task.routes';
import { agentTaskAuditRouter } from '../../routes/agent-task-audit.routes';
import { agentTaskQueueRouter } from '../../routes/agent-task-queue.routes';
import { agentTaskSubagentRouter } from '../../routes/agent-task-subagent.routes';
import v1Router from '../../routes/v1';

interface Layer { route?: { path: string; methods: Record<string, boolean> }; handle?: { stack?: Layer[] } }

/** 라우터에 등록된 경로 전부 — 안에 끼운 라우터는 모두 '/' 에 붙어 있다 */
function routesOf(router: unknown): string[] {
    return ((router as { stack: Layer[] }).stack ?? []).flatMap((layer) => {
        if (layer.route) return Object.keys(layer.route.methods).map((m) => `${m.toUpperCase()} ${layer.route?.path}`);
        return layer.handle?.stack ? routesOf(layer.handle) : [];
    });
}

/** 인증·스코프를 지나면 처리기 대신 204 로 끝낸다 — 처리기를 실행하지 않고 열려 있는지만 본다 */
function stopBeforeHandlers(router: unknown): void {
    for (const layer of (router as { stack: Layer[] }).stack ?? []) {
        const stack = (layer.route as unknown as { stack?: Array<{ handle: express.RequestHandler }> } | undefined)?.stack;
        if (stack) stack[stack.length - 1].handle = (_req, res) => { res.status(204).end(); };
        else if (layer.handle?.stack) stopBeforeHandlers(layer.handle);
    }
}

const TASK_ROUTERS = [agentTaskQueueRouter, agentTaskSubagentRouter, agentTaskAuditRouter, agentTaskRouter];

/** CLI(apps/cli)와 데스크톱 앱(openmake_code)이 bridge 키로 부르는 경로 */
const USED_BY_APPS = [
    'GET /', 'POST /', 'GET /:taskId', 'GET /:taskId/steps', 'GET /:taskId/subagents', 'POST /:taskId/execute', 'POST /:taskId/resume',
    'POST /:taskId/approvals/auto-approve', 'GET /approvals/pending', 'POST /approvals/:approvalId/:decision', 'POST /approvals/:approvalId/answer',
];
/** 앱이 부르지 않아 닫은 경로(2026-12-24) — 전체 권한 키와 웹 로그인으로는 종전대로 열린다 */
const CLOSED_TO_BRIDGE = [
    'DELETE /:taskId', 'GET /:taskId/audit', 'GET /:taskId/checkpoints', 'GET /:taskId/files', 'GET /:taskId/files/download',
    'GET /approvals/recent', 'GET /long-running/options', 'POST /:taskId/cancel', 'POST /:taskId/fork', 'POST /:taskId/steer',
    'POST /approvals/:approvalId/escalate', 'POST /approvals/:approvalId/reassign', 'POST /approvals/:approvalId/revoke', 'PUT /:taskId/plan',
];

describe('작업 경로는 키의 스코프만큼만 열린다', () => {
    const app = express();
    beforeAll(() => {
        TASK_ROUTERS.forEach(stopBeforeHandlers);
        app.use(express.json());
        for (const router of TASK_ROUTERS) app.use('/api/agent-tasks', router);
    });

    /** 그 키로 열리는 경로 — 결정(:decision)은 앱이 보내는 값으로 부른다 */
    async function openRoutes(key: string): Promise<string[]> {
        const open: string[] = [];
        for (const route of new Set(TASK_ROUTERS.flatMap(routesOf))) {
            const [method, path] = route.split(' ');
            const url = path.replace(':decision', 'approve').replace(/:\w+/g, 'x1');
            const r = await request(app)[method.toLowerCase() as 'get'](`/api/agent-tasks${url}`).set('X-API-Key', `omk_live_${key}`);
            if (r.status !== 401 && r.status !== 403) open.push(route);
        }
        return open.sort();
    }

    it('bridge 키는 앱이 부르는 경로뿐이다', async () => {
        expect(await openRoutes('bridge')).toEqual([...USED_BY_APPS].sort());
    });

    it('전체 권한 키는 닫은 경로도 종전대로 쓴다', async () => {
        expect(await openRoutes('full')).toEqual(expect.arrayContaining([...USED_BY_APPS, ...CLOSED_TO_BRIDGE]));
    });

    it('스코프가 빈 키는 어디에도 닿지 못한다', async () => {
        expect(await openRoutes('empty')).toEqual([]);
    });
});

describe('chat 키는 v1 에서 추론과 자기 사용량까지만 닿는다', () => {
    const app = express();
    app.use(express.json());
    app.use('/api/v1', v1Router);

    it.each([
        ['get', '/audit'], ['get', '/audit/export'], ['post', '/nodes'], ['get', '/metrics'], ['post', '/metrics/cache/clear'],
        ['get', '/monitoring/summary'], ['post', '/agents-monitoring/reset'], ['get', '/external'], ['put', '/external/c1/tokens'],
        ['post', '/push/subscribe'], ['post', '/push/native/subscribe'], ['get', '/agents'], ['get', '/usage/quota'], ['get', '/api-keys'],
    ] as const)('%s /api/v1%s 는 관리자의 chat 키로도 열리지 않는다', async (method, path) => {
        for (const header of [{ 'X-API-Key': 'omk_live_chat' }, { Authorization: 'Bearer omk_live_chat' }]) {
            const r = await request(app)[method](`/api/v1${path}`).set(header);
            expect([401, 403]).toContain(r.status);
        }
    });
});
