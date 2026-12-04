/**
 * 내장 팩 on/off — "팩 0개로도 Base 가 동작한다" 를 고정한다.
 */
const ENV_KEY = 'ADDON_BUILTIN_DISABLED';

function withDisabled<T>(value: string | undefined, run: () => T): T {
    const before = process.env[ENV_KEY];
    if (value === undefined) delete process.env[ENV_KEY]; else process.env[ENV_KEY] = value;
    try {
        let out!: T;
        jest.isolateModules(() => { out = run(); });
        return out;
    } finally {
        if (before === undefined) delete process.env[ENV_KEY]; else process.env[ENV_KEY] = before;
    }
}

describe('builtin-registry', () => {
    it('기본은 전부 켜짐, env 에 적힌 id 만 꺼진다', () => {
        withDisabled(undefined, () => {
            const r = require('../builtin-registry');
            expect(r.isBuiltinAddonEnabled('discord')).toBe(true);
            expect(r.isBuiltinAddonEnabled('skill-runtime')).toBe(true);
        });
        withDisabled(' discord , typo-pack', () => {
            const r = require('../builtin-registry');
            expect(r.isBuiltinAddonEnabled('discord')).toBe(false);
            expect(r.isBuiltinAddonEnabled('skill-runtime')).toBe(true);
            expect(r.unknownDisabledIds()).toEqual(['typo-pack']);
        });
    });

    it('제거된 팩을 발견하지 않고 스킬 런타임은 제공한다', () => {
        withDisabled(undefined, () => {
            const r = require('../builtin-registry');
            expect(r.builtinAddonIds()).not.toContain('connectors-pack');
            expect(r.builtinAddonIds()).not.toContain('utility-pack');
            expect(r.builtinAddonIds()).toContain('skill-runtime');
        });
    });

    it('components.skills 를 선언한 내장 add-on 은 발견에서 빼고 사유를 남긴다', () => {
        const manifest = (id: string, components: Record<string, string>) => JSON.stringify({
            id, name: id, version: '1.0.0', requires: { openmake: '>=1.0.0' }, scope: 'system', components,
        });
        const manifests: Record<string, string> = {
            'fake-plain': manifest('fake-plain', {}),
            'fake-skills': manifest('fake-skills', { skills: './skills' }),
        };
        const manifestOwner = (p: unknown): string | undefined => /([^/\\]+)[/\\]openmake-addon\.json$/.exec(String(p))?.[1];
        try {
            jest.isolateModules(() => {
                jest.doMock('fs', () => {
                    const actual = jest.requireActual<typeof import('fs')>('fs');
                    return {
                        ...actual,
                        readdirSync: () => Object.keys(manifests).map((name) => ({ name, isDirectory: () => true })),
                        existsSync: (p: string) => (manifestOwner(p) ?? '') in manifests || actual.existsSync(p),
                        readFileSync: (p: string, enc: BufferEncoding) => manifests[manifestOwner(p) ?? ''] ?? actual.readFileSync(p, enc),
                    };
                });
                const r = require('../builtin-registry');
                expect(r.builtinAddonIds()).toEqual(['fake-plain']);
                expect(r.invalidBuiltinAddons()).toEqual([expect.stringMatching(/^fake-skills: [\s\S]*내장 add-on 은 스킬을 싣지 않는다/)]);
            });
        } finally {
            jest.dontMock('fs');
        }
    });

});

describe('에이전트를 싣는 팩이 없는 배포', () => {
    it('general 만 남고 키워드 라우터가 general 을 고른다', async () => {
        const mods = withDisabled(undefined, () => ({
            agentData: require('../../agents/agent-data'),
            keywordRouter: require('../../agents/keyword-router'),
        }));
        expect(Object.keys(mods.agentData.AGENTS)).toEqual(['general']);
        const selection = await mods.keywordRouter.routeToAgent('React 컴포넌트 성능을 최적화하는 방법을 알려줘');
        expect(selection.primaryAgent).toBe('general');
    });
});
