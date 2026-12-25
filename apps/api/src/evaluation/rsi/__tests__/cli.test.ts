/** 평가 CLI 를 npm 스크립트와 같은 방식(ts-node)으로 띄워 본다 — jest 는 모듈을 찾는 순서가 달라, 불러오기가 깨져도 다른 시험은 통과한다. */
import { execFile } from 'node:child_process';
import { resolve } from 'node:path';
import { summarizeOutcomes, type CaseOutcome } from '../paired-runner';
import { parseGroup, renderStage } from '../run-rsi-evaluation';
import { renderCapacity } from '../run-rsi-split';

const API_ROOT = resolve(__dirname, '../../../..');
const CLI_TIMEOUT_MS = 60_000;

function runCli(script: string, args: string[] = [], extraEnv: Record<string, string> = {}): Promise<{ status: number; output: string }> {
    const env: NodeJS.ProcessEnv = { PATH: process.env.PATH, HOME: process.env.HOME, TS_NODE_TRANSPILE_ONLY: '1', ...extraEnv };
    return new Promise((done) => {
        execFile(process.execPath, ['-r', 'ts-node/register', script, ...args], { cwd: API_ROOT, env, encoding: 'utf8', timeout: CLI_TIMEOUT_MS }, (error, stdout, stderr) => {
            done({ status: error ? (typeof error.code === 'number' ? error.code : -1) : 0, output: `${stdout}${stderr}` });
        });
    });
}

test('eval:rsi:split 은 환경변수 없이 돌고, 저장소의 매니페스트가 평가셋과 맞는다', async () => {
    const { status, output } = await runCli('src/evaluation/rsi/run-rsi-split.ts');
    expect(output).toMatch(/합계\s+탐색 \d+ · 봉인 \d+ · 앵커 \d+/);
    expect(status).toBe(0);
}, CLI_TIMEOUT_MS);

describe('eval:rsi', () => {
    const SCRIPT = 'src/evaluation/rsi/run-rsi-evaluation.ts';
    // 실제 접속 정보가 아니다 — 아래 명령은 모델·DB 에 닿기 전에 끝난다
    const env = { NODE_ENV: 'test', JWT_SECRET: 'cli-test-placeholder-secret-0123456789abcdef', DATABASE_URL: '', LOG_LEVEL: 'warn' };
    const real = ['--real', '--control', 'placebo', '--model', 'm', '--model-version', '1'];

    test('기본은 가상 모델 대조 시험이고 모두 통과한다', async () => {
        const { status, output } = await runCli(SCRIPT);
        expect(output.match(/✓/g)?.length).toBe(6);
        expect(output).not.toContain('✗');
        expect(status).toBe(0);
    }, CLI_TIMEOUT_MS);

    test('--plan 은 해시를 찍기만 하고, 봉인은 등록한 해시 없이는 열리지 않는다', async () => {
        const [plan, missing, wrong] = await Promise.all([
            runCli(SCRIPT, [...real, '--plan'], env),
            runCli(SCRIPT, [...real, '--stage', 'holdout'], env),
            runCli(SCRIPT, [...real, '--stage', 'holdout', '--expect-protocol', 'abc'], env),
        ]);
        expect(plan.output).toMatch(/프로토콜 해시: [0-9a-f]{64}/);
        expect(plan.status).toBe(0);
        expect(missing).toMatchObject({ status: 1, output: expect.stringContaining('--expect-protocol 이 필요합니다') });
        expect(wrong).toMatchObject({ status: 1, output: expect.stringContaining('등록한 계획과 다릅니다') });
    }, CLI_TIMEOUT_MS);

    test('--stage preflight 는 DB 없이도 표를 내고, 막힌 것이 있으면 1 로 끝난다. 접속 정보는 있고 없음만 나온다', async () => {
        const { status, output } = await runCli(SCRIPT, [...real, '--stage', 'preflight'], { ...env, LLM_API_KEY: 'cli-test-key-never-printed' });
        expect(status).toBe(1);
        expect(output).toMatch(/✗ 환경 변수\(모든 단계를 막는다\): 필수 — DATABASE_URL 없음, JWT_SECRET 있음.*LLM_API_KEY 있음/);
        expect(output).toMatch(/✗ DB·마이그레이션.*확인하지 못했다: DATABASE_URL 이 없다/);
        expect(output).toMatch(/✓ 케이스: 봉인 \d+건/);
        expect(output).toMatch(/봉인\s+케이스 \d+건 · 실행 [\d,]+번 · 약 [\d,]+토큰/);
        expect(output).toMatch(/막힌 것 \d+개: 환경 변수, .*봉인을 열 수 없다/);
        expect(output).toMatch(/프로토콜 해시: [0-9a-f]{64}/);
        expect(output).not.toContain('cli-test-key-never-printed');
        expect(output).not.toContain(env.JWT_SECRET);
    }, CLI_TIMEOUT_MS);

    test('연기 시험은 해시부터 다른 계획이고, 막히면 모델을 부르기 전에 끝난다', async () => {
        const unreachable = { ...env, DATABASE_URL: 'postgresql://127.0.0.1:1/none', LLM_BASE_URL: 'http://127.0.0.1:1/v1' };
        const [plan, smoke, noDb, blocked] = await Promise.all([
            runCli(SCRIPT, [...real, '--plan'], env),
            runCli(SCRIPT, [...real, '--stage', 'smoke', '--plan'], env),
            runCli(SCRIPT, [...real, '--stage', 'smoke'], env),
            runCli(SCRIPT, [...real, '--stage', 'smoke'], unreachable),
        ]);
        const hash = (output: string): string | undefined => /프로토콜 해시: ([0-9a-f]{64})/.exec(output)?.[1];
        expect(hash(smoke.output)).toBeDefined();
        expect(hash(smoke.output)).not.toBe(hash(plan.output));
        expect(noDb).toMatchObject({ status: 1, output: expect.stringContaining('DATABASE_URL 이 필요합니다') });
        expect(blocked).toMatchObject({ status: 1, output: expect.stringMatching(/막힌 것 \d+개: .*DB·마이그레이션.*돌리지 않는다/) });
        expect(blocked.output).not.toContain('RSI 쌍 평가');
    }, CLI_TIMEOUT_MS);

    test('모델군을 넣으면 해시가 달라지고, 배정과 정렬은 DB 가 있어야 읽는다', async () => {
        const [single, group, align, badSplit] = await Promise.all([
            runCli(SCRIPT, [...real, '--plan'], env),
            runCli(SCRIPT, [...real, '--group', 'm=1,n=2', '--plan'], env),
            runCli(SCRIPT, ['--real', '--control', 'placebo', '--align', 'pilot'], env),
            runCli(SCRIPT, ['--real', '--control', 'placebo', '--align', 'all'], env),
        ]);
        const hash = (output: string): string | undefined => /프로토콜 해시: ([0-9a-f]{64})/.exec(output)?.[1];
        expect(hash(group.output)).toBeDefined();
        expect(hash(group.output)).not.toBe(hash(single.output));
        expect(align).toMatchObject({ status: 1, output: expect.stringContaining('DATABASE_URL 이 필요합니다') });
        expect(badSplit).toMatchObject({ status: 1, output: expect.stringContaining('--align 은 pilot|sealed|anchor') });
    }, CLI_TIMEOUT_MS);
});

test('--group 은 "<모델>=<판>" 의 쉼표 목록이다', () => {
    expect(parseGroup(undefined)).toEqual([]);
    expect(parseGroup('vendor/big:free=2026-12, base=1')).toEqual([{ id: 'vendor/big:free', version: '2026-12' }, { id: 'base', version: '1' }]);
    for (const bad of ['base', 'base=', '=1', 'a=1=2']) expect(() => parseGroup(bad)).toThrow(/--group/);
});

describe('출력', () => {
    const outcome = (key: string, baselinePasses: number, candidatePasses: number): CaseOutcome => ({
        key, taskType: 'chat-response', runs: 3, baselinePasses, candidatePasses, baselineTokens: 100, candidateTokens: 110, baselineEstimatedCalls: 0, candidateEstimatedCalls: 0, baselineLatencyMs: 10, candidateLatencyMs: 10, baselineViolations: 0, candidateViolations: 0, candidateErrors: 0, pairs: baselinePasses > candidatePasses ? 'PBB' : 'PPP',
    });
    const outcomes = [outcome('d:a', 0, 3), outcome('d:b', 3, 1), { ...outcome('d:c', 3, 3), baselineTokens: 0, candidateTokens: 0 }];
    const stage = {
        split: 'sealed' as const, runId: 'r1', status: 'completed' as const, statusReason: null, plannedCases: 3, outcomes, spentTokens: 1234,
        excludedPairs: 0, excludedByArm: { baselineOnly: 0, both: 0 }, unmeasured: [], lastExclusion: null, candidateErrors: 0, lastCandidateError: null,
    };

    test('뺀 짝은 어느 쪽 탓인지, 후보만 터진 짝은 실패로 센 수를 보인다', () => {
        const text = renderStage({
            ...stage, summary: null, statusReason: '-', excludedPairs: 3, excludedByArm: { baselineOnly: 1, both: 2 }, lastExclusion: '끊김', candidateErrors: 4, lastCandidateError: '문맥 초과',
        }).join('\n');
        expect(text).toContain('뺀 짝 3개(기준만 못 잼 1, 양쪽 다 2 — 마지막 이유: 끊김)');
        expect(text).toContain('후보만 재지 못해 실패로 센 짝 4개(마지막 이유: 문맥 초과)');
    });

    test('토큰을 어림한 호출이 있으면 어느 쪽에 몇 번인지 보이고, 없으면 줄을 내지 않는다', () => {
        const text = (list: CaseOutcome[]) => renderStage({ ...stage, outcomes: list, summary: summarizeOutcomes(list, { seed: 1, bootstrapIterations: 100 }) }).join('\n');
        expect(text([{ ...outcomes[0], candidateEstimatedCalls: 1 }, { ...outcomes[1], baselineEstimatedCalls: 2, candidateEstimatedCalls: 3 }])).toContain('토큰을 어림한 호출: 기준 2번, 후보 4번');
        expect(text(outcomes)).not.toContain('어림');
    });

    test('깨진 케이스를 모두 적고, 승격에 모자란 봉인 수를 알린다', () => {
        const text = renderStage({ ...stage, summary: summarizeOutcomes(outcomes, { seed: 1, bootstrapIterations: 100 }) }).join('\n');
        expect(text).toContain('고침 1 / 깨짐 1 / 유지 1 (기준이 이미 실패 1, 모델을 부르지 않음 1)');
        expect(text).toContain('깨진 케이스: d:b(PBB)');
        expect(text).toContain('토큰 +10.0%');
        expect(text).toMatch(/지침이 닿는 봉인 케이스가 2건이라 .*30건에 못 미친다/);
    });

    test('끝까지 못 돈 평가는 숫자 대신 멈춘 이유를 보인다', () => {
        const lines = renderStage({ ...stage, status: 'budget_exceeded', statusReason: '토큰 예산', summary: null });
        expect(lines).toEqual([expect.stringContaining('budget_exceeded'), '  멈춘 이유: 토큰 예산']);
    });

    test('분할 표의 합계는 작업유형의 합이다', () => {
        const row = { pilot: 1, sealed: 2, anchor: 3, target: 5, shortage: 3 };
        expect(renderCapacity([{ taskType: 'agent-task', ...row }, { taskType: 'safety', ...row }])).toMatch(/합계\s+탐색 2 · 봉인 4 · 앵커 6 · 봉인 목표 10 · 부족 6/);
    });
});
