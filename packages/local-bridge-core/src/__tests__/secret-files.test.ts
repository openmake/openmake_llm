/**
 * 자격증명 파일의 내용이 서버로 가지 않는다 — 2026-12-23 보안 점검 B-5.
 * 종전에는 code_nav 만 걸러, read·list·diff 로는 `.env` 가 그대로 나갔다. 사용자가 확인한 exec(`cat .env`)는 대상이 아니다.
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { execFileSync } from 'child_process';
import { isReadRestricted } from '../code-nav';
import { BridgeCore } from '../core';
import { excludePathspec, omittedSections, secretDiffPaths } from '../worktree-diff';
import type { BridgeMsg, BridgeResult } from '../types';

const SECRET = 'TOP-SECRET-VALUE';
const TASK = 'secretf1-1111-2222-3333-444455556666';
let root = '';
beforeEach(() => { root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'omk-secret-files-'))); });
afterEach(() => { fs.rmSync(root, { recursive: true, force: true }); });

const put = (rel: string, text = SECRET): void => { const p = path.join(root, rel); fs.mkdirSync(path.dirname(p), { recursive: true }); fs.writeFileSync(p, text); };
const git = (...a: string[]): void => { execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=name@example.com', ...a], { cwd: root, stdio: 'ignore' }); };
function run(m: BridgeMsg): Promise<BridgeResult> {
    const core = new BridgeCore({ folder: root, confirm: async () => 'yes', sandboxProfileDir: '' });
    core.prepare();
    return new Promise((resolve, reject) => { core.handleExec(m, resolve).catch(reject); });
}

describe('isReadRestricted', () => {
    it.each(['.env', '.ENV', '.env.local', 'server.pem', 'id_rsa', '.npmrc', 'credentials.json'])('%s — 막는다', (n) => expect(isReadRestricted(n)).toBe(true));
    it.each(['.env.example', '.env.sample', '.ENV.template', '.env.dist', 'env.ts', 'a.txt'])('%s — 통과', (n) => expect(isReadRestricted(n)).toBe(false));
});

describe('read', () => {
    it('자격증명 파일은 이유를 붙여 거절하고, 본보기 파일은 읽는다', async () => {
        put('.env'); put('sub/server.KEY'); put('.env.example', 'KEY=');
        await expect(run({ kind: 'read', path: '.env' })).rejects.toThrow('자격증명 파일로 보여 읽지 않습니다(내용이 필요하면 사용자에게 물어보세요): .env');
        await expect(run({ kind: 'read', path: 'sub/server.KEY' })).rejects.toThrow('자격증명 파일로 보여');
        expect(await run({ kind: 'read', path: '.env.example' })).toEqual({ ok: true, content: 'KEY=' });
    });
    it('다른 이름의 심링크로도 읽지 못한다', async () => {
        put('.env');
        fs.symlinkSync('.env', path.join(root, 'notes.txt'));
        await expect(run({ kind: 'read', path: 'notes.txt' })).rejects.toThrow('자격증명 파일로 보여');
    });
    it('사용자가 확인한 exec 는 대상이 아니다', async () => {
        put('.env');
        expect(await run({ kind: 'exec', command: 'cat .env' })).toMatchObject({ ok: true, stdout: SECRET });
    }, 30000);
});

describe('list·listAll', () => {
    it('자격증명 이름은 빼고 수를 알린다(code_nav 와 같은 규칙)', async () => {
        put('.env'); put('.env.example'); put('a.txt'); put('sub/id_rsa'); put('sub/b.txt'); put('sub/c.pem');
        const l = await run({ kind: 'list', path: '.' });
        expect({ ...l, entries: l.entries?.sort() }).toEqual({ ok: true, entries: ['.env.example', 'a.txt', 'sub/'], skipped: 1 });
        const all = await run({ kind: 'listAll' });
        expect({ ...all, entries: all.entries?.sort() }).toEqual({ ok: true, entries: ['.env.example', 'a.txt', path.join('sub', 'b.txt')], skipped: 3 });
    });
    it('뺀 것이 없으면 필드를 싣지 않는다', async () => {
        put('a.txt');
        expect(await run({ kind: 'list', path: '.' })).toEqual({ ok: true, entries: ['a.txt'] });
        expect(await run({ kind: 'listAll' })).toEqual({ ok: true, entries: ['a.txt'] });
    });
});

describe('worktree diff', () => {
    it('고치거나 새로 만든 자격증명 파일은 이름과 "내용 생략"만 싣는다', async () => {
        put('a.txt', 'one\n'); put('config/.env', 'OLD-SECRET\n'); put('id_rsa', 'KEY-BODY\n'.repeat(20));
        git('init', '-q', '-b', 'main'); git('add', '-A'); git('commit', '-qm', 'i');
        const added = await run({ kind: 'worktree', op: 'add', taskId: TASK });
        expect(added.ok).toBe(true);
        const wt = (p: string): string => path.join(root, added.worktreeRel!, p);
        fs.writeFileSync(wt('a.txt'), 'two\n');
        fs.writeFileSync(wt('config/.env'), `${SECRET}\n`);
        fs.writeFileSync(wt('new.pem'), `${SECRET}\n`);
        fs.writeFileSync(wt('.env.example'), 'KEY=\n');
        fs.renameSync(wt('id_rsa'), wt('plain.txt')); // 이름을 바꿔도 내용이 나가지 않는다
        fs.appendFileSync(wt('plain.txt'), 'more\n');
        const r = await run({ kind: 'worktree', op: 'diff', taskId: TASK });
        expect(r.ok).toBe(true);
        expect(r.stdout).toContain('+two');
        expect(r.stdout).toContain('+KEY=');
        expect(r.stdout).not.toMatch(/SECRET|KEY-BODY/);
        for (const p of ['config/.env', 'new.pem', 'id_rsa', 'plain.txt']) expect(r.stdout).toContain(`diff --git a/${p} b/${p}\n# 내용 생략 — 자격증명 파일\n`);
    }, 30000);

    it('자격증명 파일이 없으면 git 이 낸 글 그대로다', () => expect([excludePathspec([]), omittedSections([])]).toEqual([[], '']));
    it('secretDiffPaths — 이름 바꾸기는 한쪽만 걸려도 둘 다 뺀다', () => {
        expect(secretDiffPaths('M\0a.txt\0R090\0.env\0b.txt\0A\0k/x.pem\0')).toEqual(['.env', 'b.txt', 'k/x.pem']);
        expect(secretDiffPaths('')).toEqual([]);
    });
    it('이름의 줄바꿈이 diff 줄로 새지 않는다', () => expect(omittedSections(['a\n+x/.env'])).toBe('diff --git a/a\\n+x/.env b/a\\n+x/.env\n# 내용 생략 — 자격증명 파일\n'));
});
