/**
 * 공유 브라우저 이전 판의 흔적 치우기 — 작업 폴더를 붙인 옛 브라우저 컨테이너와 작업 폴더에 남은 로그인 상태·화면 파일.
 *
 * 배포 전에 시작한 작업을 이어 갈 때 에이전트의 셸이 사용자의 쿠키를 읽지 못하게, 메인 컨테이너를 만들기 전(과 작업 공간을
 * 복원한 뒤)에 지운다. 옛 컨테이너는 끝나면서 로그인 상태를 작업 폴더에 다시 쓰므로, 사라진 것을 확인한 뒤에 파일을 지운다.
 * 지우지 못하면 던진다 — 호출부는 도구를 실행하지 않는다.
 *
 * @module services/task-sandbox/browser-legacy-cleanup
 */
import { lstat, unlink } from 'fs/promises';
import { join } from 'path';
import { getTaskSandboxConfig, type TaskSandboxConfig } from '../../config/task-sandbox';
import { stopBrowserDaemon, type BrowserDaemonDeps } from './browser-daemon-client';

/** 이전 판이 작업 폴더에 쓰던 파일 — 로그인 상태, 브라우저 화면, 넘겨받기 스크립트(쓰는 중이던 .tmp 포함) */
const LEGACY_FILES = ['.browser-state.json', '.live-frame.jpg', '.live-frame.json', '.omk-browser-session.mjs']
    .flatMap((name) => [name, `${name}.tmp`]);

export async function removeLegacyBrowserFiles(hostWorkdir: string): Promise<void> {
    for (const name of LEGACY_FILES) {
        const path = join(hostWorkdir, name);
        try {
            // 같은 이름의 폴더는 이전 판이 쓴 것이 아니다
            if (!(await lstat(path)).isDirectory()) await unlink(path);
        } catch (e) {
            if ((e as NodeJS.ErrnoException).code !== 'ENOENT') throw new Error(`이전 판 브라우저 파일을 지우지 못했습니다: ${name}`);
        }
    }
}

export async function clearLegacyBrowser(
    taskId: string, hostWorkdir: string, cfg: TaskSandboxConfig = getTaskSandboxConfig(), deps: BrowserDaemonDeps = {},
): Promise<void> {
    let legacy = false;
    const gone = await stopBrowserDaemon(taskId, cfg, deps, async (found) => {
        legacy = found.state === 'present' && found.legacy && !found.foreign;
        return legacy;
    });
    if (legacy && !gone) throw new Error('이전 판 브라우저 컨테이너를 내리지 못했습니다');
    await removeLegacyBrowserFiles(hostWorkdir);
}
