/**
 * 도구 실행 가드 × 경로 인자 — 실행하는 곳을 아는 쪽(pathArgsAsIs)이 그렇다고 답할 때만 그대로 넘기고,
 * 그 밖에는 사용자 폴더 기준으로 바꾼다. 나머지 인자 검사는 어느 쪽이든 같다.
 */
jest.mock('../../services/AuditService', () => ({ getAuditService: () => ({ logAudit: jest.fn().mockResolvedValue(undefined) }) }));
jest.mock('../../security/security-audit', () => ({
    ...jest.requireActual('../../security/security-audit'),
    auditSecurityEvent: jest.fn().mockResolvedValue(undefined),
}));

import { executeToolSecurely } from '../tool-execution-guard';
import { UserSandbox } from '../user-sandbox';
import type { MCPToolResult } from '../types';

const ctx = { userId: 'user-1', role: 'user' as const };
const ok: MCPToolResult = { content: [{ type: 'text', text: 'ran' }] };
const textOf = (r: MCPToolResult): string => r.content.map((c) => ('text' in c ? c.text : '')).join('');
const KEYS = ['path', 'file', 'directory', 'dir', 'cwd', 'workdir'];

describe('executeToolSecurely — 경로 인자', () => {
    const exec = jest.fn(async (..._a: unknown[]) => ({ ...ok }));
    let resolve: jest.SpyInstance;
    beforeEach(() => {
        exec.mockClear();
        resolve = jest.spyOn(UserSandbox, 'resolvePath')
            .mockImplementation((_u, p) => (p.startsWith('/') ? null : `/sandbox/${p}`));
    });
    afterEach(() => resolve.mockRestore());

    it.each(KEYS)('%s — 그대로 넘긴다는 답이면 값이 바뀌지 않는다', async (key) => {
        for (const value of ['src/index.ts', '/docs/readme.md']) {
            exec.mockClear();
            await executeToolSecurely(exec, 'repo::read', { [key]: value }, ctx, { pathArgsAsIs: async () => true });
            expect(exec).toHaveBeenCalledWith('repo::read', { [key]: value }, ctx, { pathArgsAsIs: true });
        }
        expect(resolve).not.toHaveBeenCalled();
    });

    it.each<[string, (() => Promise<boolean>) | undefined]>([
        ['묻는 함수가 없으면', undefined],
        ['아니라고 답하면', async () => false],
        ['확인이 실패하면', async () => { throw new Error('확인 실패'); }],
        ['답이 참이 아닌 값이면', async () => undefined as unknown as boolean],
    ])('%s 사용자 폴더 기준으로 바꾸고 밖은 실행하지 않는다', async (_label, pathArgsAsIs) => {
        for (const key of KEYS) {
            exec.mockClear();
            await executeToolSecurely(exec, 'repo::read', { [key]: 'a.txt' }, ctx, { pathArgsAsIs });
            expect(exec.mock.calls).toEqual([['repo::read', { [key]: '/sandbox/a.txt' }, ctx]]);

            exec.mockClear();
            const out = await executeToolSecurely(exec, 'repo::read', { [key]: '/docs/a.txt' }, ctx, { pathArgsAsIs });
            expect(out).toMatchObject({ isError: true, denial: { kind: 'args' } });
            expect(textOf(out)).toContain(`차단된 경로 인자: ${key}`);
            expect(exec).not.toHaveBeenCalled();
        }
    });

    it.each<[string, Record<string, unknown>, string]>([
        ['민감 파일 이름', { path: '.env' }, '[sensitive-path]'],
        ['셸 글자', { path: 'a.txt', command: 'a && b' }, '[shell]'],
        ['중첩 인자', { path: 'a.txt', opts: { command: 'a && b' } }, '[shell]'],
    ])('그대로 넘기는 호출도 다른 인자 검사는 받는다 — %s', async (_label, args, reason) => {
        const r = await executeToolSecurely(exec, 'repo::read', args, ctx, { deepArgScan: true, pathArgsAsIs: async () => true });
        expect(r.isError).toBe(true);
        expect(textOf(r)).toContain(reason);
        expect(exec).not.toHaveBeenCalled();
    });

    it.each<[string, Record<string, unknown>, string]>([
        ['최상위', { path: 'a.txt', command: 'a && b' }, 'command'],
        ['중첩', { path: 'a.txt', opts: { command: 'a && b' } }, 'opts.command'],
        ['경로 이름 아래의 객체', { path: { command: 'a && b' }, file: 'a.txt' }, 'path.command'],
    ])('경로가 아닌 인자로 막힐 호출이면 도는 곳을 묻지 않는다 — %s', async (_label, args, key) => {
        const ask = jest.fn(async () => true);
        const r = await executeToolSecurely(exec, 'repo::read', args, ctx, { deepArgScan: true, pathArgsAsIs: ask });
        expect(textOf(r)).toContain(`차단된 도구 인자: ${key}`);
        expect(ask).not.toHaveBeenCalled();
        expect(exec).not.toHaveBeenCalled();
    });

    it('경로 값은 실제로 넘길 값으로 검사한다', async () => {
        // 사용자 폴더 기준으로 풀면 민감 파일이 아닌 값 — 바꿔서 넘기면 통과, 그대로 넘기면 막는다
        const args = { path: '.ssh/../a.txt' };
        resolve.mockImplementation(() => '/sandbox/a.txt');
        await executeToolSecurely(exec, 'repo::read', args, ctx);
        expect(exec.mock.calls).toEqual([['repo::read', { path: '/sandbox/a.txt' }, ctx]]);
        exec.mockClear();
        const r = await executeToolSecurely(exec, 'repo::read', args, ctx, { pathArgsAsIs: async () => true });
        expect(textOf(r)).toContain('[sensitive-path]');
        expect(exec).not.toHaveBeenCalled();
    });

    it('경로 인자가 없으면 묻지 않는다', async () => {
        const ask = jest.fn(async () => true);
        await executeToolSecurely(exec, 'repo::read', { query: 'x', path: 3 }, ctx, { pathArgsAsIs: ask });
        expect(ask).not.toHaveBeenCalled();
        expect(exec.mock.calls).toEqual([['repo::read', { query: 'x', path: 3 }, ctx]]);
    });
});
