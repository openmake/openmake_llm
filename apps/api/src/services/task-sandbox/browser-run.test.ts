/**
 * 부팅 회수 — 영속 샌드박스(omk-task-*)와 이전 판의 일회성 브라우저 컨테이너(omk-brun-*)를 지운다.
 * 일회성 러너는 공유 브라우저 데몬으로 바뀌었지만, 배포 직전에 돌던 러너 컨테이너가 남을 수 있어 회수는 남긴다.
 */
import { mkdtemp, writeFile, readFile, rm, chmod } from 'fs/promises';
import { tmpdir } from 'os';
import { join } from 'path';
import { reapOrphanTaskSandboxes } from './sandbox';
import { getTaskSandboxConfig } from '../../config/task-sandbox';

/** docker 대역 — 인자를 기록한다. ps 는 접두마다 다른 id 를 돌려준다. */
async function fakeDocker(dir: string, taskContainer = 't1'): Promise<{ bin: string; log: string }> {
    const bin = join(dir, 'docker'); const log = join(dir, 'docker.log');
    await writeFile(bin, [
        '#!/bin/sh',
        `printf '%s\\n' "$*" >> '${log}'`,
        'case "$*" in',
        '  "ps -aq"*name=omk-brun-*) echo b1 ;;',
        `  "ps -aq"*name=omk-task-*) echo ${taskContainer} ;;`,
        // 실제 docker 처럼 지운 것의 이름을 되돌려 준다
        '  "rm -f "*) [ "$3" = stuck ] && { echo "device busy" >&2; exit 1; }; echo "$3" ;;',
        '  *) exit 0 ;;',
        'esac',
        '',
    ].join('\n'), 'utf8');
    await chmod(bin, 0o755);
    return { bin, log };
}
const lines = async (p: string) => (await readFile(p, 'utf8').catch(() => '')).split('\n').filter(Boolean);

describe('부팅 회수', () => {
    it('영속 샌드박스와 이전 판의 일회성 브라우저 컨테이너를 모두 지운다', async () => {
        const base = await mkdtemp(join(tmpdir(), 'omk-reap-'));
        try {
            const { bin, log } = await fakeDocker(base);
            expect(await reapOrphanTaskSandboxes({ ...getTaskSandboxConfig(), dockerPath: bin })).toBe(2);
            const l = await lines(log);
            expect(l).toContain('rm -f t1');
            expect(l).toContain('rm -f b1');
        } finally { await rm(base, { recursive: true, force: true }); }
    });

    it('지우지 못한 것은 지운 수에 넣지 않는다', async () => {
        const base = await mkdtemp(join(tmpdir(), 'omk-reap-'));
        try {
            const { bin } = await fakeDocker(base, 'stuck');
            expect(await reapOrphanTaskSandboxes({ ...getTaskSandboxConfig(), dockerPath: bin })).toBe(1);
        } finally { await rm(base, { recursive: true, force: true }); }
    });
});
