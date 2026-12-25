/**
 * 작업 컨테이너를 정말 지웠는지 확인한 뒤에만 작업 폴더를 지운다(보안 점검 후속) — 살아 있는 컨테이너는 폴더를 계속 바꿀 수 있다.
 */
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { getTaskSandboxConfig } from '../../../config/task-sandbox';
import { TaskSandbox } from '../sandbox';

let base: string;
beforeEach(() => { base = mkdtempSync(join(tmpdir(), 'omk-cleanup-')); });
afterEach(() => rmSync(base, { recursive: true, force: true }));

const GONE = 'echo "Error: No such object" >&2; exit 1';
/** docker 대역 — create 뒤의 `rm -f` 는 onRemove 대로, `inspect` 는 onInspect 대로 답하고, `rm` 을 부를 때마다 removes 에 한 줄 남긴다 */
async function sandbox(onRemove: string, onInspect = GONE): Promise<TaskSandbox> {
    const bin = join(base, 'docker');
    const write = (rmLine: string, inspectLine = GONE) => writeFileSync(bin, `#!/bin/sh
case "$1" in
  inspect) ${inspectLine} ;;
  rm) ${rmLine} ;;
esac
`, { mode: 0o755 });
    write('exit 0');
    const box = new TaskSandbox('t1', { ...getTaskSandboxConfig(), workspaceRoot: join(base, 'ws'), dockerPath: bin });
    await box.create();
    writeFileSync(join(box.hostWorkdir, 'out.txt'), 'x');
    write(`echo x >> '${base}/removes'; ${onRemove}`, onInspect);
    return box;
}
const removes = (): number => readFileSync(join(base, 'removes'), 'utf8').trim().split('\n').length;

it('지우지 못하면 작업 폴더를 남긴다', async () => {
    const box = await sandbox('echo "Error: container is in use" >&2; exit 1');
    await box.cleanup();
    expect(existsSync(join(box.hostWorkdir, 'out.txt'))).toBe(true);
    expect(removes()).toBe(2);
    await expect(box.exec('ls')).rejects.toThrow('샌드박스 미생성');
});

it.each([
    ['컨테이너가 아직 있으면', 'echo abc'],
    ['docker 가 답하지 않아 있는지 알 수 없으면', 'echo "Cannot connect to the Docker daemon" >&2; exit 1'],
    ['묻는 일이 시간을 넘겨 끊기면', 'kill -9 $$'],
])('아무 말 없이 끝났는데 %s 작업 폴더를 남긴다', async (_label, onInspect) => {
    const box = await sandbox('exit 0', onInspect);
    await box.cleanup();
    expect(existsSync(join(box.hostWorkdir, 'out.txt'))).toBe(true);
});

it.each([
    ['지웠으면', 'echo "$3"'],
    ['이미 없어서 아무 말 없이 끝났으면(docker 29)', 'exit 0'],
    ['이미 없으면', 'echo "Error response from daemon: No such container: $3" >&2; exit 1'],
    ['두 번째에 지웠으면', `[ $(wc -l < "$(dirname "$0")/removes") -ge 2 ] && echo "$3" || { echo "timeout" >&2; exit 1; }`],
])('%s 작업 폴더도 지운다', async (_label, onRemove) => {
    const box = await sandbox(onRemove);
    await box.cleanup();
    expect(existsSync(box.hostWorkdir)).toBe(false);
});
