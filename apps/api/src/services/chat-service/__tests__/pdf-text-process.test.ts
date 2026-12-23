/**
 * PDF 추출 프로세스 — 시간 초과 때 JVM 까지 끝나는지, 정상·실패가 그대로 전해지는지.
 * `java` 는 PATH 앞에 둔 가짜 실행 파일로 대신한다(실제 라이브러리가 그것을 띄운다).
 */
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { extractPdfMarkdown } from '../pdf-text-process';

const prevPath = process.env.PATH;
const prevTmp = process.env.TMPDIR;
let dir: string;

function fakeJava(body: string): void {
    fs.writeFileSync(path.join(dir, 'java'), `#!/bin/sh\necho $$ > "${dir}/pid"\n${body}\n`, { mode: 0o755 });
}
const alive = (pid: number): boolean => { try { process.kill(pid, 0); return true; } catch { return false; } };

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pdf-proc-'));
    process.env.PATH = `${dir}:${prevPath}`;
    fs.mkdirSync(path.join(dir, 'tmp'));
    process.env.TMPDIR = path.join(dir, 'tmp');
});
afterEach(() => {
    process.env.PATH = prevPath;
    if (prevTmp === undefined) delete process.env.TMPDIR; else process.env.TMPDIR = prevTmp;
    fs.rmSync(dir, { recursive: true, force: true });
});

it('시간을 넘기면 띄운 java 까지 죽이고, 임시 파일을 남기지 않는다', async () => {
    fakeJava('exec sleep 60');
    await expect(extractPdfMarkdown(Buffer.from('%PDF-'), 1500)).rejects.toThrow('PDF 추출 타임아웃 (1500ms)');
    const pid = Number(fs.readFileSync(path.join(dir, 'pid'), 'utf8'));
    for (let i = 0; i < 50 && alive(pid); i++) await new Promise((r) => setTimeout(r, 20));
    expect(alive(pid)).toBe(false);
    expect(fs.readdirSync(path.join(dir, 'tmp'))).toEqual([]);
});

it('java 가 낸 글을 그대로 돌려준다(다바이트 포함)', async () => {
    fakeJava("printf '# 제목\\n본문'");
    await expect(extractPdfMarkdown(Buffer.from('%PDF-'), 20_000)).resolves.toBe('# 제목\n본문');
    expect(fs.readdirSync(path.join(dir, 'tmp'))).toEqual([]);
});

it('java 가 실패하면 그 이유로 거절한다', async () => {
    fakeJava('echo "broken pdf" >&2; exit 3');
    await expect(extractPdfMarkdown(Buffer.from('x'), 20_000)).rejects.toThrow(/broken pdf|code 3/);
});
