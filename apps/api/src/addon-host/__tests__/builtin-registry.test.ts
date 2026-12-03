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
            expect(r.isBuiltinAddonEnabled('notebooklm')).toBe(true);
            expect(r.isBuiltinAddonEnabled('utility-pack')).toBe(true);
        });
        withDisabled(' notebooklm , typo-pack', () => {
            const r = require('../builtin-registry');
            expect(r.isBuiltinAddonEnabled('notebooklm')).toBe(false);
            expect(r.isBuiltinAddonEnabled('utility-pack')).toBe(true);
            expect(r.unknownDisabledIds()).toEqual(['typo-pack']);
        });
    });

    it('Connectors Pack은 빠지고 Utility Pack은 계속 제공한다', () => {
        withDisabled(undefined, () => {
            const r = require('../builtin-registry');
            expect(r.builtinAddonIds()).not.toContain('connectors-pack');
            expect(r.builtinAddonIds()).toContain('utility-pack');
        });
    });

    it('보관 대상 source_path 패턴은 LIKE 패턴이며 Base 스킬 경로는 걸리지 않는다', () => {
        const r = require('../builtin-registry');
        const like = (pattern: string) => new RegExp('^' + pattern.split('%').map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
        const patterns: Record<string, string> = Object.fromEntries(r.listBuiltinAddonDefs()
            .filter((a: { manifest: { skillSourcePath?: string } }) => a.manifest.skillSourcePath)
            .map((a: { id: string; manifest: { skillSourcePath: string } }) => [a.id, a.manifest.skillSourcePath]));
        expect(Object.keys(patterns).length).toBeGreaterThan(0);
        for (const pattern of Object.values(patterns)) expect(pattern).toContain('%');
        const utility = like(patterns['utility-pack']);
        expect(utility.test('agents/utility-skills/translation.md')).toBe(true);
        expect(utility.test('agents/prompts/general-agent.md')).toBe(false);
        expect(utility.test('agents/prompts/skill-author-system-prompt.ts')).toBe(false);
        expect(utility.test('skills/karpathy-guidelines/SKILL.md')).toBe(false);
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
