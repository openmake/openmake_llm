/**
 * 함께 싣는 스킬 — 폴더를 읽어 시스템 스킬로 넣고, 작업 목표에 맞을 때만 먼저 부르라고 알린다.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const findSkillsByNames = jest.fn(async (names: string[], _userId?: string) => names.map((name) => ({ name })));
jest.mock('../skill-manager', () => ({ getSkillManager: () => ({ findSkillsByNames }) }));
jest.mock('../procedural/procedural-skill', () => ({ buildProceduralSkillBlock: async () => '[저장한 절차]' }));

import { SKILL_CATALOG_DESC_MAX } from '../skill-catalog';
import { bundledSkills, buildBundledSkillBlock, readBundledSkill, seedBundledSkills } from '../bundled-skills';
import { skillRuntime } from '../runtime';

const found = async (names: string[]): Promise<Array<{ name: string }>> => names.map((name) => ({ name }));
const score = bundledSkills().find((s) => s.id === 'system-skill-score-to-pptx')!;

beforeEach(() => { jest.clearAllMocks(); });

describe('폴더에서 읽기', () => {
    it('악보 스킬은 본문과 딸린 파일을 갖고, 카탈로그에서 설명이 잘리지 않는다', () => {
        expect(score.name).toBe('Score to PPTX');
        expect(score.description.length).toBeLessThanOrEqual(SKILL_CATALOG_DESC_MAX);
        expect(score.content.startsWith('# ')).toBe(true); // 프론트매터는 본문에 남지 않는다
        expect(score.files.map((f) => f.relPath)).toEqual([
            'references/score-format.md', 'scripts/deck.py', 'scripts/engrave.py', 'scripts/score_deck.py', 'scripts/score_model.py', 'scripts/staves.py',
        ]);
    });

    it('본문이 가리키는 명령은 모두 스크립트에 있다', () => {
        const cli = score.files.find((f) => f.relPath === 'scripts/score_deck.py')!.content.toString('utf8');
        const used = [...score.content.matchAll(/python3 \$S (\w+)/g)].map((m) => m[1]);
        expect(new Set(used)).toEqual(new Set(['env', 'scan', 'check', 'plan', 'compare', 'build', 'verify']));
        expect(used.filter((command) => !cli.includes(`add_parser('${command}'`))).toEqual([]);
        const options = [...score.content.matchAll(/--[a-z][a-z-]*/g)].map((m) => m[0]);
        expect(options.length).toBeGreaterThan(5);
        expect(options.filter((option) => !cli.includes(`'${option}'`))).toEqual([]);
    });

    it('악보 스킬은 읽은 뒤 초안 파일부터 만들고, 묻기와 정식 build 는 그 뒤다', () => {
        const at = ['analyze_image` 로 본다', 'build --draft', '`ask_human` 으로 묻는다', 'python3 $S build --title'].map((text) => score.content.indexOf(text));
        expect(at.every((i) => i > 0)).toBe(true);
        expect([...at].sort((a, b) => a - b)).toEqual(at);
        expect(score.content).toContain('같은 그림을 다시 읽는 것은 한 번까지다');
    });

    it('점 파일과 파이썬 캐시는 빼고, 이름이 없는 SKILL.md 는 알린다', () => {
        const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bundled-'));
        try {
            fs.mkdirSync(path.join(root, 'scripts', '__pycache__'), { recursive: true });
            fs.writeFileSync(path.join(root, 'scripts', '__pycache__', 'a.pyc'), '');
            fs.writeFileSync(path.join(root, 'scripts', '.DS_Store'), '');
            fs.writeFileSync(path.join(root, 'scripts', 'a.py'), 'print(1)\n');
            fs.writeFileSync(path.join(root, 'SKILL.md'), '# 이름 없음\n');
            expect(() => readBundledSkill(root)).toThrow('name·description');
            fs.writeFileSync(path.join(root, 'SKILL.md'), '---\nname: A\ndescription: b\n---\n본문\n');
            const skill = readBundledSkill(root);
            expect(skill).toMatchObject({ name: 'A', content: '본문', goalWords: [], category: 'general' });
            expect(skill.files.map((f) => f.relPath)).toEqual(['scripts/a.py']);
        } finally {
            fs.rmSync(root, { recursive: true, force: true });
        }
    });
});

describe('시딩', () => {
    it('본문은 시스템 스킬로, 딸린 파일은 그대로 넣는다', async () => {
        const upsertSystemSkill = jest.fn();
        const replaceAll = jest.fn();
        expect(await seedBundledSkills({ upsertSystemSkill }, { replaceAll })).toEqual({ seeded: bundledSkills().length, failed: 0 });
        expect(upsertSystemSkill).toHaveBeenCalledWith(score.id, expect.objectContaining({ name: 'Score to PPTX', isPublic: true, content: score.content, manifestMeta: { modelInvocation: 'enabled' } }));
        expect(replaceAll).toHaveBeenCalledWith(score.id, score.files);
    });

    it('실패는 세기만 하고, 정지 신호가 오면 넣지 않는다', async () => {
        const upsertSystemSkill = jest.fn().mockRejectedValue(new Error('db down'));
        const replaceAll = jest.fn();
        expect(await seedBundledSkills({ upsertSystemSkill }, { replaceAll })).toEqual({ seeded: 0, failed: bundledSkills().length });
        expect(replaceAll).not.toHaveBeenCalled();
        upsertSystemSkill.mockClear();
        await seedBundledSkills({ upsertSystemSkill }, { replaceAll }, AbortSignal.abort());
        expect(upsertSystemSkill).not.toHaveBeenCalled();
    });
});

describe('작업 목표에 맞는 안내', () => {
    it.each([
        '첨부한 악보를 찬양 PPTX 로 만들어줘', '찬송가 악보로 파워포인트 자막을 만들어 주세요',
        'Make lyric slides from this sheet music', '楽譜からスライドを作って', '把乐谱做成幻灯片',
    ])('악보와 슬라이드가 함께 있으면 이름과 부르는 법을 알린다: %s', async (goal) => {
        const block = await buildBundledSkillBlock(goal, found);
        expect(block).toContain('load_skill(skill_names: ["Score to PPTX"])');
        expect(block).toContain(score.description);
    });

    it.each([
        '분기 실적 발표 슬라이드 만들어줘', '이 악보의 조성을 알려줘', '', '   ',
        // 낱말의 일부만 같거나, 악보 이야기가 아닌 말
        '다음 중 옳은 것을 고르는 오선택 문제로 PPT 만들어줘', '팀을 찬양하는 어조로 슬라이드 만들어줘', 'landslide 연구에 쓴 sheet music 이야기',
    ])('아니면 붙이지 않는다: "%s"', async (goal) => {
        const find = jest.fn(found);
        expect(await buildBundledSkillBlock(goal, find)).toBe('');
        expect(find).not.toHaveBeenCalled();
    });

    it('부를 수 없는 스킬(보관·시딩 실패·모델이 스스로 못 부름)이거나 조회가 실패하면 알리지 않는다', async () => {
        expect(await buildBundledSkillBlock('악보 PPTX', async () => [])).toBe('');
        expect(await buildBundledSkillBlock('악보 PPTX', async () => [{ name: score.name, manifestMeta: { modelInvocation: 'disabled' } }])).toBe('');
        expect(await buildBundledSkillBlock('악보 PPTX', async () => { throw new Error('db down'); })).toBe('');
    });

    it('작업 프롬프트의 절차 블록 앞에 붙고, 이 사용자가 볼 수 있는 스킬에서 찾는다', async () => {
        const block = await skillRuntime.buildProceduralSkillBlock('u1', '악보를 PPTX 로');
        expect(block).toContain('Score to PPTX');
        expect(block.endsWith('[저장한 절차]')).toBe(true);
        expect(findSkillsByNames).toHaveBeenCalledWith(['Score to PPTX'], 'u1');
        expect(await skillRuntime.buildProceduralSkillBlock('u1', '주간 보고서 작성')).toBe('[저장한 절차]');
    });
});
