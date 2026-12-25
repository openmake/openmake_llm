/** 코드 에이전트의 도구 — 원본과 같은 것을 거절하고 같은 모양으로 답하는지. 임시 폴더에서 돌린다. */
import type { CodeToolArgs, CodeToolName } from '../code-agent-contract';
import { applyEdit, callCodeTool, contentOf, filesIn, readWindow } from '../code-agent-tools';
import { localWorkspace, type LocalWorkspace } from './helpers/local-workspace';

let ws: LocalWorkspace;
beforeEach(async () => {
    ws = localWorkspace();
    await ws.create();
    for (const [name, content] of [['src/a.py', 'x = 1\ny = 2\n'], ['src/b.ts', 'export const b = 1;\n'], ['.env', 'KEY=v\n'], ['.env.example', 'KEY=\n'], ['node_modules/p/i.js', 'x\n']]) await ws.writeFile(name, content);
});
afterEach(() => ws.cleanup());
const call = (tool: CodeToolName, args: CodeToolArgs = {}) => callCodeTool(ws, tool, args);

test.each([['read', '../out'], ['read', '/etc/hosts'], ['write', 'a/../../out'], ['read', '.env'], ['delete', '.git/config'], ['edit', 'src/../.env'], ['read', '.env.example']] as const)('%s %s 는 거절한다', async (tool, path) => {
    const r = await call(tool, { path, content: 'x', old: 'KEY', new: 'k' });
    expect(r).toEqual({ ok: false, text: expect.stringMatching(/거부|자격증명/) });
    expect(await contentOf(ws, '.env')).toBe('KEY=v\n');
});

test('목록과 찾기는 자격증명 파일을 건너뛰었다고 알리고 내용을 내지 않는다. 본보기는 목록에 이름만 보인다', async () => {
    expect((await call('list')).text.split('\n')).toEqual(['(자격증명 파일 1개 건너뜀)', '.env.example', 'node_modules/', 'src/']);
    const found = await call('code_nav', { op: 'grep', pattern: 'KEY|x' });
    expect(found.text).toContain('src/a.py:1:x = 1');
    expect(found.text).not.toMatch(/KEY=v|node_modules/);
    expect((await call('code_nav', { op: 'files', path: 'src' })).text).toBe('src/a.py (2줄)\nsrc/b.ts (1줄)');
    expect((await call('code_nav', { op: 'grep', pattern: 'b', glob: '*.py' })).text).toBe('(자격증명 파일 2개 건너뜀)\n(결과 없음)');
    expect(await call('code_nav', { op: 'grep', pattern: '(' })).toMatchObject({ ok: false, text: expect.stringMatching(/^정규식이 올바르지 않습니다: /) });
    expect(await call('code_nav', { op: 'grep', pattern: 'x'.repeat(501) })).toEqual({ ok: false, text: 'pattern 이 너무 깁니다 (500자 이하)' });
    expect((await filesIn(ws)).includes('node_modules/p/i.js')).toBe(false);
});

test('찾기의 상한 — 파일마다 20줄, 전체는 maxResults, 긴 줄은 줄이고, CRLF 의 \\r 은 내지 않는다', async () => {
    await ws.writeFile('src/many.txt', 'hit\n'.repeat(25));
    await ws.writeFile('src/long.txt', `${'긴'.repeat(310)}\r\n짧은 줄\r\n`);
    const grep = async (args: CodeToolArgs) => (await call('code_nav', { op: 'grep', path: 'src', ...args })).text.split('\n');
    const many = await grep({ pattern: 'HIT', ignoreCase: true });
    expect([many[0], many.length, many.at(-1)]).toEqual(['(상한에 걸려 일부만 나옴)', 21, 'src/many.txt:20:hit']);
    expect(await grep({ pattern: 'hit', maxResults: 2 })).toEqual(['(상한에 걸려 일부만 나옴)', 'src/many.txt:1:hit', 'src/many.txt:2:hit']);
    expect(await grep({ pattern: '긴|줄', glob: 'long.*' })).toEqual([`src/long.txt:1:${'긴'.repeat(300)}…`, 'src/long.txt:2:짧은 줄']);
    expect(await grep({ pattern: 'x', glob: 'src/**' })).toEqual(['src/a.py:1:x = 1', 'src/b.ts:1:export const b = 1;']);
});

test('되짚기가 끝나지 않는 무늬도 시간이 되면 멈추고, 그때까지 찾은 것을 낸다', async () => {
    await ws.writeFile('src/c.txt', `aaa\n${'a'.repeat(60)}b\n`);
    const hasty = { ...ws, exec: (command: string) => ws.exec(command.replace('"timeoutMs":15000', '"timeoutMs":300')) };
    const started = Date.now();
    const r = await callCodeTool(hasty, 'code_nav', { op: 'grep', pattern: '^(a+)+$', path: 'src' });
    expect(r).toEqual({ ok: true, text: '(상한에 걸려 일부만 나옴)\nsrc/c.txt:1:aaa' });
    expect(Date.now() - started).toBeLessThan(5_000);
});

test('실패를 알리는 글에 호스트의 경로와 다른 에이전트의 도구 이름이 없다', async () => {
    const r = await call('write', { path: 'src/a.py/x.txt', content: '' });
    expect(r.ok).toBe(false);
    expect(r.text).toContain('src/a.py/x.txt');
    expect(r.text).not.toContain(ws.root.split('/')[1]);
    class WorkspacePathEscapeError extends Error {}
    const escaping = { ...ws, writeFile: async () => { throw new WorkspacePathEscapeError('workspace 경로 탈출 차단: /srv/box/t1'); } };
    expect((await callCodeTool(escaping, 'write', { path: 'n.txt', content: '' })).text).toBe('workspace 경로 탈출 차단: n.txt');
    const full = { ...ws, exec: async () => ({ stdout: '', stderr: '불필요한 파일을 삭제(file_ops delete)한 후 다시 시도하세요.', exitCode: -1, truncated: false, timedOut: false, durationMs: 0 }) };
    expect((await callCodeTool(full, 'exec', { command: 'ls' })).text).toContain('삭제(delete)한 후');
});

test('고치기는 정확히 한 곳일 때만 한다', () => {
    expect(applyEdit('a b a', { old: 'b', new: 'c' })).toBe('a c a');
    expect(() => applyEdit('a b a', { old: 'a', new: 'c' })).toThrow(/2곳/);
    expect(applyEdit('a b a', { old: 'a', new: 'c', replace_all: true })).toBe('c b c');
    expect(() => applyEdit('a', { old: 'z', new: 'c' })).toThrow(/찾지 못했습니다/);
    expect(() => applyEdit('a\r\nb\r\n', { old: 'a\nb', new: 'c' })).toThrow(/줄바꿈/);
    expect(() => applyEdit('a', { old: 'a', new: 'a' })).toThrow(/같습니다/);
    // 바꿀 글의 $ 는 글자 그대로다
    expect(applyEdit('a', { old: 'a', new: '$&$1' })).toBe('$&$1');
});

test('긴 파일은 나눠 주고, 안내한 자리로 이어 읽으면 빠지거나 겹치는 줄이 없다', () => {
    const content = Array.from({ length: 9_000 }, (_, i) => `줄 ${i} ${'가'.repeat(10)}\n`).join('');
    let whole = '';
    let offset: number | undefined = 1;
    for (let reads = 0; offset !== undefined && reads < 20; reads++) {
        const part = readWindow(content, { offset });
        expect(Buffer.byteLength(part)).toBeLessThanOrEqual(64 * 1024);
        const more: RegExpMatchArray | null = part.match(/\n?…\(전체 .*offset=(\d+)\)$/);
        whole += more ? part.slice(0, part.lastIndexOf('…(전체')) : part;
        offset = more ? Number(more[1]) : undefined;
    }
    expect(whole).toBe(content);
    expect(readWindow('a\nb\n', { line_numbers: true, offset: 2 })).toBe('2\tb\n');
    expect(() => readWindow('a\n', { offset: 5 })).toThrow(/1줄까지/);
    expect(() => readWindow('a\n', { limit: 0 })).toThrow(/1 이상/);
});

test('쓰고 고치고 지우고 돌린 결과를 알린다', async () => {
    expect((await call('write', { path: 'new/c.txt', content: 'hi\n' })).text).toBe('새로 만들었습니다(3 bytes): new/c.txt');
    expect((await call('edit', { path: 'src/a.py', old: 'y = 2', new: 'y = 3\nz = 4' })).text).toBe('고쳤습니다(+2 -1): src/a.py');
    expect((await call('delete', { path: 'new/c.txt' })).ok).toBe(true);
    expect(await call('delete', { path: 'new/c.txt' })).toEqual({ ok: false, text: '파일이 없습니다: new/c.txt' });
    expect(await call('exec', { command: 'cat src/a.py; echo bad >&2; exit 3' })).toEqual({ ok: false, text: '종료 코드: 3\n--- stdout ---\nx = 1\ny = 3\nz = 4\n\n--- stderr ---\nbad\n' });
    expect((await call('diagnostics', { path: 'src/a.py' })).text).toBe('py_compile: 0건');
    await call('write', { path: 'src/bad.py', content: 'def f(:\n' });
    expect((await call('diagnostics', { path: 'src/bad.py' })).text).toMatch(/^py_compile: 1건\nsrc\/bad\.py:1:/);
});

test('출력이 길면 가운데를 빼고 끝을 남긴다', async () => {
    const { text } = await call('exec', { command: 'for i in $(seq 1 20000); do echo "line $i"; done; echo LAST' });
    expect(Buffer.byteLength(text)).toBeLessThan(40 * 1024);
    expect(text).toMatch(/line 1\n[\s\S]*가운데 \d+ bytes 를 뺌[\s\S]*LAST\n$/);
});

test('모델이 고칠 수 있는 실패만 돌려준다 — 작업 폴더의 장애는 던진다', async () => {
    const down = { ...ws, exec: async () => { throw new Error('컨테이너가 없다'); } };
    await expect(callCodeTool(down, 'exec', { command: 'ls' })).rejects.toThrow('컨테이너가 없다');
});
