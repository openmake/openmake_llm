/**
 * add-on 이 싣는 에이전트의 확장점 — 내장 팩에는 에이전트를 싣는 것이 없어 가짜 팩으로 검사한다
 * (components.agents·routingVocabulary → 카탈로그 → 키워드 라우팅, components.skills 의 assignToAgent 배정).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'omk-agent-pack-'));
const manifest = {
    id: 'fake-agents', name: 'Fake', version: '1.0.0', requires: { openmake: '>=1.0.0 <2.0.0' }, scope: 'system', kind: 'content',
    skillSourcePath: 'agents/fake-skills/%',
    components: { agents: './agents.json', routingVocabulary: './vocab.json', skills: './skills.json' },
};
const write = (file: string, data: unknown) => fs.writeFileSync(path.join(dir, file), JSON.stringify(data));
write('openmake-addon.json', manifest);
write('agents.json', {
    marine: { icon: '🐟', name: '해양', color: '#000', agents: [{ id: 'fish-doctor', name: '어류 수의사', nameEn: 'Fish Vet', description: '어류 질병', keywords: ['지느러미썩음병', 'ichthyo'] }] },
    astro: { icon: '🔭', name: '천문', color: '#000', agents: [{ id: 'comet-hunter', name: '혜성 관측자', nameEn: 'Comet Hunter', description: '혜성 관측', keywords: ['혜성궤도'] }] },
});
write('vocab.json', { 'comet-hunter': '코마관측' });
write('skills.json', [{ id: 's1', name: '어류 스킬', nameEn: 'Fish Skill', description: 'd', category: 'marine', sourcePath: 'agents/fake-skills/s1.md', assignToAgent: 'fish-doctor', content: '본문' }]);
afterAll(() => fs.rmSync(dir, { recursive: true, force: true }));

jest.mock('../../addon-host/builtin-registry', () => ({
    enabledBuiltinAddons: () => [{ id: 'fake-agents', dir, manifest }],
    builtinAddonDir: () => dir,
}));

import { AGENTS } from '../agent-data';
import { routeToAgent } from '../keyword-router';
import { installPackSkills } from '../../addon-host/pack-skills';

describe('add-on 에이전트 확장점 (가짜 팩)', () => {
    it('팩의 에이전트가 general 과 함께 카탈로그에 실린다', () => {
        expect(Object.keys(AGENTS).sort()).toEqual(['comet-hunter', 'fish-doctor', 'general']);
        expect(AGENTS['fish-doctor']).toMatchObject({ category: 'marine', emoji: '🐟' });
    });

    it.each([
        ['금붕어 지느러미썩음병 치료법', 'fish-doctor'],
        ['what is ichthyo in fish tanks', 'fish-doctor'],
        ['혜성궤도 계산 방법', 'comet-hunter'],
        ['코마관측 장비 추천', 'comet-hunter'],
        ['안녕', 'general'],
        ['what is ichthyology', 'general'],
    ])('%s → %s', async (message, agent) => {
        expect((await routeToAgent(message)).primaryAgent).toBe(agent);
    });

    it('팩 스킬의 assignToAgent 를 그 에이전트에 우선순위 0 으로 배정한다', async () => {
        const assigned: unknown[][] = [];
        const result = await installPackSkills('fake-agents', {
            upsertSystemSkill: async (_id, input) => { expect(input.addonId).toBe('fake-agents'); },
            assignSkillToAgent: async (...args) => { assigned.push(args); },
        });
        expect(result).toEqual({ installed: 1, failed: [] });
        expect(assigned).toEqual([['fish-doctor', 's1', 0]]);
    });
});
