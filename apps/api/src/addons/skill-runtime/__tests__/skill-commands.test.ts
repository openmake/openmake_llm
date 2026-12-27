/**
 * 채팅의 `/이름` — 자동 완성이 보이는 명령과 실제로 여는 스킬이 같다 (2026-12-28).
 *
 * 결함: 이름이 같은 스킬이 둘이면 자동 완성에 같은 명령이 두 번 보이고, 어느 것을 골라도 하나만 열렸다.
 */
import express, { type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';
import type { AgentSkill } from '../data/skill-repository';
import { SkillManager } from '../skill-manager';

jest.mock('../skill-usage-log', () => ({ ...jest.requireActual('../skill-usage-log'), recordSkillUsage: jest.fn(), recordAutoSelect: jest.fn() }));
let mockManager: SkillManager;
jest.mock('../skill-manager', () => ({ ...jest.requireActual('../skill-manager'), getSkillManager: () => mockManager }));
jest.mock('../../../runtime-ports/skill-runtime', () => ({
    ...jest.requireActual('../../../runtime-ports/skill-runtime'), getSkillRuntime: () => jest.requireActual('../runtime').skillRuntime,
}));
jest.mock('../../../auth', () => ({
    ...jest.requireActual('../../../auth'),
    requireAuth: (req: Request, _res: Response, next: NextFunction) => {
        const [id, role] = String(req.headers['x-user']).split('/');
        (req as unknown as { user: unknown }).user = { id, role };
        next();
    },
}));
import { applySlashCommand } from '../../../chat/slash-command';
import skillsRouter from '../routes/skills.routes';

const skill = (id: string, name: string, over: Partial<AgentSkill> = {}): AgentSkill => ({
    id, name, description: '', content: `본문-${id}.`, category: 'general', isPublic: false, createdBy: 'me', status: 'active',
    createdAt: new Date(0), updatedAt: new Date(0), ...over,
});
const plugin = (id: string, name: string, extensionName: string, over: Partial<AgentSkill> = {}): AgentSkill => skill(id, name, { manifestMeta: { extensionName }, ...over });
const theirs = { createdBy: 'other', isPublic: true };

/** 실제 저장소처럼 내 것과 공개한 것만, 검색어가 든 것만 돌려준다 */
function given(skills: AgentSkill[]): void {
    const visible = (userId?: string) => skills.filter((s) => s.isPublic || (userId !== undefined && s.createdBy === userId));
    mockManager = new SkillManager();
    (mockManager as unknown as { repo: unknown }).repo = {
        searchSkills: async ({ userId, search = '', limit = 20 }: { userId?: string; search?: string; limit?: number }) => {
            const hits = visible(userId).filter((s) => `${s.name} ${s.content}`.toLowerCase().includes(search.toLowerCase()));
            return { skills: hits.slice(0, limit), total: hits.length, limit, offset: 0 };
        },
        listVisibleNames: async (userId?: string) => visible(userId).map((s) => ({ ...s, content: '' })),
        getSkillById: async (id: string) => skills.find((s) => s.id === id) ?? null,
    };
}
/** 명령을 보냈을 때 열린 스킬 */
const opened = async (command: string, userId: string | undefined = 'me'): Promise<string | undefined> =>
    /본문-([^.]+)\./.exec(await applySlashCommand(`/${command} 부탁해`, { userId, enabled: true }))?.[1];
const app = express();
app.use('/skills', skillsRouter);
/** 웹이 자동 완성에 쓰는 규칙(apps/web/addons/skill-runtime/skills-api.ts) — 서버가 준 명령, 없으면 이름의 slug */
const menu = async (userId = 'me'): Promise<Map<string, string>> => {
    const { body } = await request(app).get('/skills?limit=200').set('x-user', `${userId}/user`);
    return new Map(body.data.skills.map((s: { id: string; name: string; command?: string }) =>
        [s.id, s.command ?? s.name.toLowerCase().trim().replace(/[^\p{L}\p{N}]+/gu, '-').replace(/^-+|-+$/g, '')]));
};
async function expectEachOpens(skills: AgentSkill[]): Promise<Map<string, string>> {
    given(skills);
    const commands = await menu();
    expect(new Set(commands.values()).size).toBe(skills.length);
    for (const [id, command] of commands) expect([command, await opened(command)]).toEqual([command, id]);
    given([...skills].reverse());
    expect(new Map([...(await menu())].sort())).toEqual(new Map([...commands].sort()));
    return commands;
}

it('이름이 같은 스킬은 플러그인 이름이 붙은 명령으로 각각 열린다', async () => {
    const commands = await expectEachOpens([plugin('w-core', 'witness', 'ruflo-core'), plugin('w-swarm', 'witness', 'ruflo-swarm'), skill('solo', 'Code Review')]);
    expect([...commands]).toEqual([['w-core', 'ruflo-core-witness'], ['w-swarm', 'ruflo-swarm-witness'], ['solo', 'code-review']]);
});

it.each([
    ['이름은 달라도 명령이 같아지는 것', [skill('a', 'Code Review'), skill('b', 'code-review'), skill('c', 'code: review')]],
    ['플러그인 이름을 붙인 명령이 다른 스킬의 이름과 같을 때', [plugin('a', 'witness', 'p'), plugin('b', 'witness', 'q'), skill('c', 'p witness')]],
    ['id 를 붙인 명령이 다른 스킬의 이름과 같을 때', [skill('a', 'witness'), skill('b', 'witness'), skill('c', 'witness a')]],
    ['같은 플러그인 안에서 같은 이름', [plugin('a', 'witness', 'p'), plugin('b', 'witness', 'p')]],
    ['한글과 풀어 쓴 한글', [skill('a', '코드 검토'), skill('b', '코드 검토'.normalize('NFD')), skill('c', '번역')]],
    ['이름이 아주 길 때', [skill('0b9f6f0e-6f3c-4a52-9f43-1d2b3c4d5e6f', '긴 이름 '.repeat(20)), skill('b', '긴 이름 '.repeat(20))]],
])('보이는 명령마다 그 스킬이 열리고, 조회 순서가 달라도 같다 — %s', async (_, skills) => { await expectEachOpens(skills); });

it('남이 공개한 스킬의 플러그인 이름은 명령에도 나오지 않고, 남의 비공개 스킬은 내 명령을 바꾸지 않는다', async () => {
    given([plugin('mine', 'witness', 'p'), plugin('pub', 'witness', 'secret', theirs), plugin('priv', 'witness', 'hidden', { createdBy: 'other' })]);
    expect([...(await menu())]).toEqual([['mine', 'p-witness'], ['pub', 'witness-pub']]);
    given([plugin('mine', 'witness', 'p'), plugin('priv', 'witness', 'hidden', { createdBy: 'other' })]);
    expect([...(await menu())]).toEqual([['mine', 'witness']]);
});

it('가르지 않은 이름은 늘 같은 하나를 연다 — 적은 글자와 같은 이름, 내 것, 시스템, 남이 공개한 것 순', async () => {
    const skills = [skill('pub', 'pdf', theirs), skill('sys', 'pdf', { createdBy: undefined, isPublic: true }), skill('mine', 'pdf')];
    for (const list of [skills, [...skills].reverse()]) {
        given(list);
        expect(await opened('pdf')).toBe('mine');
        expect(await opened('pdf', 'someone')).toBe('sys');
        given([skill('spaced', 'Code Review'), ...list, skill('dashed', 'code-review')]);
        expect(await opened('code-review')).toBe('dashed');
    }
});

it('겹치지 않는 이름은 전과 같다', async () => {
    given([skill('a', 'Nginx Log & Reporting'), skill('b', 'my_skill'), skill('c', '번역')]);
    expect(await opened('nginx-log-reporting')).toBe('a');
    expect(await opened('MY_SKILL')).toBe('b');
    expect(await opened('my-skill')).toBe('b');
    expect(await opened('번역')).toBe('c');
    expect(await applySlashCommand('/path/to/x 를 봐줘', { userId: 'me', enabled: true })).toBe('/path/to/x 를 봐줘');
    const { body } = await request(app).get('/skills').set('x-user', 'me/user');
    for (const s of body.data.skills) expect(s).not.toHaveProperty('command');
});
