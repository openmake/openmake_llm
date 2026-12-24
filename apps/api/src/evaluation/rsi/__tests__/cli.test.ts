/** 평가 CLI 를 npm 스크립트와 같은 방식(ts-node)으로 띄워 본다 — jest 는 모듈을 찾는 순서가 달라, 불러오기가 깨져도 다른 시험은 통과한다. */
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';

const API_ROOT = resolve(__dirname, '../../../..');
const CLI_TIMEOUT_MS = 60_000;

function runCli(script: string, args: string[] = []): { status: number | null; output: string } {
    const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME, TS_NODE_TRANSPILE_ONLY: '1' };
    const r = spawnSync(process.execPath, ['-r', 'ts-node/register', script, ...args], { cwd: API_ROOT, env, encoding: 'utf8', timeout: CLI_TIMEOUT_MS });
    return { status: r.status, output: `${r.stdout}${r.stderr}` };
}

test('eval:rsi:split 은 환경변수 없이 돌고, 저장소의 매니페스트가 평가셋과 맞는다', () => {
    const { status, output } = runCli('src/evaluation/rsi/run-rsi-split.ts');
    expect(output).toMatch(/합계\s+탐색 \d+ · 봉인 \d+ · 앵커 \d+/);
    expect(status).toBe(0);
}, CLI_TIMEOUT_MS);
