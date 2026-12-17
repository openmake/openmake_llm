/**
 * 넘겨받기 요청 제한 — 설계 6절 완료 기준 11: 일반 사용자가 기본 설정으로 5분 내내 조작해도 막히지 않고, 돌려주기는 늘 된다.
 * 실제 라우터 + 실제 제한기(앞단의 에이전트 작업 제한기 포함, 메모리 저장소). 서비스는 대역, 시각은 Date.now 로 당긴다.
 */
import { mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import express from 'express';
import request from 'supertest';

const getAgentTask = jest.fn();
jest.mock('../../data/models/unified-database', () => ({ getUnifiedDatabase: () => ({ getAgentTask }), getPool: () => ({}) }));
jest.mock('../../auth/ownership', () => ({ assertResourceOwnerOrAdmin: jest.fn() }));
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit: jest.fn(async () => undefined) }) }));
const handover = {
    getBrowserControl: jest.fn(), continueBrowserTakeover: jest.fn(), takeOverBrowser: jest.fn(), forceBrowserTakeover: jest.fn(),
    releaseBrowser: jest.fn(), sendBrowserInput: jest.fn(), getBrowserScreenshot: jest.fn(),
};
jest.mock('../../services/task-sandbox/browser-handover', () => handover);
jest.mock('../../services/task-sandbox/browser-handoff-answer', () => ({ answerHandoffQuestion: jest.fn() }));
jest.mock('../../services/task-sandbox/browser-lifecycle', () => ({
    isEndedTask: jest.requireActual('../../services/task-sandbox/browser-lifecycle').isEndedTask, saveBrowserLoginState: jest.fn(async () => true),
}));
jest.mock('../../config/task-sandbox', () => {
    const actual = jest.requireActual('../../config/task-sandbox');
    return { ...actual, getTaskSandboxConfig: () => ({ ...actual.getTaskSandboxConfig(), enabled: true, browserEnabled: true }) };
});

import { browserSessionRouter } from '../agent-task-browser-session.routes';
import { agentTaskLimiter } from '../../middlewares/rate-limiters';
import { RL_BROWSER_SESSION_INPUT } from '../../config/rate-limits';
import { resetKeyValueStoreForTests } from '../../storage';

// apps/api tsconfig rootDir 밖 파일이라 require 로 런타임만 불러온다(ts-jest 가 변환)
const { BROWSER_TAKEOVER_SCROLL_FLUSH_MS } = require('../../../../web/lib/constants/ui-limits') as { BROWSER_TAKEOVER_SCROLL_FLUSH_MS: number };

let workdir: string;
let clock = Date.parse('2026-12-17T00:00:00Z');
const BASE = '/api/agent-tasks/t1/browser-session';

/** 운영과 같은 순서 — /api/agent-tasks 앞단 제한기 뒤에 넘겨받기 라우터(인증은 상위 라우터가 한다) */
function app() {
    const a = express();
    a.use(express.json());
    a.use((req, _res, next) => { req.user = { id: 'u1', role: 'user' } as never; next(); });
    a.use('/api/agent-tasks', agentTaskLimiter);
    a.use('/api/agent-tasks', browserSessionRouter);
    return a;
}

const INPUTS = [
    { op: 'scroll', dy: 300 }, { op: 'type', text: 'a' }, { op: 'key', key: 'Enter' }, { op: 'click', x: 10, y: 10 },
] as const;

beforeAll(() => { workdir = mkdtempSync(join(tmpdir(), 'omk-bsr-limits-')); });
afterAll(() => { rmSync(workdir, { recursive: true, force: true }); });
beforeEach(() => {
    resetKeyValueStoreForTests();
    jest.spyOn(Date, 'now').mockImplementation(() => clock);
    getAgentTask.mockResolvedValue({ id: 't1', user_id: 'u1', status: 'running', executor: 'sandbox', workspace_path: workdir });
    handover.getBrowserControl.mockResolvedValue({ control: 'user', epoch: 3, restored: false });
    handover.sendBrowserInput.mockResolvedValue({ kind: 'reply', ok: true, body: { ok: true } });
    handover.releaseBrowser.mockResolvedValue('released');
    handover.takeOverBrowser.mockResolvedValue({ kind: 'ok', view: { control: 'user', epoch: 3, restored: false }, taken: true });
});
afterEach(() => jest.restoreAllMocks());

describe('넘겨받기 요청 제한(완료 기준 11)', () => {
    it('화면이 보낼 수 있는 가장 잦은 조작(스크롤 모아 보내기)으로 5분 내내 조작해도 막히지 않는다 — 1분마다 돌려주고 다시 넘겨받아도', async () => {
        const a = app();
        const perSecond = Math.ceil(1000 / BROWSER_TAKEOVER_SCROLL_FLUSH_MS);
        expect(perSecond).toBeLessThanOrEqual(RL_BROWSER_SESSION_INPUT.limit);
        const statuses = new Map<number, number>();
        const count = (s: number) => statuses.set(s, (statuses.get(s) ?? 0) + 1);
        for (let second = 0; second < 5 * 60; second++) {
            clock += 1000;
            for (let i = 0; i < perSecond; i++) {
                const input = INPUTS[(second * perSecond + i) % INPUTS.length];
                count((await request(a).post(`${BASE}/input`).send({ epoch: 3, ...input })).status);
            }
            if (second % 60 === 59) {
                count((await request(a).post(`${BASE}/release`).send({ epoch: 3 })).status);
                count((await request(a).post(BASE).send({})).status);
            }
        }
        expect(Object.fromEntries(statuses)).toEqual({ 200: perSecond * 5 * 60 + 5, 201: 5 });
    });

    it('조작이 한도를 넘어 막혀도 돌려주기는 된다', async () => {
        const a = app();
        clock += 60_000;
        const inputs: number[] = [];
        for (let i = 0; i < RL_BROWSER_SESSION_INPUT.limit + 5; i++) {
            inputs.push((await request(a).post(`${BASE}/input`).send({ epoch: 3, op: 'scroll', dy: 100 })).status);
        }
        expect(inputs).toContain(429);
        const released = await request(a).post(`${BASE}/release`).send({ epoch: 3 });
        expect(released.status).toBe(200);
        expect(released.body.data).toMatchObject({ released: true });
    });
});
