/**
 * 함께 싣는 스킬 — 부팅 시드부터 작업 공간에 놓이기까지, 실제 Postgres(TEST_DATABASE_URL, 일회용 DB 전용).
 */
import { spawnSync } from 'child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { dirname, join } from 'path';
import { Pool } from 'pg';
import { runWithToolMediaSink } from '../../../utils/tool-media-sink';
import { bundledSkills, seedBundledSkills } from '../bundled-skills';
import { SkillAssetRepository } from '../data/skill-asset-repository';
import { SkillRepository } from '../data/skill-repository';
import { loadSkillTool } from '../load-skill-tool';
import { skillRuntime } from '../runtime';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;

const USER = 'bundled-skill-user';
const GOAL = '첨부한 찬송가 악보로 예배용 파워포인트를 만들어 주세요';

describeOrSkip('함께 싣는 스킬 — 시드에서 실행까지', () => {
    let pool: Pool;
    let workspace: string;
    const seed = () => seedBundledSkills(new SkillRepository(pool), new SkillAssetRepository(pool));

    beforeAll(async () => {
        pool = new Pool({ connectionString: CONN });
        workspace = mkdtempSync(join(tmpdir(), 'bundled-skill-'));
        await seed();
    });
    afterAll(async () => {
        await pool.query('DELETE FROM agent_skills WHERE id = ANY($1::text[])', [bundledSkills().map((s) => s.id)]);
        await pool.end();
        rmSync(workspace, { recursive: true, force: true });
    });

    it('다시 심으면 새 판에 없는 파일은 지우고 나머지는 그대로다', async () => {
        const [skill] = bundledSkills();
        const paths = async (): Promise<string[]> =>
            (await pool.query('SELECT rel_path FROM skill_assets WHERE skill_id = $1', [skill.id])).rows.map((r) => r.rel_path).sort();
        const shipped = skill.files.map((f) => f.relPath).sort();
        expect(await paths()).toEqual(shipped);
        await new SkillAssetRepository(pool).upsert({ skillId: skill.id, relPath: 'scripts/old.py', content: Buffer.from('x') });
        expect(await paths()).toContain('scripts/old.py');
        expect(await seed()).toEqual({ seeded: bundledSkills().length, failed: 0 });
        expect(await paths()).toEqual(shipped);
    });

    it('다시 심으면 모델이 스스로 부를 수 있는지를 맞추고, 저장된 다른 메타는 지우지 않는다', async () => {
        const [skill] = bundledSkills();
        const meta = async () => (await pool.query('SELECT manifest_meta FROM agent_skills WHERE id = $1', [skill.id])).rows[0].manifest_meta;
        for (const [stored, expected] of [[null, {}], [{ note: 'x', modelInvocation: 'disabled' }, { note: 'x' }]]) {
            await pool.query('UPDATE agent_skills SET manifest_meta = $2 WHERE id = $1', [skill.id, stored]);
            await seed();
            expect(await meta()).toEqual({ ...expected, modelInvocation: skill.modelInvocation });
        }
    });

    it('악보로 슬라이드를 만드는 목표에 안내가 붙고, 부르면 스크립트가 작업 공간에서 돈다', async () => {
        const block = await skillRuntime.buildProceduralSkillBlock(USER, GOAL);
        expect(block).toContain('load_skill(skill_names: ["Score to PPTX"])');
        expect(await skillRuntime.buildProceduralSkillBlock(USER, '분기 실적 파워포인트를 만들어 주세요')).not.toContain('Score to PPTX');

        const result = await runWithToolMediaSink({
            workspace: true,
            read: async (p) => readFileSync(join(workspace, p), 'utf8'),
            save: async (p, data) => { mkdirSync(dirname(join(workspace, p)), { recursive: true }); writeFileSync(join(workspace, p), data); },
        }, () => loadSkillTool.handler({ skill_names: ['Score to PPTX'] }, { userId: USER } as never));
        const body = result.content.map((c) => c.text ?? '').join('\n');
        // 본문이 안내한 폴더에서 그대로 부를 수 있어야 한다
        const folder = /\.skills\/[\w-]+/.exec(body)?.[0] ?? '';
        const run = spawnSync('python3', ['-B', join(workspace, folder, 'scripts/score_deck.py'), '--help'], { encoding: 'utf8' });
        expect(run.stderr).toBe('');
        expect(run.stdout).toContain('env,scan,check,plan,compare,verify,build');
    });
});
