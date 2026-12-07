/**
 * `GET /api/addons` 가 모든 add-on 에 DB 상태를 반영한다(§8-4).
 *  - DB 에서 끈 종전 add-on 은 목록 enabled:false 이고, 같은 판정의 라우트 게이트는 404 — 둘이 일치한다
 *  - 이 프로세스에서 준비되지 않은(runtime failed) add-on 은 목록 false · 게이트 503 ADDON_FAILED
 *  - 상태 확인 불가(DB 장애)는 종전 add-on 에 꺼짐을 주장하지 않는다(env 판정) — 게이트는 재시도 가능한 503 으로 구분한다
 *  - defaultState add-on 은 DB 행이 없으면(관리자가 켜기 전) false
 */
import express from 'express';
import request from 'supertest';
import type { BuiltinAddon } from '../builtin-registry';

const mockDefs: BuiltinAddon[] = [];
jest.mock('../builtin-registry', () => {
    const actual = jest.requireActual('../builtin-registry');
    return {
        ...actual,
        listBuiltinAddonDefs: () => mockDefs,
        enabledBuiltinAddons: () => [],
        builtinAddonDefaultState: (id: string) => mockDefs.find(a => a.id === id)?.manifest.defaultState ?? 'enabled',
    };
});
const listRows = jest.fn();
jest.mock('../../data/repositories/addon-state-repository', () => ({
    AddonStateRepository: jest.fn().mockImplementation(() => ({ list: listRows })),
}));
jest.mock('../../data/models/unified-database', () => ({ getUnifiedDatabase: () => ({ getPool: () => ({}) }) }));
// 게스트 — 조직 축은 보지 않는다(목록도 사용자 무관 배포 판정이다)
jest.mock('../../auth', () => ({ optionalAuth: (_req: unknown, _res: unknown, next: () => void) => next() }));

import { __resetAddonListCacheForTest, addonGuard, mountAddonRoutes } from '../routes';
import { __resetAddonStateCacheForTest } from '../../services/addon/addon-state';
import { resetAddonRuntimeStatusesForTest, setAddonRuntimeStatus } from '../activation';

const MANIFEST = { name: 'X', version: '1.0.0', requires: { openmake: '>=1.0.0 <99.0.0' }, scope: 'system', components: {} };
const def = (id: string, extra: Record<string, unknown> = {}): BuiltinAddon => ({
    id, dir: `/packs/${id}`, manifest: { ...MANIFEST, id, name: id, kind: 'integration', ...extra },
} as unknown as BuiltinAddon);

/** 앱마다 목록·상태 캐시를 비우고 마운트한다(요청 사이에 매니페스트·env·DB 응답을 바꾼다) */
function buildApp(): express.Express {
    __resetAddonListCacheForTest();
    __resetAddonStateCacheForTest();
    const app = express();
    mountAddonRoutes(app);
    for (const a of mockDefs) app.use(`/api/test/${a.id}`, addonGuard(a.id), (_req, res) => { res.json({ ok: true }); });
    return app;
}

const enabledById = (body: { data: { addons: Array<{ id: string; enabled: boolean }> } }) =>
    Object.fromEntries(body.data.addons.map(a => [a.id, a.enabled]));

beforeEach(() => {
    mockDefs.length = 0;
    jest.clearAllMocks();
    resetAddonRuntimeStatusesForTest();
    delete process.env.ADDON_BUILTIN_DISABLED;
    mockDefs.push(def('plain-on'), def('plain-off'), def('guarded', { defaultState: 'disabled' }));
    listRows.mockResolvedValue([
        { addon_id: 'plain-off', state: 'disabled' },
        { addon_id: 'guarded', state: 'enabled' },
    ]);
});

describe('GET /api/addons — DB 상태 반영', () => {
    it('DB 에서 끈 종전 add-on 은 목록 enabled:false — 라우트 게이트 404 와 일치', async () => {
        const app = buildApp();
        const list = await request(app).get('/api/addons');
        expect(list.status).toBe(200);
        expect(enabledById(list.body)).toEqual({ 'plain-on': true, 'plain-off': false, guarded: true });

        const off = await request(app).get('/api/test/plain-off');
        expect(off.status).toBe(404);
        expect(off.body.error.code).toBe('ADDON_DISABLED');
        expect((await request(app).get('/api/test/plain-on')).status).toBe(200);
        expect((await request(app).get('/api/test/guarded')).status).toBe(200);
    });

    it('defaultState add-on 이 하나도 없어도 DB 상태를 반영한다', async () => {
        mockDefs.splice(2, 1);
        const list = await request(buildApp()).get('/api/addons');
        expect(enabledById(list.body)).toEqual({ 'plain-on': true, 'plain-off': false });
    });

    it('env 로 끈 add-on 은 종전대로 false', async () => {
        process.env.ADDON_BUILTIN_DISABLED = 'plain-on';
        const list = await request(buildApp()).get('/api/addons');
        expect(enabledById(list.body)).toMatchObject({ 'plain-on': false });
    });

    it('이 프로세스에서 준비되지 않은 add-on 은 false — 게이트는 503 ADDON_FAILED', async () => {
        setAddonRuntimeStatus('plain-on', 'failed', { code: 'runtime_failed', reason: 'boot failed' } as never);
        const app = buildApp();
        expect(enabledById((await request(app).get('/api/addons')).body)).toMatchObject({ 'plain-on': false });
        const r = await request(app).get('/api/test/plain-on');
        expect(r.status).toBe(503);
        expect(r.body.error.code).toBe('ADDON_FAILED');
    });

    it('상태 확인 불가면 종전 add-on 은 꺼짐을 주장하지 않는다(env 판정) — 게이트는 재시도 가능한 503 으로 구분', async () => {
        listRows.mockRejectedValue(new Error('db down'));
        const app = buildApp();
        expect(enabledById((await request(app).get('/api/addons')).body)).toEqual({ 'plain-on': true, 'plain-off': true, guarded: false });
        const r = await request(app).get('/api/test/plain-off');
        expect(r.status).toBe(503);
        expect(r.body.error.code).toBe('ADDON_STATE_UNKNOWN');
        expect(r.headers['retry-after']).toBe('5');
    });
});

describe('defaultState add-on', () => {
    it('DB 행이 있으면 그 상태, 없으면(관리자가 켜기 전) false', async () => {
        expect(enabledById((await request(buildApp()).get('/api/addons')).body).guarded).toBe(true);
        listRows.mockResolvedValue([]);
        expect(enabledById((await request(buildApp()).get('/api/addons')).body).guarded).toBe(false);
    });
});
