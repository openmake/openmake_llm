/**
 * 모델이 스스로 부를 수 없는 스킬(`disable-model-invocation`) — 모델에게 가는 길마다 실제로 빠지는지(TEST_DATABASE_URL, 일회용 DB 전용).
 * 표시는 새 자리(`modelInvocation`)와 옛 자리(`compat.upstreamFrontmatter`)에 하나씩, 견줄 보통 스킬도 하나 둔다.
 */
import { Pool } from 'pg';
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
const ME = 'invoke-me';
const EXT = 'invoke-ext';
const AGENT = 'invoke-agent';
const NEW_MARK = { modelInvocation: 'disabled' };
const OLD_MARK = { compat: { upstreamFrontmatter: { 'disable-model-invocation': true } } };

describeOrSkip('모델이 스스로 부를 수 없는 스킬 — 실제 조회', () => {
    /** 확장이 설치한 스킬 — manifest 와 딸린 파일이 있다 */
    const install = async (name: string, meta: Record<string, unknown> = {}): Promise<string> => (await skillComponentStore(mockPool).insertInstalled({
        extensionId: EXT, componentId: `skill:${name}`, name, description: `설명 ${name}`, content: `본문 ${name}`, category: 'general',
        createdBy: ME, status: 'active', manifestMeta: { source: 'extension', extensionName: 'invoke-plugin', ...meta },
        manifest: { version: '1.0.0', rawYaml: `name: ${name}\ncategory: general\n`, checksum: name }, toolBindings: [],
        assets: [{ relPath: 'a.md', contentType: 'text/markdown', content: Buffer.from(`파일 ${name}`) }],
    })).id;
    /** manifest 가 없는 스킬 — 프롬프트에 싣는 길이 다르다. meta 가 null 인 행도 있다 */
    const plain = async (name: string, meta: Record<string, unknown> | null): Promise<string> => {
        const id = `invoke-plain-${name}`;
        await mockPool.query(`INSERT INTO agent_skills (id, name, description, content, category, is_public, created_by, status, manifest_meta) VALUES ($1, $2, '', $3, 'general', FALSE, $4, 'active', $5)`,
            [id, name, `본문 ${name}`, ME, meta]);
        return id;
    };
    const load = async (name: string, args: Record<string, unknown> = {}, userInvokedIds?: string[]): Promise<string> =>
        ((await loadSkillTool.handler({ skill_names: [name], ...args } as never, { userId: ME, userInvokedIds } as never)).content[0] as { text: string }).text;
    const manifestPrompt = async (): Promise<string> => (await mockManager.buildManifestPrompt(AGENT, ME))?.prompt ?? '';
    /** 이 시험이 만든 것의 이름 — 마이그레이션이 심는 시스템 스킬은 뺀다 */
    const mine = (skills: Array<{ name: string; createdBy?: string }>): string[] => skills.filter((s) => s.createdBy === ME).map((s) => s.name).sort();
    const bodies = (text: string): string[] => [...new Set(text.match(/본문 [\w-]+/g) ?? [])].sort();

    const clean = async () => {
        await mockPool.query(`DELETE FROM agent_skill_assignments WHERE agent_id = ANY($1)`, [[AGENT, `user:${ME}`]]);
        await mockPool.query(`DELETE FROM skill_manifests WHERE created_by = $1`, [ME]);
        await mockPool.query(`DELETE FROM agent_skills WHERE created_by = $1`, [ME]);
    };
    const cleanUser = async () => {
        await mockPool.query(`DELETE FROM user_extensions WHERE id = $1`, [EXT]);
        await mockPool.query(`DELETE FROM users WHERE id = $1`, [ME]);
    };
    beforeAll(async () => {
        mockPool = new Pool({ connectionString: CONN });
        await clean();
        await cleanUser();
        mockManager = new SkillManager();
        (mockManager as unknown as { repo: unknown }).repo = new SkillRepository(mockPool);
        await mockPool.query(`INSERT INTO users (id, username, password_hash, role) VALUES ($1, $1, 'x', 'user')`, [ME]);
        await mockPool.query(`INSERT INTO user_extensions (id, user_id, name, version, source_url, source_ref, source_path, source_hash, manifest)
             VALUES ($1, $2, 'invoke-plugin', '1.0.0', 'https://github.com/o/r', 'sha', 'plugin.json', 'h', '{}')`, [EXT, ME]);
    });
    beforeEach(clean);
    afterAll(async () => { await clean(); await cleanUser(); await mockPool.end(); });

    it('카탈로그에서 빠지고, 사람이 보는 목록과 `/이름` 에는 그대로 있다', async () => {
        for (const [name, meta] of [['open', {}], ['closed-new', NEW_MARK], ['closed-old', OLD_MARK]] as const) await install(name, meta);
        const { catalog } = await mockManager.buildSkillCatalog({ userId: ME });
        expect(catalog.split('\n').filter((l) => l.includes('설명 '))).toEqual(['- open: 설명 open']);
        const listed = await mockManager.searchSkills({ userId: ME, status: 'active', sortBy: 'name' });
        expect(mine(listed.skills)).toEqual(['closed-new', 'closed-old', 'open']);
        expect((await mockManager.findSkillByCommand('closed-new', ME))?.content).toBe('본문 closed-new');
    });

    it('배정해도 manifest 프롬프트에 싣지 않는다 — 15개 자리도 차지하지 않는다', async () => {
        for (let i = 0; i < 15; i += 1) await mockManager.assignSkillToAgent(AGENT, await install(`closed-${i}`, i % 2 ? NEW_MARK : OLD_MARK), 9);
        await mockManager.assignSkillToAgent(AGENT, await install('open'), 1);
        expect(bodies(await manifestPrompt())).toEqual(['본문 open']);
    });

    it('manifest 가 없는 개인 스킬도 싣지 않는다', async () => {
        await mockManager.assignSkillToUser(ME, await install('open'));
        for (const [name, meta] of [['bare', null], ['bare-new', NEW_MARK], ['bare-old', OLD_MARK]] as const) await mockManager.assignSkillToUser(ME, await plain(name, meta));
        expect(bodies(await manifestPrompt())).toEqual(['본문 bare', '본문 open']);
    });

    it('옛 폴백과 커스텀 에이전트의 스킬에서도 빠지고, 관리 화면의 배정 목록에는 있다', async () => {
        const ids = [await plain('bare', null), await plain('bare-new', NEW_MARK), await plain('bare-old', OLD_MARK)];
        for (const id of ids) await mockManager.assignSkillToAgent(AGENT, id);
        const names = async (opts?: { excludeModelDisabled: boolean }) => mine(await mockManager.getSkillsForAgent(AGENT, ME, undefined, opts));
        expect(await names({ excludeModelDisabled: true })).toEqual(['bare']);
        expect(await names()).toEqual(['bare', 'bare-new', 'bare-old']);
        expect(bodies(await mockManager.buildSkillPrompt(AGENT, ME))).toEqual(['본문 bare']);
        expect(bodies(await mockManager.buildSkillPromptForIds(ids, ME))).toEqual(['본문 bare']);
    });

    it('load_skill 은 거절하고, 사용자가 부른 턴에는 그 스킬만 연다', async () => {
        const id = await install('closed-new', NEW_MARK);
        await install('closed-old', OLD_MARK);
        expect(await load('closed-new')).toBe('스킬 "closed-new" 은 직접 열 수 없습니다 — 사용자가 채팅에 /closed-new 로 불러야 쓸 수 있습니다.');
        const file = { asset_paths: ['a.md'] };
        expect(await load('closed-new', file)).not.toContain('파일 closed-new');
        expect(await load('closed-new', file, [id])).toContain('파일 closed-new');
        expect(await load('closed-old', file, [id])).not.toContain('파일 closed-old');
    });

    it('같은 이름의 공개 스킬이 있어도 대신 열지 않고, 그것을 부르는 이름과 이 스킬의 명령을 알린다', async () => {
        const id = await install('witness', NEW_MARK);
        const other = await plain('other', null);
        await mockPool.query(`UPDATE agent_skills SET name = 'witness', created_by = NULL, is_public = TRUE WHERE id = $1`, [other]);
        try {
            const refused = await load('witness');
            expect(refused).not.toContain('본문');
            const command = (await mockManager.listCommands(ME)).get(id)!;
            expect(refused).toContain(`/${command} 로`);
            expect((await mockManager.findSkillByCommand(command, ME))?.id).toBe(id);
            const callable = /같은 이름의 다른 스킬: (.+)\.$/.exec(refused)![1];
            expect(bodies(await load(callable))).toEqual(['본문 other']);
        } finally { await mockPool.query(`DELETE FROM agent_skills WHERE id = $1`, [other]); }
    });

    it('설치 기록은 두 자리를 같은 값으로 읽고, 업데이트가 표시를 바꾸면 따라간다', async () => {
        const store = skillComponentStore(mockPool);
        await install('open');
        const id = await install('closed-new', NEW_MARK);
        await install('closed-old', OLD_MARK);
        const read = async () => Object.fromEntries((await store.listInstalled(EXT)).map((r) => [r.name, r.modelInvocation]));
        expect(await read()).toEqual({ open: 'enabled', 'closed-new': 'disabled', 'closed-old': 'disabled' });
        await store.replaceInstalled(id, {
            extensionId: EXT, componentId: 'skill:closed-new', name: 'closed-new', description: '', content: '본문', category: 'general', createdBy: ME, status: 'active',
            manifestMeta: { source: 'extension', modelInvocation: 'enabled' }, manifest: { version: '1.0.1', rawYaml: 'name: closed-new\n', checksum: 'c' }, toolBindings: [], assets: [],
        }, ME);
        expect((await read())['closed-new']).toBe('enabled');
    });
});
