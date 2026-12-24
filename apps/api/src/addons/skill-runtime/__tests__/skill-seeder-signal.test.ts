/**
 * Base 스킬 시드는 호스트 signal 로 중단된다 — 시작 시간 초과·프로세스 종료 뒤에 DB 를 계속 쓰지 않는다.
 */
const upsertSystemSkill = jest.fn(async (_id: string, _s: unknown) => undefined);
const assignSkillToAgent = jest.fn(async (_a: string, _s: string, _p: number) => undefined);
jest.mock('../../../data/models/unified-database', () => ({ getUnifiedDatabase: () => ({ getPool: () => ({}) }) }));
jest.mock('../data/skill-repository', () => ({
    SkillRepository: jest.fn().mockImplementation(() => ({
        upsertSystemSkill: (id: string, s: unknown) => upsertSystemSkill(id, s),
        assignSkillToAgent: (a: string, s: string, p: number) => assignSkillToAgent(a, s, p),
    })),
}));

const replaceAll = jest.fn(async (_id: string, _files: unknown) => undefined);
jest.mock('../data/skill-asset-repository', () => ({
    SkillAssetRepository: jest.fn().mockImplementation(() => ({ replaceAll: (id: string, files: unknown) => replaceAll(id, files) })),
}));

import { seedBaseSkills } from '../skill-seeder';
import { bundledSkills } from '../bundled-skills';

beforeEach(() => { jest.clearAllMocks(); });

describe('seedBaseSkills(signal)', () => {
    it('signal 이 없으면 시스템 스킬과 함께 싣는 스킬을 upsert 하고, general 만 배정한다', async () => {
        await seedBaseSkills();
        const bundled = bundledSkills().map((s) => s.id);
        expect(bundled).toContain('system-skill-score-to-pptx');
        expect(upsertSystemSkill.mock.calls.map((c) => c[0])).toEqual(['system-skill-general', 'system-skill-author-guide', ...bundled]);
        expect(assignSkillToAgent.mock.calls).toEqual([['general', 'system-skill-general', 0]]);
        expect(replaceAll.mock.calls.map((c) => c[0])).toEqual(bundled);
    });

    it('이미 끊긴 signal 이면 DB 를 쓰지 않는다', async () => {
        await seedBaseSkills(AbortSignal.abort());
        expect(upsertSystemSkill).not.toHaveBeenCalled();
        expect(assignSkillToAgent).not.toHaveBeenCalled();
    });

    it('첫 스킬을 쓰는 도중 끊기면 다음 스킬은 쓰지 않는다', async () => {
        const ac = new AbortController();
        upsertSystemSkill.mockImplementationOnce(async () => { ac.abort(); });
        await seedBaseSkills(ac.signal);
        expect(upsertSystemSkill).toHaveBeenCalledTimes(1);
    });
});
