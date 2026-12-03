import * as fs from 'fs';
import * as path from 'path';
import * as os from 'os';
import { builtinAddonIds } from '../builtin-registry';
import { loadPackCatalog, type installPackCatalog as InstallPackCatalog, type PackCatalogTemplate } from '../pack-catalog';

const ENV_KEY = 'ADDON_BUILTIN_DISABLED';

describe('팩 MCP 카탈로그', () => {
    const all = builtinAddonIds().flatMap(id => loadPackCatalog(id).map(t => ({ addon: id, ...t })));

    it('모든 add-on 의 카탈로그가 스키마에 맞고 템플릿 id 가 add-on 사이에서 겹치지 않는다', () => {
        expect(all.length).toBeGreaterThan(0);
        expect(new Set(all.map(t => t.id)).size).toBe(all.length);
    });

    it('폐기된 Kakao MCP 서버가 어떤 팩에도 없고 NotebookLM 템플릿은 유지된다', () => {
        expect(all.map(t => t.id)).not.toContain('mcp-kakao');
        expect(loadPackCatalog('notebooklm').map(t => t.id)).toEqual(['mcp-notebooklm']);
    });

    it('마이그레이션 163 에서 폐기된 템플릿은 팩에 다시 들어오지 않는다', () => {
        const sql = fs.readFileSync(path.resolve(__dirname, '../../../../../db/migrations/163_addon_installed_items.sql'), 'utf-8');
        const backfilled = [...sql.matchAll(/\('([a-z-]+)', 'mcp-catalog', '([^']+)'\)/g)].map(m => `${m[1]}/${m[2]}`).sort();
        const owned = new Set(all.map(t => `${t.addon}/${t.id}`));
        expect(backfilled.filter(k => owned.has(k))).toEqual(['notebooklm/mcp-notebooklm']);
    });
});

describe('installPackCatalog', () => {
    const PACK = 'fixture-pack';
    const templates: PackCatalogTemplate[] = [
        {
            id: 'mcp-fixture-remote', displayName: 'Fixture remote', description: '',
            transportType: 'streamable-http', urlTemplate: 'https://mcp.example.com/v2',
            argsSchema: {}, envSchema: {}, defaultEnabled: true,
            supersedes: [{ transportType: 'sse', urlTemplate: 'https://mcp.example.com/v1' }],
        },
        {
            id: 'mcp-fixture-local', displayName: 'Fixture local', description: '',
            transportType: 'stdio', commandTemplate: 'npx fixture-mcp@1.0.0',
            argsSchema: {}, envSchema: {}, defaultEnabled: true,
        },
    ];
    let dir: string;
    let installPackCatalog: typeof InstallPackCatalog;

    beforeAll(() => {
        dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omk-pack-catalog-'));
        fs.writeFileSync(path.join(dir, 'openmake-addon.json'), JSON.stringify({
            id: PACK, name: 'Fixture', version: '1.0.0', scope: 'system', kind: 'content',
            requires: { openmake: '>=1.0.0' }, components: { mcpCatalog: './mcp-catalog.json' },
        }));
        fs.writeFileSync(path.join(dir, 'mcp-catalog.json'), JSON.stringify(templates));
        try {
            jest.isolateModules(() => {
                jest.doMock('../builtin-registry', () => ({
                    ...jest.requireActual('../builtin-registry'),
                    builtinAddonDir: (id: string) => {
                        if (id !== PACK) throw new Error(`Unexpected pack: ${id}`);
                        return dir;
                    },
                }));
                ({ installPackCatalog } = require('../pack-catalog'));
            });
        } finally {
            jest.dontMock('../builtin-registry');
        }
    });

    afterAll(() => {
        if (dir) fs.rmSync(dir, { recursive: true, force: true });
    });

    it('이력이 있는 항목은 설치로 세지 않고, 한 건의 실패가 나머지를 막지 않는다', async () => {
        const result = await installPackCatalog(PACK, {
            installCatalogTemplateOnce: async (addonId, t) => {
                expect(addonId).toBe(PACK);
                if (t.id === 'mcp-fixture-remote') throw new Error('boom');
                return t.id === 'mcp-fixture-local';
            },
        });
        expect(result.installed).toEqual(['mcp-fixture-local']);
        expect(result.failed).toEqual(['mcp-fixture-remote: boom']);
    });

    it('옵션이 없으면 이관을 하지 않는다', async () => {
        const upgradeSupersededTemplate = jest.fn(async () => true);
        const result = await installPackCatalog(PACK, { installCatalogTemplateOnce: async () => false, upgradeSupersededTemplate });
        expect(upgradeSupersededTemplate).not.toHaveBeenCalled();
        expect(result.upgraded).toEqual([]);
    });

    it('옵션을 켜면 이미 설치됐고 이전 판이 있는 템플릿만 이관한다', async () => {
        const upgradeSupersededTemplate = jest.fn(async (_template: PackCatalogTemplate) => true);
        const result = await installPackCatalog(
            PACK,
            { installCatalogTemplateOnce: async () => false, upgradeSupersededTemplate },
            { upgradeSuperseded: true },
        );
        expect(upgradeSupersededTemplate.mock.calls.map(c => c[0].id)).toEqual(['mcp-fixture-remote']);
        expect(result.upgraded).toEqual(['mcp-fixture-remote']);
    });

    it('이번에 설치한 템플릿은 이관하지 않는다', async () => {
        const upgradeSupersededTemplate = jest.fn(async () => true);
        await installPackCatalog(PACK, { installCatalogTemplateOnce: async () => true, upgradeSupersededTemplate }, { upgradeSuperseded: true });
        expect(upgradeSupersededTemplate).not.toHaveBeenCalled();
    });
});

describe('disabledCatalogTemplateIds', () => {
    it('꺼진 add-on 의 템플릿 id 만 돌려준다', () => {
        const before = process.env[ENV_KEY];
        try {
            process.env[ENV_KEY] = 'notebooklm';
            jest.isolateModules(() => expect(require('../pack-catalog').disabledCatalogTemplateIds()).toEqual(['mcp-notebooklm']));
            delete process.env[ENV_KEY];
            jest.isolateModules(() => expect(require('../pack-catalog').disabledCatalogTemplateIds()).toEqual([]));
        } finally {
            if (before === undefined) delete process.env[ENV_KEY]; else process.env[ENV_KEY] = before;
        }
    });
});
