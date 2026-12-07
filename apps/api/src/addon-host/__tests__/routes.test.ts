/**
 * 통합형 add-on 라우트 — 켜진 것만 마운트되고, 목록 API 가 켜짐 상태를 그대로 알린다.
 */
import type { Application } from 'express';

const ENV_KEY = 'ADDON_BUILTIN_DISABLED';

type AddonRow = { id: string; enabled: boolean; kind: string };

// DB 상태 — 기본 꺼짐 add-on(extension-marketplace)은 관리자가 아직 켜지 않음, 나머지는 행 없음(= 켜짐)
jest.mock('../../services/addon/addon-state', () => ({
    ...jest.requireActual('../../services/addon/addon-state'),
    readAddonEnabledStrict: async (id: string) => ({ known: true, enabled: id !== 'extension-marketplace' }),
}));

/** env 는 호출 시점에 읽히므로 목록 조회까지 같은 env 범위 안에서 끝낸다. */
function mountWith(disabled: string | undefined): { paths: string[]; addons: Promise<AddonRow[]> } {
    const before = process.env[ENV_KEY];
    if (disabled === undefined) delete process.env[ENV_KEY]; else process.env[ENV_KEY] = disabled;
    try {
        const mounted: Array<{ path: string; handler: unknown }> = [];
        const app = { use: (path: string, handler: unknown) => { mounted.push({ path, handler }); } } as unknown as Application;
        jest.isolateModules(() => { require('../routes').mountAddonRoutes(app); });
        const listRouter = mounted.find(m => m.path === '/api/addons')!.handler as { stack: Array<{ route: { stack: Array<{ handle: (req: unknown, res: { json: (body: { data: { addons: AddonRow[] } }) => void }) => void }> } }> };
        // 목록은 DB 상태를 겹쳐 비동기로 답한다
        const addons = new Promise<AddonRow[]>((resolve) => {
            listRouter.stack[0].route.stack[0].handle({}, { json: (body: { data: { addons: AddonRow[] } }) => resolve(body.data.addons) });
        });
        return { paths: mounted.map(m => m.path), addons };
    } finally {
        if (before === undefined) delete process.env[ENV_KEY]; else process.env[ENV_KEY] = before;
    }
}

describe('mountAddonRoutes', () => {
    it('기본은 통합 라우트가 모두 마운트된다 (v1 안에 걸리는 라우트는 여기서 걸지 않는다)', () => {
        // skill-runtime(order 1)이 가장 먼저 — 스킬 라우트는 Base 의 /api/agents/:id 보다 앞에 걸려야 한다.
        // 런타임 add-on(skill-runtime order 1 · mcp-runtime order 2)이 먼저 — 스킬·MCP 라우트는
        // Base 의 /api/agents/:id 보다 앞에 걸려야 한다.
        expect(mountWith(undefined).paths).toEqual([
            '/api/addons',
            '/api/agents/skills', '/api/agents/skills', '/api/agents',
            '/api/mcp', '/api/mcp', '/api/mcp', '/api/mcp/servers', '/api/admin/mcp', '/api/admin/mcp',
            '/api/knowledge',
            '/api/users/me/extensions/gallery', '/api/users/me/extensions/:id/visibility', '/api/marketplace',
            '/api/extension-marketplace', '/api/integrations/discord', '/api/research',
        ]);
    });

    it('꺼진 add-on 의 라우트는 마운트되지 않고, 목록 API 는 항상 마운트된다', async () => {
        const { paths, addons: pending } = mountWith('discord,skill-runtime,mcp-runtime');
        const addons = await pending;
        expect(paths).toEqual([
            '/api/addons', '/api/knowledge',
            '/api/users/me/extensions/gallery', '/api/users/me/extensions/:id/visibility', '/api/marketplace',
            '/api/extension-marketplace', '/api/research',
        ]);
        expect(addons.find(a => a.id === 'mcp-runtime')).toMatchObject({ enabled: false, kind: 'runtime' });
        expect(addons.find(a => a.id === 'skill-runtime')).toMatchObject({ enabled: false, kind: 'runtime' });
        expect(addons.find(a => a.id === 'discord')).toMatchObject({ enabled: false, kind: 'integration' });
        expect(addons.find(a => a.id === 'utility-pack')).toBeUndefined();
        // 기본 꺼짐 add-on 은 라우트는 걸리되(요청마다 게이트가 404) 목록에는 DB 상태(꺼짐)로 실린다
        expect(addons.find(a => a.id === 'extension-marketplace')).toMatchObject({ enabled: false, kind: 'integration' });
    });

    it('Kakao Map은 설정 없이도 라우트와 내장 목록에 없고 Discord는 그대로 있다', async () => {
        const { paths, addons: pending } = mountWith(undefined);
        const addons = await pending;
        expect(paths).not.toContain('/api/embed');
        expect(addons.find(a => a.id === 'kakao-map')).toBeUndefined();
        expect(paths).toContain('/api/integrations/discord');
        expect(addons.find(a => a.id === 'discord')).toMatchObject({ enabled: true, kind: 'integration' });
    });

    it('NotebookLM은 내장 모듈 목록과 채팅 노트북 라우트에서 빠진다', async () => {
        const { paths, addons: pending } = mountWith(undefined);
        expect((await pending).map(addon => addon.id)).not.toContain('notebooklm');
        expect(paths.filter(path => path === '/api/mcp')).toHaveLength(3);
    });

    it('목록은 한 번만 만들어 재사용한다 (요청마다 매니페스트를 다시 읽지 않는다)', () => {
        jest.isolateModules(() => {
            const fsModule = require('fs');
            const spy = jest.spyOn(fsModule, 'readFileSync');
            const { listBuiltinAddons } = require('../routes');
            const first = listBuiltinAddons();
            const readsAfterFirst = spy.mock.calls.length;
            expect(listBuiltinAddons()).toBe(first);
            expect(spy.mock.calls.length).toBe(readsAfterFirst);
            expect(first.map((a: { id: string }) => a.id)).toContain('skill-runtime');
            spy.mockRestore();
        });
    });

    it('v1 라우트는 v1 라우터에만 걸린다 — 앱에 직접 걸면 API 키 인증을 우회한다', () => {
        const before = process.env[ENV_KEY];
        delete process.env[ENV_KEY];
        try {
            const v1: string[] = [];
            jest.isolateModules(() => { require('../routes').mountAddonV1Routes({ use: (p: string) => { v1.push(p); } }); });
            expect(v1).toEqual(['/mcp', '/research']);
            expect(mountWith(undefined).paths).not.toContain('/api/v1/research');
        } finally {
            if (before !== undefined) process.env[ENV_KEY] = before;
        }
    });
});
