/**
 * 일회성 컨테이너 정리 — 시간 초과로 CLI 를 죽이면 이름으로 컨테이너를 지우고 그 뒤에 동시 실행 자리를 푼다.
 * 서버가 먼저 죽어 남은 것은 라벨의 기한으로 고른다. docker 는 호출을 적는 가짜 실행 파일로 대신한다.
 */
import { execFileSync } from 'child_process';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

const mockExec = { enabled: true, dockerPath: '', timeoutMs: 300, maxConcurrent: 1, outputMaxBytes: 1000, image: 'img', memory: '1m', cpus: '1', pidsLimit: 1, user: '1:1' };
const mockExport = { enabled: true, dockerPath: '', timeoutMs: 300, maxConcurrent: 1, outputMaxBytes: 1000, inputMaxBytes: 1000, xlsxMaxRows: 10, image: 'img', memory: '1m', cpus: '1', pidsLimit: 1, user: '1:1', tmpfsSize: '1m' };
jest.mock('../../config/artifact-exec', () => ({ ARTIFACT_EXEC: mockExec, ARTIFACT_EXEC_RUNTIMES: { python: 'python3' } }));
jest.mock('../../config/artifact-export', () => ({ ARTIFACT_EXPORT: mockExport }));
jest.mock('../../utils/docker-path', () => ({ resolveDocker: (p: string) => p || null }));

import { executeArtifactCode } from '../artifact-exec-service';
import { exportArtifactPdf } from '../report/artifact-export-service';
import { restoreWorkspaceSnapshot } from '../task-sandbox/snapshot-restore';
import { getTaskSandboxConfig } from '../../config/task-sandbox';
import { ONE_SHOT_CONTAINER } from '../../config/one-shot-container';
import { oneShotContainer, reapExpiredOneShotContainers, removeOneShotContainer, sweepOneShotContainers } from '../one-shot-container';

let dir: string;
let docker: string;
/** 가짜 docker 가 적은 호출 — 'run <이름>' · 'rm <대상>' · 'rm-done <대상>' · 'ps' */
const calls = () => fs.readFileSync(path.join(dir, 'log'), 'utf8').split('\n').filter(Boolean);
const names = (verb: string) => calls().filter((l) => l.startsWith(`${verb} `)).map((l) => l.split(' ')[1]);

function fakeDocker(run: string, rm = 'sleep 0.3; echo "$3"'): void {
    const log = `"${dir}/log"`;
    fs.writeFileSync(docker, `#!/bin/sh
case "$1" in
run) for a in "$@"; do [ "$prev" = --name ] && echo "run $a" >> ${log}; prev="$a"; done; ${run} ;;
rm) echo "rm $3" >> ${log}; ${rm}; echo "rm-done $3" >> ${log} ;;
ps) echo "ps $*" >> ${log}; cat "${dir}/ps" ;;
esac
`, { mode: 0o755 });
    // macOS 는 새 실행 파일의 첫 실행을 검사하느라 수백 ms 를 쓴다 — 미리 한 번 돌려, 시간 제한(300ms)이 호출을 적기 전에 끊지 않게 한다.
    execFileSync(docker);
}

beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'one-shot-'));
    docker = path.join(dir, 'docker');
    fs.writeFileSync(path.join(dir, 'log'), '');
    fs.writeFileSync(path.join(dir, 'ps'), '');
    mockExec.dockerPath = mockExport.dockerPath = docker;
    mockExec.enabled = mockExport.enabled = true;
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

describe('시간 초과 뒤 정리', () => {
    it('코드 실행: 띄운 이름 그대로 지우고, 다 지운 뒤에 자리를 푼다', async () => {
        fakeDocker('exec sleep 30');
        const first = executeArtifactCode('python', 'while True: pass');
        while (names('rm').length === 0) await new Promise((r) => setTimeout(r, 20));
        // CLI 는 죽었지만 컨테이너를 지우는 중 — 아직 자리를 차지한다
        await expect(executeArtifactCode('python', '1')).rejects.toMatchObject({ code: 'TOO_MANY_CONCURRENT' });
        await expect(first).resolves.toMatchObject({ timedOut: true });
        expect(names('rm-done')).toEqual(names('run'));

        fakeDocker('exit 0');
        await expect(executeArtifactCode('python', '1')).resolves.toMatchObject({ timedOut: false, exitCode: 0 });
    });

    it('내보내기: 시간 초과 오류를 내기 전에 컨테이너를 지운다', async () => {
        fakeDocker('exec sleep 30');
        await expect(exportArtifactPdf('<p>x</p>')).rejects.toMatchObject({ code: 'EXPORT_TIMEOUT' });
        expect(names('run')).toHaveLength(1);
        expect(names('rm-done')).toEqual(names('run'));
    });

    it('스냅숏 복원: 빈 작업 공간으로 진행하기 전에 컨테이너를 지운다', async () => {
        fakeDocker('exec sleep 30');
        const src = path.join(dir, 'src');
        fs.mkdirSync(path.join(src, '.git'), { recursive: true });
        const cfg = { ...getTaskSandboxConfig(), dockerPath: docker, execTimeoutMs: 300 };
        await expect(restoreWorkspaceSnapshot(src, path.join(dir, 'dst'), 'refs/omk/turn-1', cfg)).resolves.toBe(false);
        expect(names('rm-done')).toEqual(names('run'));
    });

    it('정상으로 끝난 실행은 지우기를 부르지 않는다(--rm 이 치운다)', async () => {
        fakeDocker('exit 3');
        await expect(executeArtifactCode('python', '1')).resolves.toMatchObject({ exitCode: 3 });
        expect(names('rm')).toEqual([]);
    });

    it('아직 만들어지지 않은 컨테이너는 한 번 더 지워 본다', async () => {
        fakeDocker('exit 0', `[ -f "${dir}/seen" ] && echo "$3" || { touch "${dir}/seen"; echo "Error: No such container: $3" >&2; }`);
        await removeOneShotContainer(docker, 'omk-oneshot-exec-x');
        expect(names('rm')).toEqual(['omk-oneshot-exec-x', 'omk-oneshot-exec-x']);
    });
});

describe('기한이 지난 것 정리(부팅·주기)', () => {
    it('라벨로만 고르고, 기한이 지난 것만 지운다 — 기한 전·기한을 못 읽는 것은 둔다', async () => {
        fakeDocker('exit 0');
        fs.writeFileSync(path.join(dir, 'ps'), ['aaa 1000', 'bbb 9000', 'ccc ', 'ddd <no', 'eee 4999'].join('\n'));
        await expect(reapExpiredOneShotContainers(docker, 5000)).resolves.toBe(2);
        expect(names('rm')).toEqual(['aaa', 'eee']);
        expect(calls()[0]).toContain(`--filter label=${ONE_SHOT_CONTAINER.ROLE_LABEL}`);
        expect(calls()[0]).not.toMatch(/ancestor|name=/);
    });

    it('라벨의 기한은 실행 시간 제한보다 뒤다 — 다른 서버가 돌리는 중인 것을 지우지 않는다', () => {
        const before = Date.now();
        const { name, args } = oneShotContainer('exec', 10_000);
        const deadline = Number(args[args.length - 1].split('=')[1]);
        expect(deadline).toBeGreaterThan(before + 10_000);
        expect(args.slice(0, 4)).toEqual(['--name', name, '--label', ONE_SHOT_CONTAINER.ROLE_LABEL]);
        expect(oneShotContainer('exec', 1).name).not.toBe(name);
    });

    it('docker 가 응답하지 않아도 던지지 않고, 쓰는 기능이 모두 꺼져 있으면 부르지 않는다', async () => {
        fs.writeFileSync(docker, '#!/bin/sh\nexit 1\n', { mode: 0o755 });
        await expect(sweepOneShotContainers()).resolves.toBe(0);
        fakeDocker('exit 0');
        mockExec.enabled = mockExport.enabled = false;
        await expect(sweepOneShotContainers()).resolves.toBe(0);
        expect(calls()).toEqual([]);
    });
});
