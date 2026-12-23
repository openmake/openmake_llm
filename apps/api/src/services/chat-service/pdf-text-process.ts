/**
 * PDF → markdown(opendataloader-pdf)을 따로 뗀 프로세스 그룹에서 돌린다 — 시간 초과 때 JVM 까지 실제로 끝낸다.
 *
 * 라이브러리는 `java` 를 스스로 띄우고 핸들도 중단 신호도 주지 않는다. 그 Promise 에 시간 제한만 걸면 응답은 돌아가도 JVM 이 남아,
 * 오래 걸리는 PDF 를 거듭 올리면 CPU·메모리가 쌓인다. 그래서 라이브러리 호출을 새 프로세스 그룹의 node 로 감싸고 그룹째 죽인다.
 * 감싸는 스크립트는 `node -e` 로 넘긴다 — 빌드 산출물(dist)에 따로 복사할 파일이 없다.
 *
 * @module services/chat-service/pdf-text-process
 */
import { spawn } from 'child_process';
import * as fs from 'fs/promises';
import * as os from 'os';
import * as path from 'path';

/** argv: 라이브러리 진입 파일, PDF 경로. 텍스트는 stdout, 실패 이유는 stderr. */
const CONVERT_SCRIPT = `
const [, lib, pdf] = process.argv;
require(lib).convert(pdf, { format: 'markdown', toStdout: true, quiet: true }).then(
    (text) => { process.stdout.write(typeof text === 'string' ? text : ''); },
    (e) => { process.stderr.write(String((e && e.message) || e)); process.exitCode = 1; },
);
`;

/** 오류에 싣는 stderr 글자 수 */
const ERROR_DETAIL_CHARS = 500;

/** 그룹째 죽인다 — node 만 죽이면 그것이 띄운 java 가 남는다. */
function killGroup(pid: number | undefined): void {
    if (pid === undefined) return;
    try { process.kill(-pid, 'SIGKILL'); } catch { /* 이미 끝났다 */ }
}

function runConvert(pdf: string, dir: string, timeoutMs: number): Promise<string> {
    return new Promise<string>((resolve, reject) => {
        // 임시 폴더를 이 실행 것으로 바꾼다 — 라이브러리·JVM 이 만든 임시 파일도 끝나면 함께 지워진다
        const child = spawn(process.execPath, ['-e', CONVERT_SCRIPT, require.resolve('@opendataloader/pdf'), pdf], {
            detached: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, TMPDIR: dir },
        });
        const out: Buffer[] = [];
        const err: Buffer[] = [];
        let timedOut = false;
        const timer = setTimeout(() => { timedOut = true; killGroup(child.pid); }, timeoutMs);
        child.stdout.on('data', (b: Buffer) => out.push(b));
        child.stderr.on('data', (b: Buffer) => err.push(b));
        child.on('error', (e) => { clearTimeout(timer); reject(e); });
        child.on('close', (code) => {
            clearTimeout(timer);
            if (timedOut) return reject(new Error(`PDF 추출 타임아웃 (${timeoutMs}ms)`));
            if (code !== 0) return reject(new Error(Buffer.concat(err).toString('utf8').trim().slice(0, ERROR_DETAIL_CHARS) || `PDF 추출 실패 (exit ${code})`));
            resolve(Buffer.concat(out).toString('utf8'));
        });
    });
}

/** PDF 본문을 markdown 으로 뽑는다. 시간 초과면 JVM 까지 끝낸 뒤 reject 한다. */
export async function extractPdfMarkdown(buf: Buffer, timeoutMs: number): Promise<string> {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'om-pdf-'));
    try {
        const pdf = path.join(dir, 'in.pdf');
        await fs.writeFile(pdf, buf);
        return await runConvert(pdf, dir, timeoutMs);
    } finally {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }
}
