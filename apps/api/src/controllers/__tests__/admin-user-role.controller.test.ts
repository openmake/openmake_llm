/**
 * 관리자 사용자 관리 — 마지막 활성 관리자 보호(2026-11-07 점검)의 AppError 는 500 이 아니라 그 상태·메시지로 응답한다.
 * 사용자 목록(GET /users)은 page·limit·role·search 를 검사해 넘긴다(관리자 사용자 목록 화면, 2026-12-16).
 * 사용자 추가(POST /users)는 이름을 `username` 으로 받아 넘기고, 이미 있는 이름은 409 와 맞는 문구로 답한다(2026-12-16).
 */
import express from 'express';
import request from 'supertest';

jest.mock('../../auth', () => ({
    requireAuth: (req: express.Request, _res: express.Response, next: express.NextFunction) => {
        (req as unknown as { user: unknown }).user = { userId: 'admin-1', email: 'admin@example.com', role: 'admin' };
        next();
    },
    requireAdmin: (_req: express.Request, _res: express.Response, next: express.NextFunction) => next(),
    clearSessionsForUser: jest.fn(),
}));
const mockManager = { changeRole: jest.fn(), updateUser: jest.fn(), getUserById: jest.fn(), deleteUser: jest.fn(), getAllUsers: jest.fn(), createUser: jest.fn() };
jest.mock('../../data/user-manager', () => ({
    ...jest.requireActual('../../data/user-manager'),
    getUserManager: () => mockManager,
}));
jest.mock('../../data/models/unified-database', () => ({ getPool: jest.fn() }));
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit: jest.fn().mockResolvedValue(undefined) }) }));
jest.mock('../../services/AuthService', () => ({ validatePasswordComplexity: () => ({ valid: true, errors: [] }) }));
jest.mock('../admin-alerts.controller', () => ({
    listAlertHistory: jest.fn(), exportAlertHistoryCsv: jest.fn(), getAlertStats: jest.fn(), getLlmPoolStats: jest.fn(), acknowledgeAlert: jest.fn(),
}));
jest.mock('../admin-conversations.controller', () => ({ getConversations: jest.fn(), getStats: jest.fn(), exportConversations: jest.fn() }));

import { createAdminController } from '../admin.controller';
import { AppError } from '../../utils/error-handler';
import { LAST_ADMIN_ERROR_CODE, LAST_ADMIN_ERROR_MESSAGE } from '../../data/last-admin-guard';
import { USERNAME_TAKEN_ERROR_CODE, USERNAME_TAKEN_ERROR_MESSAGE } from '../../data/user-manager-username-conflict';
import { PAGINATION } from '../../config/http-data-limits';

const app = express();
app.use(express.json());
app.use('/api/admin', createAdminController());

const lastAdminError = () => new AppError(LAST_ADMIN_ERROR_MESSAGE, 409, true, LAST_ADMIN_ERROR_CODE);

beforeEach(() => { Object.values(mockManager).forEach((m) => m.mockReset()); });

describe('admin 사용자 역할·상태 변경 — 마지막 관리자 보호', () => {
    test('PUT /users/:id/role — changeRole 이 AppError(409) 를 던지면 409 와 그 메시지', async () => {
        mockManager.changeRole.mockRejectedValue(lastAdminError());
        const res = await request(app).put('/api/admin/users/admin-1/role').send({ role: 'user' });
        expect(res.status).toBe(409);
        expect(res.body.success).toBe(false);
        expect(res.body.error).toMatchObject({ code: LAST_ADMIN_ERROR_CODE, message: LAST_ADMIN_ERROR_MESSAGE });
    });

    test('PUT /users/:id — updateUser 가 AppError(409) 를 던지면 409 와 그 메시지', async () => {
        mockManager.getUserById.mockResolvedValue({ id: 'admin-1', email: 'admin@example.com', role: 'admin', is_active: true });
        mockManager.updateUser.mockRejectedValue(lastAdminError());
        const res = await request(app).put('/api/admin/users/admin-1').send({ is_active: false });
        expect(res.status).toBe(409);
        expect(res.body.error).toMatchObject({ code: LAST_ADMIN_ERROR_CODE, message: LAST_ADMIN_ERROR_MESSAGE });
    });

    test('DELETE /users/:id — deleteUser 가 AppError(409) 를 던지면 409 와 그 메시지', async () => {
        mockManager.deleteUser.mockRejectedValue(lastAdminError());
        const res = await request(app).delete('/api/admin/users/admin-2');
        expect(res.status).toBe(409);
        expect(res.body.error).toMatchObject({ code: LAST_ADMIN_ERROR_CODE, message: LAST_ADMIN_ERROR_MESSAGE });
    });

    test('DELETE /users/:id — 존재하지 않는 사용자는 400 과 사실대로의 문구', async () => {
        mockManager.deleteUser.mockResolvedValue(false);
        const res = await request(app).delete('/api/admin/users/nope');
        expect(res.status).toBe(400);
        expect(res.body.error.message).toBe('삭제할 수 없습니다 (존재하지 않는 사용자)');
    });

    test('DELETE /users/:id — AppError 가 아닌 오류는 종전대로 500', async () => {
        mockManager.deleteUser.mockRejectedValue(new Error('db down'));
        const res = await request(app).delete('/api/admin/users/admin-2');
        expect(res.status).toBe(500);
    });

    test('AppError 가 아닌 오류는 종전대로 500', async () => {
        mockManager.changeRole.mockRejectedValue(new Error('db down'));
        const res = await request(app).put('/api/admin/users/admin-1/role').send({ role: 'user' });
        expect(res.status).toBe(500);
    });
});

describe('GET /users — 목록 쿼리 값 검사', () => {
    const listed = () => mockManager.getAllUsers.mock.calls[0][0];
    beforeEach(() => { mockManager.getAllUsers.mockResolvedValue({ users: [], total: 0, page: 1, limit: 20 }); });

    test('주어진 page·limit·role·search 를 그대로 넘긴다', async () => {
        const res = await request(app).get('/api/admin/users?page=3&limit=50&role=guest&search=kim');
        expect(res.status).toBe(200);
        expect(listed()).toEqual({ page: 3, limit: 50, role: 'guest', search: 'kim' });
    });

    test('limit 은 상한까지만 — 한 번에 전체를 읽지 않는다', async () => {
        await request(app).get(`/api/admin/users?limit=${PAGINATION.USERS_MAX_LIMIT * 1000}`);
        expect(listed()).toMatchObject({ page: 1, limit: PAGINATION.USERS_MAX_LIMIT });
    });

    test.each(['0', '-1', '1.5', 'abc', '', '99999999999999999999'])('page·limit=%p 는 기본값(음수 OFFSET·LIMIT 로 500 이 나지 않게)', async (v) => {
        const res = await request(app).get(`/api/admin/users?page=${v}&limit=${v}`);
        expect(res.status).toBe(200);
        expect(listed()).toMatchObject({ page: 1, limit: PAGINATION.USERS_DEFAULT_LIMIT });
    });

    test('모르는 역할·배열 역할은 400, 배열 검색어는 버린다', async () => {
        expect((await request(app).get('/api/admin/users?role=owner')).status).toBe(400);
        expect((await request(app).get('/api/admin/users?role=user&role=admin')).status).toBe(400);
        expect(mockManager.getAllUsers).not.toHaveBeenCalled();
        await request(app).get('/api/admin/users?search=a&search=b');
        expect(listed()).toMatchObject({ search: undefined });
    });
});

describe('POST /users — 사용자 추가의 이름(username)', () => {
    const body = { email: 'name@example.com', password: 'placeholder-pass', role: 'user' };
    const created = () => mockManager.createUser.mock.calls[0][0];
    beforeEach(() => {
        mockManager.createUser.mockResolvedValue({ id: '7', username: '홍길동', email: body.email, role: 'user', is_active: true, created_at: '2026-12-16T00:00:00Z' });
    });

    test('이름은 username 으로 받아 앞뒤 공백을 떼고 넘긴다', async () => {
        const res = await request(app).post('/api/admin/users').send({ ...body, username: '  홍길동 ' });
        expect(res.status).toBe(201);
        expect(created()).toMatchObject({ username: '홍길동', email: body.email, role: 'user' });
    });

    test('비거나 공백뿐인 이름은 넘기지 않는다(서버가 이메일을 이름으로 쓴다)', async () => {
        await request(app).post('/api/admin/users').send({ ...body, username: '   ' });
        expect(created().username).toBeUndefined();
        mockManager.createUser.mockClear();
        await request(app).post('/api/admin/users').send(body);
        expect(created().username).toBeUndefined();
    });

    test('글자가 아닌 이름은 400 — 만들지 않는다', async () => {
        const res = await request(app).post('/api/admin/users').send({ ...body, username: { first: 'x' } });
        expect(res.status).toBe(400);
        expect(mockManager.createUser).not.toHaveBeenCalled();
    });

    test('이미 있는 이름(createUser 의 409 AppError)은 500 이 아니라 409 와 이름 문구', async () => {
        mockManager.createUser.mockRejectedValue(new AppError(USERNAME_TAKEN_ERROR_MESSAGE, 409, true, USERNAME_TAKEN_ERROR_CODE));
        const res = await request(app).post('/api/admin/users').send({ ...body, username: '홍길동' });
        expect(res.status).toBe(409);
        expect(res.body.error).toMatchObject({ code: USERNAME_TAKEN_ERROR_CODE, message: USERNAME_TAKEN_ERROR_MESSAGE });
    });

    test('이미 있는 이메일(createUser 가 null)은 종전대로 409 와 이메일 문구', async () => {
        mockManager.createUser.mockResolvedValue(null);
        const res = await request(app).post('/api/admin/users').send(body);
        expect(res.status).toBe(409);
        expect(res.body.error.message).toBe('이미 사용 중인 이메일입니다');
    });
});
