/**
 * 이름이 같은 스킬을 골라 부르기 — 설치 저장 연산으로 넣은 것을 실제 조회로 찾는다(TEST_DATABASE_URL, 일회용 DB 전용).
 * 규칙은 skill-same-name.test 가 본다. 여기서는 설치가 남긴 플러그인 이름이 조회까지 오는지와, 남의 것이 섞이지 않는지를 본다.
 */
import { Pool } from 'pg';
import { SkillManager } from '../skill-manager';
import { skillComponentStore } from '../data/skill-component-store';
import { SkillRepository } from '../data/skill-repository';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;
const ME = 'same-name-me';
const OTHER = 'same-name-other';

describeOrSkip('이름이 같은 스킬 — 실제 조회', () => {
    let pool: Pool;
    const manager = new SkillManager();
    const install = async (createdBy: string, extensionName: string): Promise<string> => (await skillComponentStore(pool).insertInstalled({
        extensionId: `ext-${createdBy}-${extensionName}`, componentId: `skill:${extensionName}`, name: 'witness', description: '증인', content: `본문 ${extensionName}`,
        category: 'general', createdBy, status: 'active', manifestMeta: { source: 'extension', extensionName },
        manifest: { version: '1.0.0', rawYaml: 'name: witness\n', checksum: extensionName }, toolBindings: [], assets: [],
    })).id;
    const clean = async () => {
        await pool.query(`DELETE FROM agent_skills WHERE created_by = ANY($1)`, [[ME, OTHER]]);
        await pool.query(`DELETE FROM skill_manifests WHERE created_by = ANY($1)`, [[ME, OTHER]]);
        await pool.query(`DELETE FROM user_extensions WHERE user_id = ANY($1)`, [[ME, OTHER]]);
        await pool.query(`DELETE FROM users WHERE id = ANY($1)`, [[ME, OTHER]]);
    };
    beforeAll(async () => {
        pool = new Pool({ connectionString: CONN });
        await clean();
        (manager as unknown as { repo: unknown }).repo = new SkillRepository(pool);
        for (const id of [ME, OTHER]) await pool.query(`INSERT INTO users (id, username, password_hash, role) VALUES ($1, $1, 'x', 'user')`, [id]);
        for (const [user, name] of [[ME, 'plug-a'], [ME, 'plug-b'], [OTHER, 'plug-open'], [OTHER, 'plug-closed']]) await pool.query(
            `INSERT INTO user_extensions (id, user_id, name, version, source_url, source_ref, source_path, source_hash, manifest)
             VALUES ($1, $2, $3, '1.0.0', 'https://github.com/o/r', 'sha', 'plugin.json', 'h', '{}')`, [`ext-${user}-${name}`, user, name]);
    });
    afterAll(async () => { await clean(); await pool.end(); });

    it('플러그인마다 따로 부르고, 남의 것은 공개한 것만 플러그인 이름 없이 보인다', async () => {
        for (const name of ['plug-a', 'plug-b']) await install(ME, name);
        const open = await install(OTHER, 'plug-open');
        await install(OTHER, 'plug-closed');
        await pool.query(`UPDATE agent_skills SET is_public = TRUE WHERE id = $1`, [open]);

        const { catalog } = await manager.buildSkillCatalog({ userId: ME });
        expect(catalog.split('\n').filter((l) => l.includes('witness')).sort()).toEqual(['- plug-a:witness: 증인', '- plug-b:witness: 증인', `- witness [${open}]: 증인`]);
        expect(catalog).not.toMatch(/plug-open|plug-closed/);
        const body = async (name: string, user = ME) => (await manager.findSkillsByNames([name], user)).map((s) => s.content);
        expect(await body('plug-a:witness')).toEqual(['본문 plug-a']);
        expect(await body('plug-b:witness')).toEqual(['본문 plug-b']);
        expect(await body('plug-closed:witness')).toEqual([]);
        expect(await body('witness', 'nobody')).toEqual(['본문 plug-open']);
    });

    it('id 로 함께 찾은 스킬도 합계와 쪽수에 들고, 볼 수 없는 것은 id 를 알아도 나오지 않는다', async () => {
        const orIds = (await pool.query(`SELECT id FROM agent_skills WHERE created_by = ANY($1)`, [[ME, OTHER]])).rows.map((r) => r.id as string);
        expect(orIds).toHaveLength(4);
        const find = (more: object) => manager.searchSkills({ userId: ME, search: '어디에도 없는 말', sortBy: 'name', limit: 2, ...more });
        const [first, second] = [await find({ orIds }), await find({ orIds, offset: 2 })];
        expect([first.total, first.skills.length, second.total, second.skills.length]).toEqual([3, 2, 3, 1]);
        expect([...first.skills, ...second.skills].map((s) => s.content).sort()).toEqual(['본문 plug-a', '본문 plug-b', '본문 plug-open']);
        expect((await find({ orIds, category: 'other' })).total).toBe(0);
        expect((await find({})).total).toBe(0);
    });

    it('채팅의 `/이름` 도 보이는 명령마다 그 스킬이 열리고, 비공개 스킬은 열리지 않는다', async () => {
        const mine = await manager.listCommands(ME);
        expect([...mine.values()].sort()).toEqual(['plug-a-witness', 'plug-b-witness', expect.stringMatching(/^witness-/)]);
        for (const [id, command] of mine) expect((await manager.findSkillByCommand(command, ME))?.id).toBe(id);
        expect((await manager.findSkillByCommand('plug-a-witness', ME))?.content).toBe('본문 plug-a');
        expect((await manager.listCommands()).size).toBe(0);
        expect((await manager.findSkillByCommand('witness'))?.content).toBe('본문 plug-open');
        await pool.query(`UPDATE agent_skills SET status = 'draft' WHERE created_by = $1`, [OTHER]);
        expect(await manager.findSkillByCommand('witness')).toBeNull();
    });
});
