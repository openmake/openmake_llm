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
