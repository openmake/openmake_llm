/**
 * 스킬 목록이 남의 스킬에 대해 알려 주는 것 (2026-12-28).
 *  - GET /skills — 남이 공개한 스킬의 설치 정보(플러그인 이름·git 주소)가 그대로 나가던 것
 *    같은 값이 개인 배정 목록(GET /skills/user-assigned · GET /user:<본인>/skills)으로도 나가던 것
 *  - GET /:agentId/skills — 에이전트에 배정된 스킬의 본문이 로그인한 누구에게나 나가던 것
 */
import express, { type NextFunction, type Request, type Response } from 'express';
import request from 'supertest';

const manager = { searchSkills: jest.fn(), getSkillsForAgent: jest.fn(), getUserSkills: jest.fn(), listCommands: jest.fn() };
jest.mock('../skill-manager', () => ({ getSkillManager: () => manager }));
jest.mock('../../../auth', () => ({
    ...jest.requireActual('../../../auth'),
    requireAuth: (req: Request, _res: Response, next: NextFunction) => {
        const [id, role] = String(req.headers['x-user']).split('/');
        (req as unknown as { user: unknown }).user = { id, role };
        next();
    },
}));
import agentSkillRouter from '../routes/agent-skill-assign.routes';
import skillsRouter from '../routes/skills.routes';
import { errorHandler } from '../../../utils/error-handler';

const app = express();
app.use('/api/agents/skills', skillsRouter);
app.use('/api/agents', agentSkillRouter);
app.use(errorHandler);

const ORIGIN = { manifestMeta: { extensionName: 'plug', gitUrl: 'https://example.com/r' }, sourceRepo: 'https://example.com/r', sourcePath: 'skills/a' };
const row = (id: string, createdBy?: string) => ({ id, name: `이름 ${id}`, description: `설명 ${id}`, content: `본문 ${id}`, category: 'general', isPublic: true, createdBy, ...ORIGIN });
const ROWS = [row('mine', '3'), row('system'), row('theirs', '7')];
const { manifestMeta: _m, sourceRepo: _r, sourcePath: _p, ...THEIRS } = ROWS[2];

beforeEach(() => {
    manager.searchSkills.mockResolvedValue({ skills: ROWS, total: 3, limit: 20, offset: 0 });
    manager.getSkillsForAgent.mockResolvedValue(ROWS);
    manager.getUserSkills.mockResolvedValue(ROWS);
    manager.listCommands.mockResolvedValue(new Map([['theirs', 'witness-theirs']]));
});
const get = async (path: string, user: string) => (await request(app).get(`/api/agents${path}`).set('x-user', user)).body.data;

it('남이 공개한 스킬은 설치 정보를 빼고, 내 것과 시스템 스킬은 그대로 준다', async () => {
    expect(await get('/skills', '3/user')).toEqual({ skills: [ROWS[0], ROWS[1], { ...THEIRS, command: 'witness-theirs' }], total: 3, limit: 20, offset: 0 });
});
it('관리자에게는 그대로 준다', async () => {
    expect((await get('/skills', '1/admin')).skills).toEqual([ROWS[0], ROWS[1], { ...ROWS[2], command: 'witness-theirs' }]);
});
it('명령 이름을 못 구해도 목록은 준다', async () => {
    manager.listCommands.mockRejectedValue(new Error('x'));
    expect((await get('/skills?search=wit', '3/user')).skills).toEqual([ROWS[0], ROWS[1], THEIRS]);
});
it.each([
    ['witness-th', ['theirs']], ['WITNESS-theirs', ['theirs']], ['witness-theirs-x', []], ['theirs', []],
    ['뷰-a'.normalize('NFD'), ['korean']],
])('찾는 말 %s 가 앞부분인 명령의 스킬을 함께 찾는다', async (typed, ids) => {
    manager.listCommands.mockResolvedValue(new Map([['theirs', 'witness-theirs'], ['korean', '뷰-a']]));
    await get(`/skills?search=${encodeURIComponent(typed)}`, '3/user');
    expect(manager.searchSkills).toHaveBeenLastCalledWith(expect.objectContaining({ search: typed.normalize('NFC'), orIds: ids }));
});
it('찾는 말이 없으면 명령으로 더 찾지 않는다', async () => {
    await get('/skills', '3/user');
    expect(manager.searchSkills).toHaveBeenLastCalledWith(expect.objectContaining({ search: undefined, orIds: undefined }));
});
it('에이전트의 스킬은 관리자가 아니면 이름과 설명만 준다', async () => {
    expect(await get('/software-engineer/skills', '3/user')).toEqual(ROWS.map(({ id, name, description }) => ({ id, name, description })));
    expect(await get('/software-engineer/skills', '1/admin')).toEqual(ROWS);
});
it.each(['/user:3/skills', '/skills/user-assigned'])('내 개인 배정(%s)은 본문까지 주되 남의 설치 정보는 뺀다', async (path) => {
    expect(await get(path, '3/user')).toEqual([ROWS[0], ROWS[1], THEIRS]);
    expect(await get(path, '1/admin')).toEqual(ROWS);
});
