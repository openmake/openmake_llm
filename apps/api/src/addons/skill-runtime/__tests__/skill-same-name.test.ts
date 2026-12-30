/**
 * 이름이 같은 스킬을 골라 부르기 — 플러그인 둘이 같은 이름의 스킬을 줄 때(2026-12-27 스테이징 라이브 시험).
 *
 * 결함: 카탈로그에 같은 이름이 두 번 보이고, 이름으로 부르면 늘 하나만 나왔다.
 */
import { SkillManager } from '../skill-manager';
import type { AgentSkill } from '../data/skill-repository';
import { isModelInvocationDisabled } from '../model-invocation';
import { runWithToolMediaSink } from '../../../utils/tool-media-sink';

jest.mock('../skill-usage-log', () => ({ ...jest.requireActual('../skill-usage-log'), recordSkillUsage: jest.fn(), recordAutoSelect: jest.fn() }));
let assets: Array<{ id: string; skill_id: string; rel_path: string; content: Buffer }> = [];
let manifestRows: Array<Record<string, unknown>> = [];
jest.mock('../../../data/models/unified-database', () => {
    const pool = {
        query: async (sql: string, [ids]: [string[]]) => ({
            rows: /skill_manifests/.test(sql) ? manifestRows
                : /skill_id = ANY/.test(sql) ? assets.filter((f) => ids.includes(f.skill_id)) : assets.filter((f) => ids.includes(f.id)),
        }),
    };
    return { getPool: () => pool, getUnifiedDatabase: () => ({ getPool: () => pool }) };
});
let current: SkillManager;
jest.mock('../skill-manager', () => ({ ...jest.requireActual('../skill-manager'), getSkillManager: () => current }));
import { loadSkillTool } from '../load-skill-tool';

const skill = (id: string, name: string, over: Partial<AgentSkill> = {}): AgentSkill => ({
    id, name, description: `${id} 설명`, content: `본문 ${id}`, category: 'general', isPublic: false, createdBy: 'me', status: 'active',
    createdAt: new Date(0), updatedAt: new Date(0), ...over,
});
const plugin = (id: string, name: string, extensionName: string, over: Partial<AgentSkill> = {}): AgentSkill => skill(id, name, { manifestMeta: { extensionName }, ...over });

/** 실제 저장소처럼 내 것과 공개한 것만, 모델이 스스로 부를 수 있는지로 갈라 돌려준다 */
function manager(skills: AgentSkill[]): SkillManager {
    const mgr = new SkillManager();
    (mgr as unknown as { repo: unknown }).repo = {
        searchSkills: async ({ userId, modelInvocation }: { userId?: string; modelInvocation?: 'enabled' | 'disabled' }) => {
            const seen = skills.filter((s) => (s.isPublic || (userId !== undefined && s.createdBy === userId))
                && (!modelInvocation || isModelInvocationDisabled(s.manifestMeta) === (modelInvocation === 'disabled')));
            return { skills: seen, total: seen.length, limit: 200, offset: 0 };
        },
        getUserSkills: async () => [],
    };
    current = mgr;
    return mgr;
}
const names = async (skills: AgentSkill[], userId?: string, excludeIds?: ReadonlySet<string>) =>
    (await manager(skills).buildSkillCatalog({ userId, excludeIds })).catalog.split('\n').map((l) => l.replace(/^- /, '').replace(/: \S+ 설명$/, ''));
const find = async (skills: AgentSkill[], wanted: string | string[], userId: string | undefined = 'me') =>
    (await manager(skills).findSkillsByNames([wanted].flat(), userId)).map((s) => s.id);
const load = async (skills: AgentSkill[], args: Record<string, unknown>, userId = 'me') => {
    manager(skills);
    const r = await loadSkillTool.handler(args as never, { userId } as never);
    return { text: (r.content[0] as { text: string }).text, activated: r.activatedSkills };
};

const TWO = [plugin('w-core', 'witness', 'ruflo-core'), plugin('w-swarm', 'witness', 'ruflo-swarm'), plugin('solo', 'ruflo-doctor', 'ruflo-core')];

beforeEach(() => { assets = []; manifestRows = []; });

describe('카탈로그', () => {
    it('겹치는 이름만 플러그인 이름을 붙여 보이고, 나머지는 글자 하나 바꾸지 않는다', async () => {
        expect(await names(TWO, 'me')).toEqual(['ruflo-core:witness', 'ruflo-swarm:witness', 'ruflo-doctor']);
        expect(await names([skill('a', 'Code Review'), skill('b', 'code-review'), skill('c', 'x<b>')], 'me')).toEqual(['Code Review', 'code-review', 'xb']);
    });
    it('보이는 이름으로 부르면 그 스킬이 나온다 — 대소문자가 달라도, 조회 순서가 바뀌어도', async () => {
        for (const skills of [TWO, [...TWO].reverse()]) {
            for (const [name, id] of [['ruflo-core:witness', 'w-core'], ['Ruflo-Swarm:Witness', 'w-swarm'], ['ruflo-doctor', 'solo']]) expect([name, await find(skills, name)]).toEqual([name, [id]]);
            expect(await find(skills, ['ruflo-swarm:witness', 'ruflo-core:witness'])).toEqual(['w-swarm', 'w-core']);
        }
    });
    it('이미 본문을 실은 스킬을 목록에서 빼도 남은 것의 이름은 그대로다', async () => {
        expect(await names(TWO, 'me', new Set(['w-core']))).toEqual(['ruflo-swarm:witness', 'ruflo-doctor']);
    });
    it('플러그인 이름으로도 가를 수 없으면 id 로 가른다 — 보이는 이름은 늘 서로 다르다', async () => {
        const skills = [
            plugin('a', 'witness', 'p'), plugin('b', 'witness', 'p'), skill('c', 'Witness'), skill('sys', 'witness', { createdBy: undefined, isPublic: true }),
            plugin('d', 'pdf', 'q'), plugin('e', 'pdf', 'r'), skill('f', 'q:pdf'),
        ];
        const shown = await names(skills, 'me');
        expect(shown).toEqual(['witness [a]', 'witness [b]', 'Witness [c]', 'witness [sys]', 'pdf [d]', 'r:pdf', 'q:pdf']);
        for (const [i, name] of shown.entries()) expect([name, await find(skills, name)]).toEqual([name, [skills[i].id]]);
    });
});

describe('가르지 않은 이름', () => {
    it('조회 순서와 상관없이 늘 같은 하나를 준다 — 내 것 → 시스템 → 남이 공개한 것', async () => {
        for (const skills of [TWO, [...TWO].reverse()]) expect(await find(skills, 'witness')).toEqual(['w-core']);
        const mixed = [skill('theirs', 'pdf', { createdBy: 'other', isPublic: true }), skill('sys', 'pdf', { createdBy: undefined, isPublic: true }), plugin('z-mine', 'pdf', 'p')];
        for (const skills of [mixed, [...mixed].reverse()]) {
            expect(await find(skills, 'pdf')).toEqual(['z-mine']);
            expect(await find(skills, 'pdf', 'someone')).toEqual(['sys']);
        }
    });
    it('정확한 이름이 있으면 모양만 비슷한 이름보다 먼저다', async () => {
        const skills = [skill('mine', 'Code Review'), skill('theirs', 'code-review', { createdBy: 'other', isPublic: true })];
        expect(await find(skills, 'code-review')).toEqual(['theirs']);
        expect(await find(skills, 'code review')).toEqual(['mine']);
        expect(await find(skills, 'code_review')).toEqual(['mine']);
    });
    it('한쪽을 지워 더는 겹치지 않아도 앞 대화의 이름으로 부를 수 있다', async () => {
        expect(await find([TWO[1]], 'ruflo-swarm:witness')).toEqual(['w-swarm']);
        expect(await find([TWO[1]], 'witness [w-swarm]')).toEqual(['w-swarm']);
        expect(await find([TWO[1]], 'ruflo-core:witness')).toEqual([]);
    });
});

describe('load_skill', () => {
    it('가르지 않은 이름이면 하나를 주고 다른 후보의 이름을 알린다', async () => {
        const { text, activated } = await load(TWO, { skill_names: ['witness'] });
        expect(text).toContain('본문 w-core');
        expect(text).not.toContain('본문 w-swarm');
        expect(text).toContain('<skill_context name="ruflo-core:witness">');
        expect(text).toMatch(/같은 이름의 스킬이 더 있습니다.*ruflo-core:witness.*ruflo-swarm:witness/);
        expect(activated).toEqual(['witness']); // 화면의 표시는 저장 이름 그대로
    });
    it('가른 이름이나 겹치지 않는 이름이면 알리지 않는다', async () => {
        expect((await load(TWO, { skill_names: ['ruflo-swarm:witness'] })).text).toContain('본문 w-swarm');
        for (const skill_names of [['ruflo-swarm:witness'], ['ruflo-doctor'], ['witness', 'ruflo-swarm:witness']]) expect((await load(TWO, { skill_names })).text).not.toContain('같은 이름의 스킬');
        expect((await load(TWO, { skill_names: ['ruflo-doctor'] })).text).toContain('<skill_context name="ruflo-doctor">');
    });
    it('딸린 파일도 부른 스킬의 것을 연다', async () => {
        assets = [['f1', 'w-core'], ['f2', 'w-swarm']].map(([id, skill_id]) => ({ id, skill_id, rel_path: 'references/a.md', content: Buffer.from(`파일 ${skill_id}`) }));
        const { text } = await load(TWO, { skill_names: ['ruflo-swarm:witness'], asset_paths: ['references/a.md'] });
        expect(text).toContain('파일 w-swarm');
        expect(text).not.toContain('파일 w-core');
        expect(text).toContain('skill="ruflo-swarm:witness"');
    });
});

describe('다른 사용자의 것', () => {
    const THEIRS = [plugin('pub', 'witness', 'secret-plugin', { createdBy: 'other', isPublic: true }), plugin('priv', 'witness', 'private-plugin', { createdBy: 'other' })];
    it('남이 공개한 스킬의 플러그인 이름과 남의 비공개 스킬은 목록에도 안내에도 나오지 않는다', async () => {
        const skills = [...TWO, ...THEIRS];
        expect(await names(skills, 'me')).toEqual(['ruflo-core:witness', 'ruflo-swarm:witness', 'ruflo-doctor', 'witness [pub]']);
        const { text } = await load(skills, { skill_names: ['witness'] });
        expect(text).toContain('witness [pub]');
        expect(text).not.toMatch(/secret-plugin|private-plugin|priv\b/);
        for (const name of ['witness [priv]', 'private-plugin:witness', 'secret-plugin:witness']) expect([name, await find(skills, name)]).toEqual([name, []]);
    });
    it('남의 비공개 스킬과 이름이 겹치는 것만으로는 내 스킬의 이름이 바뀌지 않는다', async () => {
        expect(await names([TWO[0], THEIRS[1]], 'me')).toEqual(['witness']);
        expect(await names([TWO[0], THEIRS[0]])).toEqual(['witness']); // 로그인하지 않으면 공개한 하나만 본다
    });
});

describe('본문을 미리 싣는 길(manifest)', () => {
    const row = (id: string, chars: number) => ({
        id, name: 'witness', version: '1.0.0', assigned_to: 'user:me', addon_id: null, prompt_md: `${id}:${'x'.repeat(chars)}`, manifest_yaml: 'name: witness\ndescription: 증인',
    });
    const prompt = async (skills: AgentSkill[], chars: number) => {
        manifestRows = skills.map((s) => row(s.id, chars));
        return (await manager(skills).buildManifestPrompt('general', 'me', undefined, undefined, { offerOnOverflow: true }))!;
    };
    it('후보 목록과 본문의 이름도 부를 수 있는 이름이다', async () => {
        const offered = await prompt(TWO.slice(0, 2), 100_000);
        expect(offered.prompt).toContain('<skill_offer>');
        for (const name of ['ruflo-core:witness', 'ruflo-swarm:witness']) expect(offered.prompt).toContain(`- ${name} (`);
        const injected = await prompt(TWO.slice(0, 2), 10);
        for (const name of ['ruflo-core:witness', 'ruflo-swarm:witness']) expect(injected.prompt).toContain(`<skill_context name="${name}">`);
        expect(injected.skillNames).toEqual(['witness', 'witness']);
    });
    it('겹치지 않으면 저장 이름 그대로다', async () => {
        expect((await prompt(TWO.slice(0, 1), 10)).prompt).toContain('<skill_context name="witness">');
    });
});

it('작업 공간의 폴더 이름은 저장 이름과 id 로 짓는다 — 부르는 이름이 달라져도 같은 자리다', async () => {
    assets = [{ id: 'f1', skill_id: 'w-swarm', rel_path: 'a.md', content: Buffer.from('A') }];
    const written: string[] = [];
    await runWithToolMediaSink({ workspace: true, save: async (p) => { written.push(p); } }, () => load(TWO, { skill_names: ['ruflo-swarm:witness'] }));
    expect(written).toContain('.skills/witness-wswarm/a.md');
});
