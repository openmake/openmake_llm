/**
 * 배정한 뒤 만든 사람이 비공개로 바꾼 스킬 — 배정에서 시작하는 모든 길에서 나오지 않아야 한다(TEST_DATABASE_URL, 일회용 DB 전용).
 *
 * 결함(2026-12-28 스테이징 검토): 볼 권한을 배정할 때 한 번만 보고, 읽을 때는 status 만 보았다. 공개를 거둔 뒤에도 이름·본문·도구 규칙이
 * 배정한 사람에게 계속 나갔다.
 */
import { Pool } from 'pg';
import { canAssignPersonally } from '../data/skill-authz';
import { skillComponentStore } from '../data/skill-component-store';
import { SkillRepository } from '../data/skill-repository';
import { SkillManager } from '../skill-manager';

jest.mock('../skill-usage-log', () => ({ ...jest.requireActual('../skill-usage-log'), recordSkillUsage: jest.fn(), recordAutoSelect: jest.fn() }));
let mockPool: Pool;
jest.mock('../../../data/models/unified-database', () => ({ getPool: () => mockPool, getUnifiedDatabase: () => ({ getPool: () => mockPool }) }));
let mockManager: SkillManager;
jest.mock('../skill-manager', () => ({ ...jest.requireActual('../skill-manager'), getSkillManager: () => mockManager }));
import { loadSkillTool } from '../load-skill-tool';

const CONN = process.env.TEST_DATABASE_URL;
const describeOrSkip = CONN ? describe : describe.skip;
const [ME, OTHER, ADMIN] = ['vis-me', 'vis-other', 'vis-admin'];
const USERS = [ME, OTHER, ADMIN];
const AGENT = 'vis-agent';

describeOrSkip('비공개로 바뀐 스킬의 배정 — 실제 조회', () => {
    /** manifest·도구 규칙·딸린 파일이 있는 스킬. createdBy 가 null 이면 시스템 스킬 */
    const install = async (name: string, createdBy: string | null, isPublic: boolean): Promise<string> => {
        const { id } = await skillComponentStore(mockPool).insertInstalled({
            extensionId: 'vis-ext', componentId: `skill:${name}`, name, description: `설명 ${name}`, content: `본문 ${name}`,
            category: 'general', createdBy: createdBy ?? OTHER, status: 'active', manifestMeta: { source: 'extension', extensionName: 'vis-plugin' },
            manifest: { version: '1.0.0', rawYaml: `name: ${name}\ncategory: general\n`, checksum: name },
            toolBindings: [{ toolName: `tool_${name}`, mode: 'denied', argsSchema: null }],
            assets: [{ relPath: 'a.md', contentType: 'text/markdown', content: Buffer.from(`파일 ${name}`) }],
        });
        await mockPool.query('UPDATE agent_skills SET is_public = $2, created_by = $3 WHERE id = $1', [id, isPublic, createdBy]);
        return id;
    };
    /** manifest 가 없는 스킬 — 프롬프트에 싣는 길이 다르다 */
    const plain = async (name: string, createdBy: string, isPublic: boolean): Promise<string> => {
        const id = `vis-plain-${name}`;
        await mockPool.query(`INSERT INTO agent_skills (id, name, description, content, category, is_public, created_by, status) VALUES ($1, $2, '', $3, 'general', $4, $5, 'active')`,
            [id, name, `본문 ${name}`, isPublic, createdBy]);
        return id;
    };
    const share = (id: string, isPublic: boolean) => mockPool.query('UPDATE agent_skills SET is_public = $2 WHERE id = $1', [id, isPublic]);
    const load = async (name: string, userId: string): Promise<string> => {
        const text = async (args: Record<string, unknown>) =>
            ((await loadSkillTool.handler({ skill_names: [name], ...args } as never, { userId } as never)).content[0] as { text: string }).text;
        return `${await text({})}\n${await text({ asset_paths: ['a.md'] })}`;
    };
    /** 배정에서 시작하는 길마다 이 스킬이 나오는지 */
    const seen = async (id: string, name: string, userId = ME): Promise<Record<string, boolean>> => {
        const has = (skills: Array<{ id: string }>): boolean => skills.some((s) => s.id === id);
        const m = mockManager;
        return {
            '개인 배정 목록': has(await m.getUserSkills(userId)),
            '개인 배정 id': (await m.getUserSkillIds(userId)).includes(id),
            '에이전트 목록': has(await m.getSkillsForAgent(AGENT, userId)),
            '에이전트 목록(분류)': has(await m.getSkillsForAgent(AGENT, userId, 'technology')),
            '개인 배정을 에이전트로 조회': has(await m.getSkillsForAgent(`user:${userId}`)),
            '에이전트 id': (await m.getSkillIdsForAgent(AGENT, userId)).includes(id),
            '프롬프트': (await m.buildSkillPrompt(AGENT, userId)).includes(`본문 ${name}`),
            'manifest 프롬프트': ((await m.buildManifestPrompt(AGENT, userId))?.prompt ?? '').includes(`본문 ${name}`),
        };
    };
    const tools = async (userId = ME): Promise<string[]> => (await mockManager.getActiveSkillBindings(AGENT, userId)).map((b) => b.tool_name).sort();
    const everywhere = (yes: boolean, except: string[] = []) => ({
        '개인 배정 목록': yes, '개인 배정 id': yes, '에이전트 목록': yes, '에이전트 목록(분류)': yes, '개인 배정을 에이전트로 조회': yes,
        '에이전트 id': yes, '프롬프트': yes, 'manifest 프롬프트': yes, ...Object.fromEntries(except.map((k) => [k, !yes])),
    });

    const clean = async () => {
        await mockPool.query(`DELETE FROM agent_skill_assignments WHERE agent_id = ANY($1) OR skill_id LIKE 'vis-plain-%'`, [[AGENT, ...USERS.map((u) => `user:${u}`)]]);
        await mockPool.query(`DELETE FROM skill_manifests WHERE id IN (SELECT id FROM agent_skills WHERE extension_id = 'vis-ext')`);
        await mockPool.query(`DELETE FROM agent_skills WHERE extension_id = 'vis-ext' OR id LIKE 'vis-plain-%'`);
    };
    const cleanUsers = async () => {
        await mockPool.query(`DELETE FROM user_extensions WHERE id = 'vis-ext'`);
        await mockPool.query(`DELETE FROM users WHERE id = ANY($1)`, [USERS]);
    };
    beforeAll(async () => {
        mockPool = new Pool({ connectionString: CONN });
        await clean();
        await cleanUsers();
        mockManager = new SkillManager();
        (mockManager as unknown as { repo: unknown }).repo = new SkillRepository(mockPool);
        for (const id of USERS) await mockPool.query(`INSERT INTO users (id, username, password_hash, role) VALUES ($1, $1, 'x', $2)`, [id, id === ADMIN ? 'admin' : 'user']);
        await mockPool.query(`INSERT INTO user_extensions (id, user_id, name, version, source_url, source_ref, source_path, source_hash, manifest)
             VALUES ('vis-ext', $1, 'vis-plugin', '1.0.0', 'https://github.com/o/r', 'sha', 'plugin.json', 'h', '{}')`, [OTHER]);
    });
    beforeEach(clean);
    afterAll(async () => { await clean(); await cleanUsers(); await mockPool.end(); });

    it('비공개로 바뀌면 어느 길로도 나오지 않고, 다시 공개하면 배정이 되살아난다', async () => {
        const id = await install('shared', OTHER, true);
        const bare = await plain('bare', OTHER, true);
        for (const s of [id, bare]) await mockManager.assignSkillToUser(ME, s);
        const check = async (yes: boolean) => {
            expect(await seen(id, 'shared')).toEqual(everywhere(yes));
            expect(await seen(bare, 'bare')).toEqual(everywhere(yes));
            expect(await tools()).toEqual(yes ? ['tool_shared'] : []);
            const loaded = await load('shared', ME);
            expect([loaded.includes('본문 shared'), loaded.includes('파일 shared')]).toEqual([yes, yes]);
        };
        await check(true);
        for (const s of [id, bare]) await share(s, false);
        await check(false);
        for (const s of [id, bare]) await share(s, true);
        await check(true);
    });

    it('보이지 않게 된 배정도 풀 수 있다 — 다시 공개해도 돌아오지 않는다', async () => {
        const id = await install('shared', OTHER, true);
        await mockManager.assignSkillToUser(ME, id);
        await share(id, false);
        await mockManager.removeSkillFromUser(ME, id);
        await share(id, true);
        expect(await seen(id, 'shared')).toEqual(everywhere(false));
    });

    it('시스템 스킬과 내 비공개 스킬의 배정은 그대로다', async () => {
        for (const [name, owner] of [['system', null], ['mine', ME]] as const) {
            const id = await install(name, owner, false);
            await mockManager.assignSkillToUser(ME, id);
            expect([name, await seen(id, name)]).toEqual([name, everywhere(true)]);
        }
        expect(await tools()).toEqual(['tool_mine', 'tool_system']);
    });

    it('관리자가 에이전트에 배정한 남의 비공개 스킬은 그대로 실린다 — 같은 스킬의 내 배정이 막혀도', async () => {
        const id = await install('official', OTHER, true);
        await mockManager.assignSkillToAgent(AGENT, id);
        await mockManager.assignSkillToUser(ME, id);
        await share(id, false);
        const personal = ['개인 배정 목록', '개인 배정 id', '개인 배정을 에이전트로 조회'];
        for (const user of [ME, ADMIN]) expect([user, await seen(id, 'official', user)]).toEqual([user, everywhere(true, personal)]);
        expect(await tools()).toEqual(['tool_official']);
    });

    it('관리자도 남의 비공개 스킬을 자기 배정으로 싣지 않는다', async () => {
        const id = await install('private', OTHER, false);
        await mockManager.assignSkillToUser(ADMIN, id);
        expect(await seen(id, 'private', ADMIN)).toEqual(everywhere(false));
        expect(await tools(ADMIN)).toEqual([]);
    });

    it('조회의 규칙이 canAssignPersonally 와 같다', async () => {
        for (const owner of [null, ME, OTHER]) for (const isPublic of [true, false]) {
            const id = await install('parity', owner, isPublic);
            await mockManager.assignSkillToUser(ME, id);
            const visible = canAssignPersonally({ createdBy: owner, isPublic }, ME);
            expect([owner, isPublic, await seen(id, 'parity')]).toEqual([owner, isPublic, everywhere(visible)]);
            await clean();
        }
    });
});
