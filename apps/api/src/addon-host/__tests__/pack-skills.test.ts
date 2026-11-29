import { listBuiltinAddonDefs } from '../builtin-registry';
import { installPackSkills, loadPackSkills } from '../pack-skills';

/** 스킬을 싣는 팩 — 보관용 source_path 패턴이 등록된 add-on */
const SKILL_SOURCE_PATH: Readonly<Record<string, string | undefined>> = Object.fromEntries(listBuiltinAddonDefs().map(a => [a.id, a.manifest.skillSourcePath]));
const ALL_IDS = Object.keys(SKILL_SOURCE_PATH);
const CONTENT_PACK_IDS = ALL_IDS.filter(id => SKILL_SOURCE_PATH[id] !== undefined);

function likeToRegExp(pattern: string | undefined): RegExp {
    if (!pattern) throw new Error('콘텐츠 팩에는 보관용 source_path 패턴이 있어야 한다');
    return new RegExp('^' + pattern.split('%').map(p => p.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('.*') + '$');
}

describe('팩 스킬 정의', () => {
    it.each(CONTENT_PACK_IDS)('%s — id 가 겹치지 않고, 모든 sourcePath 가 그 팩의 보관 패턴에 걸린다', id => {
        const skills = loadPackSkills(id);
        expect(skills.length).toBeGreaterThan(0);
        expect(new Set(skills.map(s => s.id)).size).toBe(skills.length);
        const pattern = likeToRegExp(SKILL_SOURCE_PATH[id]);
        expect(skills.filter(s => !pattern.test(s.sourcePath)).map(s => s.id)).toEqual([]);
    });

    it('팩끼리 스킬 id·보관 패턴이 섞이지 않는다', () => {
        const all = CONTENT_PACK_IDS.flatMap(id => loadPackSkills(id).map(s => ({ pack: id, ...s })));
        expect(new Set(all.map(s => s.id)).size).toBe(all.length);
        for (const id of CONTENT_PACK_IDS) {
            const pattern = likeToRegExp(SKILL_SOURCE_PATH[id]);
            expect(all.filter(s => s.pack !== id && pattern.test(s.sourcePath)).map(s => s.id)).toEqual([]);
        }
    });
});

describe('installPackSkills', () => {
    it('모든 스킬을 upsert 하고, 한 건의 실패가 나머지를 막지 않는다', async () => {
        const skills = loadPackSkills('utility-pack');
        const upserted: string[] = [];
        const store = {
            upsertSystemSkill: async (id: string, input: { isPublic?: boolean }) => {
                if (id === skills[0].id) throw new Error('boom');
                expect(input.isPublic).toBe(true);
                upserted.push(id);
            },
            assignSkillToAgent: async () => { throw new Error('배정되면 안 된다'); },
        };
        const result = await installPackSkills('utility-pack', store);
        expect(result.installed).toBe(skills.length - 1);
        expect(result.failed).toEqual([`${skills[0].id}: boom`]);
        expect(upserted).toHaveLength(skills.length - 1);
    });
});

it('보관 패턴이 없는 add-on 은 스킬을 싣지 않는다 (싣는다면 끌 때 주입을 멈출 방법이 없다)', () => {
    for (const id of ALL_IDS.filter(i => SKILL_SOURCE_PATH[i] === undefined)) {
        expect(loadPackSkills(id)).toEqual([]);
    }
});
