/**
 * workspace 파일 다운로드 — 설치본은 workspace 를 점 폴더(`~/.openmake/<환경>/task-workspaces`) 아래에 둔다.
 * send 는 root 없이 받은 절대경로의 모든 조각에서 점 파일을 찾아 404 로 답하므로, 조상 폴더 이름 때문에
 * 멀쩡한 파일이 내려가지 않았다. 실제 응답 스트림을 타야 재현되므로 supertest 로 라우터를 통째로 태운다.
 */
import express from 'express';
import request from 'supertest';
import { mkdtempSync, mkdirSync, symlinkSync, writeFileSync, rmSync } from 'fs';
import http from 'http';
import type { AddressInfo } from 'net';
import { tmpdir } from 'os';
import { join } from 'path';

const getAgentTask = jest.fn();
jest.mock('../../data/models/unified-database', () => ({
    getUnifiedDatabase: () => ({ getAgentTask }),
    getPool: () => ({}),
}));
jest.mock('../../auth/ownership', () => ({ assertResourceOwnerOrAdmin: jest.fn() }));
jest.mock('../../middlewares/api-key-auth', () => ({
    requireAuthOrApiKeyScope: () => (req: any, _res: any, next: any) => { req.user = { id: 'u1', role: 'user' }; next(); },
    requireScope: () => (_req: any, _res: any, next: any) => next(),
}));

import router from '../agent-task.routes';
import { sendWorkspaceFile } from '../agent-task.helpers';
import { race, startSwapping, stopSwapping } from '../../services/task-sandbox/__tests__/swap-support';

const app = express().use('/api/agent-tasks', router);
let base: string;

beforeAll(() => { base = mkdtempSync(join(tmpdir(), 'omk-dl-')); });
afterAll(() => { rmSync(base, { recursive: true, force: true }); });

function workspaceUnder(...parents: string[]): string {
    const wp = join(base, ...parents, 'task-1');
    mkdirSync(join(wp, 'out'), { recursive: true });
    writeFileSync(join(wp, 'out', 'result.txt'), 'hello');
    writeFileSync(join(wp, '.env'), 'SECRET=1');
    getAgentTask.mockResolvedValue({ id: 'task-1', user_id: 'u1', workspace_path: wp });
    return wp;
}
const download = (path: string) => request(app).get('/api/agent-tasks/task-1/files/download').query({ path });

describe('GET /:taskId/files/download', () => {
    it('workspace 가 점 폴더 아래에 있어도 파일을 내려준다', async () => {
        workspaceUnder('.openmake', 'staging', 'task-workspaces');
        const res = await download('out/result.txt');
        expect(res.status).toBe(200);
        expect(res.text).toBe('hello');
        expect(res.headers['content-disposition']).toContain('result.txt');
    });
    it('점 폴더가 없는 workspace 도 그대로 내려준다', async () => {
        workspaceUnder('plain');
        const res = await download('out/result.txt');
        expect(res.status).toBe(200);
        expect(res.text).toBe('hello');
    });
    it('workspace 안의 점 파일은 내려주지 않는다', async () => {
        workspaceUnder('.openmake', 'staging', 'task-workspaces');
        expect((await download('.env')).status).toBe(404);
    });
    it('send 오류는 상태 코드를 유지하고 파일용 헤더를 남기지 않는다 — 범위 밖 Range 는 416 JSON', async () => {
        workspaceUnder('plain');
        const res = await download('out/result.txt').set('Range', 'bytes=999-');
        expect(res.status).toBe(416);
        expect(res.headers['content-disposition']).toBeUndefined();
        expect(res.headers['content-range']).toBeUndefined();
        expect(res.headers['content-type']).toMatch(/json/);
    });
    it('workspace 밖 경로는 400', async () => {
        workspaceUnder('plain');
        expect((await download('../../etc/passwd')).status).toBe(400);
    });
    it('파일 형식은 이름의 확장자로 정하고, 작업 폴더 안의 심링크는 따라간다', async () => {
        const wp = workspaceUnder('plain');
        writeFileSync(join(wp, 'out', 'sheet.xlsx'), 'x');
        symlinkSync(join('out', 'result.txt'), join(wp, 'latest'));
        expect((await download('out/result.txt')).headers['content-type']).toBe('text/plain; charset=utf-8');
        expect((await download('out/sheet.xlsx')).headers['content-type']).toContain('spreadsheetml');
        const linked = await download('latest');
        expect([linked.status, linked.text]).toEqual([200, 'hello']);
        expect(linked.headers['content-disposition']).toContain('latest');
    });
    it('없는 파일·폴더·밖을 가리키는 심링크는 파일을 주지 않는다', async () => {
        const wp = workspaceUnder('plain');
        symlinkSync('/etc/hosts', join(wp, 'leak'));
        expect((await download('out/none.txt')).status).toBe(404);
        expect((await download('out')).status).toBe(404);
        expect((await download('leak')).status).toBe(400);
    });
    it('받는 쪽이 도중에 끊어도 연 파일을 닫는다', async () => {
        const wp = workspaceUnder('plain');
        writeFileSync(join(wp, 'big.bin'), Buffer.alloc(30_000_000));
        let finished: Promise<void> | undefined;
        const server = express().get('/f', (_req, res) => { finished = sendWorkspaceFile(res, wp, 'big.bin'); }).listen(0, '127.0.0.1');
        await new Promise((resolve) => server.once('listening', resolve));
        const req = http.get({ host: '127.0.0.1', port: (server.address() as AddressInfo).port, path: '/f' }, (res) => { res.once('data', () => req.destroy()); });
        await new Promise((resolve) => req.once('close', resolve));
        await finished; // 끝나지 않으면 파일이 열린 채로 남는다
        await new Promise((resolve) => server.close(resolve));
    });
});

describe('작업 폴더를 바꿔치기하는 동안(보안 점검 H-9)', () => {
    afterEach(stopSwapping);
    it.each([['중간 폴더를', 'out', ''], ['파일 자신을', 'out/secret', 'secret']])('%s 바꿔 놓아도 밖의 내용이 나가지 않는다', async (_name, at, target) => {
        const wp = workspaceUnder('swap', at.replace('/', '-')); // 멈춘 바꿔치기가 남긴 것을 다음 시험이 물려받지 않게
        const outside = mkdtempSync(join(base, 'outside-'));
        writeFileSync(join(outside, 'secret'), 'HOST');
        writeFileSync(join(wp, 'out', 'secret'), '안쪽');
        const server = express().get('/f', (_req, res, next) => { sendWorkspaceFile(res, wp, 'out/secret').catch(next); }).listen(0, '127.0.0.1');
        await new Promise((resolve) => server.once('listening', resolve));
        const url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/f`;
        await startSwapping(join(wp, at), join(wp, '.aside'), join(outside, target));
        let inside = 0;
        const r = await race(async () => {
            const text = await (await fetch(url)).text();
            if (text === '안쪽') inside++;
            return text;
        }, async (text) => text === 'HOST');
        server.closeAllConnections();
        await new Promise((resolve) => server.close(resolve));
        expect(r.escapes).toBe(0);
        expect(inside).toBeGreaterThan(0);
    });
});
