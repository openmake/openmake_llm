/** 샌드박스 점검 — 작업 폴더가 컨테이너에서 보이지 않으면 에이전트가 하나도 풀지 못하는데 연기 시험은 통과로 끝난다(docker 는 대역). */
import * as fs from 'fs';
import { tmpdir } from 'os';
import * as path from 'path';
import type { PreflightContext } from '../preflight';
import { createPreflightProbes, type ProbeOptions } from '../preflight-probes';

const KEYS = ['TASK_SANDBOX_ENABLED', 'TASK_SANDBOX_ROOT', 'TASK_SANDBOX_IMAGE', 'TASK_SANDBOX_DOCKER_PATH'] as const;
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
let base: string;
const root = (): string => path.join(base, 'ws');

/** docker 의 대역. shared 는 붙인 폴더가 컨테이너에서 보이는가 — 보이면 컨테이너가 쓴 파일이 이쪽에도 생긴다 */
function fakeDocker({ image = true, shared = true } = {}): void {
    const bin = path.join(base, 'docker');
    fs.writeFileSync(bin, `#!/bin/sh
[ "$1" = image ] && { ${image ? 'exit 0' : 'echo "No such image"; exit 1'}; }
for a in "$@"; do case "$a" in *:/probe) dir=\${a%:/probe} ;; esac; done
[ -f "$dir/in" ] || exit 1
${shared ? ': > "$dir/out"; exit 0' : 'exit 1'}
`);
    fs.chmodSync(bin, 0o755);
    process.env.TASK_SANDBOX_DOCKER_PATH = bin;
}

beforeEach(() => {
    base = fs.mkdtempSync(path.join(tmpdir(), 'omk-probe-'));
    Object.assign(process.env, { TASK_SANDBOX_ENABLED: 'true', TASK_SANDBOX_ROOT: root(), TASK_SANDBOX_IMAGE: 'img:1' });
});
afterEach(() => {
    for (const k of KEYS) if (saved[k] === undefined) delete process.env[k]; else process.env[k] = saved[k];
    fs.rmSync(base, { recursive: true, force: true });
});

const problem = () => createPreflightProbes({} as PreflightContext, { pool: null, repoRoot: base, userId: 'u' } as unknown as ProbeOptions).sandboxProblem();

test('작업 폴더로 읽고 쓰기가 오가면 괜찮다. 시험한 폴더는 남기지 않는다', async () => {
    fakeDocker();
    expect(await problem()).toBeNull();
    expect(fs.readdirSync(root())).toEqual([]);
});

test('컨테이너에서 작업 폴더가 보이지 않으면 막고, 어디로 옮길지 말한다', async () => {
    fakeDocker({ shared: false });
    expect(await problem()).toMatch(new RegExp(`작업 폴더\\(${root()}\\).*TASK_SANDBOX_ROOT.*홈 폴더 아래`));
    expect(fs.readdirSync(root())).toEqual([]);
});

test('이미지가 없거나 샌드박스가 꺼져 있으면 폴더를 보기 전에 그것을 말한다', async () => {
    fakeDocker({ image: false });
    expect(await problem()).toMatch(/이미지 img:1 를 찾지 못했다\(TASK_SANDBOX_IMAGE·DOCKER_HOST/);
    expect(fs.existsSync(root())).toBe(false);
    process.env.TASK_SANDBOX_ENABLED = 'false';
    expect(await problem()).toMatch(/TASK_SANDBOX_ENABLED/);
});
