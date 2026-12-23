/**
 * 업로드할 파일의 사본 — 확인한 파일을 이 기기 전용 폴더에 복사해 그 사본을 Chrome 에 넘긴다(2026-12-24 보안 점검 F-5).
 *
 * Chrome 은 파일을 경로로 받아 페이지가 읽을 때(제출·`fetch`)에야 연다. 연결 폴더의 경로를 그대로 넘기면, 사용자가 허용한 뒤 폴더 안의 다른
 * 프로세스가 그 자리를 다른 파일이나 폴더 밖 심링크로 바꿔 두어 확인하지 않은 내용이 올라갔다. 사본은 연 파일(fd)에서 뜬다.
 *
 * 폴더는 `<프로필>-uploads/<무작위>/<순번>/<원래 이름>` 이다. 임시 폴더(TMPDIR)를 쓰지 않는다 — 샌드박스의 자식도 거기에 쓸 수 있다.
 * 페이지가 언제 읽을지 알 수 없어 사본은 그 작업의 탭이 닫힐 때까지 둔다. 넣지 못했으면 곧바로, 호스트가 끝나거나 Chrome 을 새로 띄울 때 모두 지운다.
 */
import * as fs from 'fs';
import * as path from 'path';
import { BROWSER_UPLOAD_MAX_FILE_BYTES, UPLOAD_FILES_CHANGED_ERROR } from '../constants';
import { isOpenedAt, openReal } from '../open-real';

const fsp = fs.promises;
/** 한 번에 읽어 옮기는 크기(bytes) */
const COPY_CHUNK_BYTES = 256 * 1024;

export class UploadStaging {
    /** 작업 키 → 그 작업이 쓰는 사본 폴더 */
    private readonly dirs = new Map<string, Set<string>>();

    constructor(readonly root: string) {}

    /** 업로드 한 번의 빈 폴더(0700). */
    async create(task: string): Promise<string> {
        await fsp.mkdir(this.root, { recursive: true, mode: 0o700 });
        const dir = await fsp.mkdtemp(path.join(this.root, 'u-'));
        this.dirs.set(task, (this.dirs.get(task) ?? new Set()).add(dir));
        return dir;
    }

    /** 넣지 못한 업로드의 사본을 지운다. */
    async remove(task: string, dir: string): Promise<void> {
        this.dirs.get(task)?.delete(dir);
        await fsp.rm(dir, { recursive: true, force: true }).catch(() => undefined);
    }

    /** 작업의 탭이 닫혔다 — 그 작업의 사본을 모두 지운다. */
    async forget(task: string): Promise<void> {
        for (const dir of this.dirs.get(task) ?? []) await this.remove(task, dir);
        this.dirs.delete(task);
    }

    /** 모두 지운다 — 동기인 것은 호스트 'exit' 훅에서도 부르기 때문이다. */
    clear(): void {
        this.dirs.clear();
        try { fs.rmSync(this.root, { recursive: true, force: true }); } catch { /* 다음 기동이 다시 지운다 */ }
    }
}

/**
 * 검사를 통과한 실경로 목록(resolveUploadFiles) → `dir` 안의 사본 목록. 사본은 0600 이고 이름과 고친 시각은 원래 파일과 같다(페이지가 본다).
 * 그 자리의 파일이 바뀌었으면(심링크·없음·다른 종류) 던진다.
 */
export async function copyUploads(dir: string, reals: readonly string[]): Promise<string[]> {
    const out: string[] = [];
    for (const [i, real] of reals.entries()) {
        const sub = path.join(dir, String(i)); // 이름이 같은 파일끼리 겹치지 않게
        await fsp.mkdir(sub, { mode: 0o700 });
        const copy = path.join(sub, path.basename(real));
        await copyOne(real, copy);
        out.push(copy);
    }
    return out;
}

async function copyOne(real: string, copy: string): Promise<void> {
    const src = await openReal(real, fs.constants.O_RDONLY | (fs.constants.O_NONBLOCK ?? 0)).catch((e: NodeJS.ErrnoException) => {
        throw ['ELOOP', 'ENOENT', 'ENOTDIR'].includes(e.code ?? '') ? new Error(UPLOAD_FILES_CHANGED_ERROR) : e;
    });
    try {
        const st = await src.stat();
        if (!st.isFile() || !(await isOpenedAt(src, real))) throw new Error(UPLOAD_FILES_CHANGED_ERROR);
        const dst = await fsp.open(copy, 'wx', 0o600);
        try {
            const buf = Buffer.allocUnsafe(COPY_CHUNK_BYTES);
            let total = 0;
            for (;;) { // 크기는 읽으면서 센다 — 확인한 뒤에도 커질 수 있다
                const { bytesRead } = await src.read(buf, 0, buf.length, null);
                if (bytesRead === 0) break;
                total += bytesRead;
                if (total > BROWSER_UPLOAD_MAX_FILE_BYTES) throw new Error(`파일이 너무 큽니다(${BROWSER_UPLOAD_MAX_FILE_BYTES}b 초과): ${path.basename(real)}`);
                await dst.writeFile(buf.subarray(0, bytesRead));
            }
            await dst.utimes(st.atime, st.mtime);
        } finally { await dst.close(); }
    } finally { await src.close(); }
}
