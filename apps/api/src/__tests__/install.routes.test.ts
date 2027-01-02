/**
 * 설치 API — 입력 검사·응답 모양·거절 형식(무DB).
 */
import express, { type Request, type Response, type NextFunction } from 'express';
import request from 'supertest';

let mockUser: { id: string; userId: string; role: 'user' } | null = { id: 'u-1', userId: 'u-1', role: 'user' };
jest.mock('../auth/middleware', () => ({
    requireAuth: (req: Request & { user?: object }, res: Response, next: NextFunction) => {
        if (!mockUser) { res.status(401).json({}); return; }
        req.user = mockUser;
        next();
    },
}));
const mockService = {
    createPlan: jest.fn(), getPlan: jest.fn(), getComponent: jest.fn(), applyPlan: jest.fn(), connections: jest.fn(), reconnect: jest.fn(), discardPlan: jest.fn(),
};
jest.mock('../install/service', () => ({ InstallService: jest.fn().mockImplementation(() => mockService) }));

import { InstallError, InstallInputMissingError } from '../errors/install.error';
import { installRouter } from '../routes/install.routes';
import { getToolRuntime, registerToolRuntime, resetToolRuntime } from '../runtime-ports/tool-runtime';
import { errorHandler } from '../utils/error-handler';

function app(): express.Express {
    const a = express();
    a.use(express.json());
    a.use('/api/install', installRouter);
    a.use(errorHandler);
    return a;
}

const PLAN = {
    version: 1,
    source: { kind: 'git', address: 'acme/pack', url: 'https://github.com/acme/pack', commit: 'c1', path: 'plugin.json', trackingRef: null, request: { url: 'x' } },
    extension: { name: 'pack', declaredName: 'pack', version: '1.0.0', description: '' },
    components: [], permissions: { requested: null, granted: null, blocked: [], state: 'legacy_unreviewed', reviewedNow: false },
    existing: null, mode: 'install', publishOrgId: null, manifest: {}, notices: [],
};
const READY = { id: 'p1', userId: 'u-1', status: 'ready', plan: PLAN, result: null, expiresAt: new Date('2026-12-01T00:00:00Z') };
const APPLIED = {
    id: 'p1', userId: 'u-1', address: 'acme/pack', status: 'applied', plan: null, appliedAt: new Date('2026-11-30T00:00:00Z'), expiresAt: new Date('2026-12-07T00:00:00Z'),
    result: { extensionId: 'e1', name: 'pack', version: '1.0.0', mode: 'install', skills: [], agents: [], mcpServers: [], removed: [], notices: [] },
};

beforeEach(() => {
    jest.clearAllMocks();
    mockUser = { id: 'u-1', userId: 'u-1', role: 'user' };
    mockService.createPlan.mockResolvedValue({ kind: 'plan', stored: READY });
    mockService.getPlan.mockResolvedValue(APPLIED);
    mockService.connections.mockResolvedValue([]);
});

describe('설치 API', () => {
    it('로그인하지 않으면 401', async () => {
        mockUser = null;
        expect((await request(app()).post('/api/install/plans').send({ address: 'acme/pack' })).status).toBe(401);
    });

    it('계획 만들기 — 주소·카탈로그 원본·설치된 확장 중 정확히 하나', async () => {
        const ok = await request(app()).post('/api/install/plans').send({ address: 'acme/pack' });
        expect(ok.status).toBe(200);
        expect(ok.body.data.plan).toMatchObject({ id: 'p1', status: 'ready', extension: { name: 'pack' }, source: { address: 'acme/pack' } });
        // 되찾기 정보와 저장용 필드는 싣지 않는다
        expect(ok.body.data.plan.source.request).toBeUndefined();
        expect(ok.body.data.plan.manifest).toBeUndefined();
        for (const body of [{}, { address: 'a/b', catalogId: 'c' }, { address: '' }, { address: 'a/b', unknown: 1 }]) {
            expect((await request(app()).post('/api/install/plans').send(body)).status).toBe(400);
        }
        await request(app()).post('/api/install/plans').send({ catalogId: 'c1', plugin: 'one' });
        expect(mockService.createPlan).toHaveBeenLastCalledWith({ catalogId: 'c1', choice: 'one' }, { userId: 'u-1', isAdmin: false });
    });

    it('붙여 넣은 설정은 글자 그대로 전달한다', async () => {
        const address = '{ "mcpServers": {\n  "a": { "command": "npx",   "args": ["-y", "a-mcp"] }\n} }';
        await request(app()).post('/api/install/plans').send({ address });
        expect(mockService.createPlan.mock.calls[0][0].address).toBe(address);
    });

    it('카탈로그 항목과 올린 파일 — 파일 내용은 글자 그대로', async () => {
        const template = { id: 'mcp-docs', name: 'Team_Docs', args: { region: 'kr', port: 80, on: true } };
        await request(app()).post('/api/install/plans').send({ template });
        expect(mockService.createPlan).toHaveBeenLastCalledWith({ template }, { userId: 'u-1', isAdmin: false });
        const file = { name: 'a.SKILL', content: '---\nname: a\ntool_bindings:\n  - tool_name: x\n    mode: denied\n---\n\n    code  <script>\n' };
        await request(app()).post('/api/install/plans').send({ file });
        expect(mockService.createPlan).toHaveBeenLastCalledWith({ file }, { userId: 'u-1', isAdmin: false });
        for (const body of [{ template: { ...template, name: 'a b' } }, { template: { id: 'x' } }, { template, file }, { template: { ...template, args: { a: { b: 1 } } } }, { file: { ...file, content: '' } }]) {
            expect((await request(app()).post('/api/install/plans').send(body)).status).toBe(400);
        }
    });

    it('후보가 여럿이면 고를 목록', async () => {
        mockService.createPlan.mockResolvedValueOnce({ kind: 'choices', choices: { name: 'm', choices: [{ name: 'one' }] } });
        expect((await request(app()).post('/api/install/plans').send({ address: 'a/b' })).body.data).toEqual({ choices: { name: 'm', choices: [{ name: 'one' }] } });
    });

    it('적용 — 결과와 연결 상태, 필수 입력 누락은 422 와 빈 칸 목록', async () => {
        mockService.connections.mockResolvedValueOnce([{ id: 's1', name: 'docs', state: 'connected', toolCount: 3 }]);
        const ok = await request(app()).post('/api/install/plans/p1/apply').send({ select: ['mcp:docs'], env: { 'mcp:docs': { KEY: ' v  v ' } } });
        expect(mockService.applyPlan).toHaveBeenCalledWith({ userId: 'u-1', planId: 'p1', select: ['mcp:docs'], env: { 'mcp:docs': { KEY: ' v  v ' } } });
        expect(ok.body.data.plan).toMatchObject({ id: 'p1', status: 'applied', connections: [{ id: 's1', state: 'connected', toolCount: 3 }] });
        expect(mockService.connections).toHaveBeenLastCalledWith(expect.anything(), 'user'); // 실패 원문을 볼 수 있는지는 역할로 정한다

        mockService.applyPlan.mockRejectedValueOnce(new InstallInputMissingError([{ componentId: 'mcp:docs', key: 'KEY' }]));
        const missing = await request(app()).post('/api/install/plans/p1/apply').send({});
        expect(missing.status).toBe(422);
        expect(missing.body.error).toMatchObject({ code: 'REQUIRED_INPUT_MISSING', details: { missing: [{ componentId: 'mcp:docs', key: 'KEY' }] } });
    });

    it.each([
        ['INSTALL_PLAN_NOT_FOUND', 404], ['INSTALL_PLAN_EXPIRED', 410], ['INSTALL_PLAN_STALE', 409], ['GITHUB_RATE_LIMITED', 429], ['NO_COMPONENTS', 400],
    ])('%s 은(는) %i', async (code, status) => {
        mockService.getPlan.mockRejectedValueOnce(new InstallError(code, '거절'));
        const res = await request(app()).get('/api/install/plans/p1');
        expect(res.status).toBe(status);
        expect(res.body.error).toMatchObject({ code, message: '거절' });
    });

    it('구성요소 내용·다시 연결·버리기', async () => {
        mockService.getComponent.mockResolvedValueOnce({ id: 'skill:a', kind: 'skill', name: 'a', content: '본문', assets: [{ relPath: 'r.md', content: 'x', contentType: 'text/markdown' }] });
        const c = await request(app()).get('/api/install/plans/p1/component').query({ componentId: 'skill:a' });
        expect(mockService.getComponent).toHaveBeenCalledWith('p1', 'u-1', 'skill:a');
        expect(c.body.data.component).toEqual({ id: 'skill:a', kind: 'skill', name: 'a', content: '본문', assets: [{ relPath: 'r.md', content: 'x' }] });

        mockService.reconnect.mockResolvedValueOnce([{ id: 's1', name: 'docs', state: 'connecting' }]);
        const stored = await mockService.getPlan();
        let mark = 7;
        mockService.getPlan.mockImplementationOnce(async () => { mark++; return stored; });
        registerToolRuntime({ ...getToolRuntime(), releaseMark: () => mark });
        expect((await request(app()).post('/api/install/plans/p1/reconnect').send({})).body.data.plan.connections).toEqual([{ id: 's1', name: 'docs', state: 'connecting' }]);
        expect(mockService.reconnect).toHaveBeenLastCalledWith(expect.anything(), 7, 'user'); // 계획을 읽기 전의 번호
        resetToolRuntime();

        mockService.discardPlan.mockResolvedValueOnce(true);
        expect((await request(app()).delete('/api/install/plans/p1')).body.data).toEqual({ discarded: true });
    });
});
