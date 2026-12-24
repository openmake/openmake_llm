/**
 * 좁힌 API 키(bridge·chat)로 열리는 경로를 못박는다(보안 점검 후속) — 실제 라우터와 키 인증 미들웨어를 쓰고 DB 경계만 막는다.
 *
 * /api/agent-tasks 는 라우터 전체를 bridge 스코프로 연다. 그래서 새 경로를 더하면 아무도 정하지 않아도 bridge 키에 열린다(작업
 * 화면 보기가 그렇게 열려 있었다). 이 시험은 라우터에 등록된 경로를 모두 세어, 목록에 없는 경로가 열리면 실패한다.
 *
 * 새 경로 때문에 실패했으면: CLI·데스크톱 앱이 부르지 않는 경로는 `requireScope(API_KEY_ACCESS.browserSession)` 처럼 전체 권한
 * 키에만 열고, 부르는 경로만 아래 목록에 더한다.
 */
import express from 'express';
import request from 'supertest';

const mockKeys: Record<string, string[]> = { bridge: ['bridge'], chat: ['chat'] };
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
/** 앱은 부르지 않지만 열려 있는 경로 — 좁힐 후보다. 이 목록은 줄이기만 한다 */
const OPEN_BUT_UNUSED = [
    'DELETE /:taskId', 'GET /:taskId/audit', 'GET /:taskId/checkpoints', 'GET /:taskId/files', 'GET /:taskId/files/download',
    'GET /approvals/recent', 'GET /long-running/options', 'POST /:taskId/cancel', 'POST /:taskId/fork', 'POST /:taskId/steer',
    'POST /approvals/:approvalId/escalate', 'POST /approvals/:approvalId/reassign', 'POST /approvals/:approvalId/revoke', 'PUT /:taskId/plan',
];

describe('bridge 키로 열리는 작업 경로', () => {
    const app = express();
    beforeAll(() => {
        TASK_ROUTERS.forEach(stopBeforeHandlers);
        app.use(express.json());
        for (const router of TASK_ROUTERS) app.use('/api/agent-tasks', router);
    });

    it('목록에 적은 경로뿐이다', async () => {
        const open: string[] = [];
        for (const route of new Set(TASK_ROUTERS.flatMap(routesOf))) {
            const [method, path] = route.split(' ');
            const r = await request(app)[method.toLowerCase() as 'get'](`/api/agent-tasks${path.replace(/:\w+/g, 'x1')}`).set('X-API-Key', 'omk_live_bridge');
            if (r.status !== 401 && r.status !== 403) open.push(route);
        }
        expect(open.sort()).toEqual([...USED_BY_APPS, ...OPEN_BUT_UNUSED].sort());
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
