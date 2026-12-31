/**
 * 설치 엔진이 쓰는 스킬 저장 연산 — 실제 Postgres(TEST_DATABASE_URL, 일회용 DB 전용).
 *
 * 고정하는 것: 설치는 스킬·주입 manifest·번들 파일을 함께 쓴다 / 업데이트는 id·배정을 유지하고 사라진 번들 파일을 지우며
 * 직전 내용을 이력에 남긴다 / DB 지문과 코드 지문이 같다 / 보관은 배정을 걷는다 / 트랜잭션이 깨지면 아무것도 남지 않는다.
 */
import { Pool } from 'pg';
import { skillComponentStore } from '../data/skill-component-store';
import { SkillRepository } from '../data/skill-repository';
import { installedSkillFingerprint, type InstalledSkillInput } from '../../../runtime-ports/component-stores';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;

const USER = 'install-store-skill-user';
const EXT = 'user-ext-install-store-skill';

const input = (over: Partial<InstalledSkillInput> = {}): InstalledSkillInput => ({
    extensionId: EXT,
    componentId: 'skill:skills/alpha/SKILL.md',
    name: 'alpha',
    description: '첫 스킬',
    content: '# alpha\n\n본문',
    category: 'general',
    createdBy: USER,
    status: 'active',
    manifestMeta: { version: '1.0', source: 'install' },
    manifest: { version: '1.0.0', rawYaml: 'name: alpha\n', checksum: 'c1' },
    toolBindings: [],
    // 대소문자·기호가 섞인 경로 — 지문의 정렬이 로케일이 아니라 바이트순이어야 한다
    assets: [
        { relPath: 'scripts/run.sh', contentType: 'text/x-shellscript', content: Buffer.from('echo 1\n') },
        { relPath: 'references/Guide.md', contentType: 'text/markdown', content: Buffer.from('# G\n') },
        { relPath: '_notes.md', contentType: 'text/markdown', content: Buffer.from('n\n') },
    ],
    ...over,
});

describeOrSkip('skillComponentStore — 설치 연산', () => {
    let pool: Pool;
    const assign = (skillId: string, priority: number) => pool.query(
        `INSERT INTO agent_skill_assignments (agent_id, skill_id, priority) VALUES ('general', $1, $2)`, [skillId, priority],
    );
    beforeAll(async () => {
        pool = new Pool({ connectionString: CONN });
        await pool.query(`INSERT INTO users (id, username, password_hash, role) VALUES ($1, $1, 'x', 'user') ON CONFLICT DO NOTHING`, [USER]);
        await pool.query(
            `INSERT INTO user_extensions (id, user_id, name, version, source_url, source_ref, source_path, source_hash, manifest)
             VALUES ($1, $2, 'install-store-skill', '1.0.0', 'https://github.com/o/r', 'sha', 'plugin.json', 'h', '{}') ON CONFLICT DO NOTHING`,
            [EXT, USER],
        );
    });
    afterEach(async () => {
        await pool.query(`DELETE FROM agent_skills WHERE created_by = $1`, [USER]);
        await pool.query(`DELETE FROM skill_manifests WHERE created_by = $1`, [USER]);
    });
    afterAll(async () => {
        await pool.query(`DELETE FROM user_extensions WHERE id = $1`, [EXT]);
        await pool.query(`DELETE FROM users WHERE id = $1`, [USER]);
        await pool.end();
    });

    it('스킬·주입 manifest·번들 파일을 함께 쓰고, DB 지문이 코드 지문과 같다', async () => {
        const store = skillComponentStore(pool);
        const { id } = await store.insertInstalled(input());
        const rows = await store.listInstalled(EXT);
        expect(rows).toEqual([{
            id, name: 'alpha', status: 'active', componentId: 'skill:skills/alpha/SKILL.md', fingerprint: installedSkillFingerprint(input()), toolBindings: [], uploadedVersions: {}, modelInvocation: 'enabled',
        }]);
        const manifest = (await pool.query(`SELECT version, prompt_md, checksum FROM skill_manifests WHERE id = $1`, [id])).rows;
        expect(manifest).toEqual([{ version: '1.0.0', prompt_md: '# alpha\n\n본문', checksum: 'c1' }]);
        const assets = (await pool.query(`SELECT rel_path FROM skill_assets WHERE skill_id = $1 ORDER BY rel_path COLLATE "C"`, [id])).rows;
        expect(assets.map((a) => a.rel_path)).toEqual(['_notes.md', 'references/Guide.md', 'scripts/run.sh']);
    });

    it('업데이트는 같은 id 를 바꾼다 — 배정 유지, 사라진 파일 삭제, 모든 manifest 판 동기화, 직전 내용은 이력', async () => {
        const store = skillComponentStore(pool);
        const { id } = await store.insertInstalled(input());
        await assign(id, 3);
        await pool.query(
            `INSERT INTO skill_manifests (id, version, manifest_yaml, prompt_md, checksum, created_by, is_public) VALUES ($1, '0.9.0', 'y', 'old', 'c0', $2, FALSE)`,
            [id, USER],
        );
        const next = input({
            content: '# alpha\n\n새 본문', description: '바뀐 설명',
            manifest: { version: '2.0.0', rawYaml: 'name: alpha\nv: 2\n', checksum: 'c2' },
            assets: [{ relPath: 'scripts/run.sh', contentType: 'text/x-shellscript', content: Buffer.from('echo 2\n') }],
        });
        await store.replaceInstalled(id, next, USER);

        expect(await store.listInstalled(EXT)).toEqual([expect.objectContaining({ id, fingerprint: installedSkillFingerprint(next) })]);
        const manifests = (await pool.query(`SELECT version, prompt_md, checksum FROM skill_manifests WHERE id = $1 ORDER BY version`, [id])).rows;
        expect(manifests).toEqual([
            { version: '0.9.0', prompt_md: '# alpha\n\n새 본문', checksum: 'c2' },
            { version: '1.0.0', prompt_md: '# alpha\n\n새 본문', checksum: 'c2' },
        ]);
        expect((await pool.query(`SELECT rel_path, convert_from(content, 'UTF8') AS body FROM skill_assets WHERE skill_id = $1`, [id])).rows)
            .toEqual([{ rel_path: 'scripts/run.sh', body: 'echo 2\n' }]);
        expect((await pool.query(`SELECT agent_id, priority FROM agent_skill_assignments WHERE skill_id = $1`, [id])).rows)
            .toEqual([{ agent_id: 'general', priority: 3 }]);
        expect((await pool.query(`SELECT content, replaced_by FROM skill_revisions WHERE skill_id = $1`, [id])).rows)
            .toEqual([{ content: '# alpha\n\n본문', replaced_by: USER }]);
    });

    it('내보낼 판과 도구 사용 규칙은 업데이트한 새 머리말과 새 선언을 따른다 — 내려받기와 게시가 같다', async () => {
        const store = skillComponentStore(pool);
        const denied = { toolName: 'run_code', mode: 'denied' as const, argsSchema: null };
        const required = { toolName: 'Web_search', mode: 'required' as const, argsSchema: { type: 'object' } };
        const { id } = await store.insertInstalled(input({ toolBindings: [denied] }));
        const bare = await store.insertInstalled(input({ name: 'bare', manifest: { version: '10.2.0', rawYaml: 'name: bare', checksum: 'c' } }));
        // 게시는 확장에 묶이지 않은 스킬만 고른다
        await pool.query(`UPDATE agent_skills SET extension_id = NULL WHERE created_by = $1`, [USER]);
        const both = async (skillId: string) => {
            const direct = await new SkillRepository(pool).getFileRecord(skillId);
            const [row] = await store.getForExport(USER, [skillId]);
            expect({ version: row.version, tool_bindings: row.tool_bindings }).toEqual(direct);
            expect(row).toMatchObject({ id: skillId, content: expect.any(String) });
            return direct;
        };
        expect(await both(id)).toEqual({ version: '1.0.0', tool_bindings: [denied] });
        expect(await both(bare.id)).toEqual({ version: '10.2.0', tool_bindings: [] });

        await store.replaceInstalled(id, input({
            manifest: { version: '2.1.0', rawYaml: 'name: alpha\r\nversion: "2.1.0" # 새 판\r\ndescription: 값: 둘', checksum: 'c2' }, toolBindings: [denied, required],
        }), USER);
        await pool.query(`UPDATE agent_skills SET extension_id = NULL WHERE id = $1`, [id]);
        expect(await both(id)).toEqual({ version: '2.1.0', tool_bindings: [required, denied] });
        // 화면에서 고쳐도 판은 남는다
        await new SkillRepository(pool).updateSkill(id, { content: '# alpha\n\n고친 본문' }, { userId: USER, userRole: 'user' });
        expect((await both(id)).version).toBe('2.1.0');

        await pool.query(`DELETE FROM skill_manifests WHERE id = $1`, [id]);
        expect(await both(id)).toEqual({ version: null, tool_bindings: [] });
        expect(await store.getForExport(USER, ['없음'])).toEqual([]);
    });

    it('보관은 배정을 걷고 확장 링크를 끊는다', async () => {
        const store = skillComponentStore(pool);
        const { id } = await store.insertInstalled(input());
        await assign(id, 1);
        await store.removeByIds([id]);
        expect(await store.listInstalled(EXT)).toEqual([]);
        expect((await pool.query(`SELECT status, extension_id FROM agent_skills WHERE id = $1`, [id])).rows).toEqual([{ status: 'archived', extension_id: null }]);
        expect((await pool.query(`SELECT 1 FROM agent_skill_assignments WHERE skill_id = $1`, [id])).rows).toEqual([]);
    });

    it('중간에 실패하면 트랜잭션과 함께 전부 되돌아간다', async () => {
        const client = await pool.connect();
        try {
            await client.query('BEGIN');
            const store = skillComponentStore(client);
            await store.insertInstalled(input());
            await expect(store.insertInstalled(input({ name: null as unknown as string }))).rejects.toThrow();
            await client.query('ROLLBACK');
        } finally {
            client.release();
        }
        expect(await skillComponentStore(pool).listInstalled(EXT)).toEqual([]);
    });
});
