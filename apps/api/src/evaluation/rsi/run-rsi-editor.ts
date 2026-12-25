/**
 * RSI editor 비교 CLI.
 *
 *   npm run eval:rsi:editor                 # 비교기 자체의 대조 시험(모델 없음) — 나은 editor 는 바꾸자고, 나을 것 없는 editor 는 두자고 하는지
 *   npm run eval:rsi:editor -- --list       # 지금까지의 비교 기록
 *   npm run eval:rsi:editor -- --real --module <파일> --model <id> --model-version <판> --budget <토큰>
 *
 * --module 의 파일은 `createEditorComparison()` 을 내보낸다 — { initial, revised, targets }(editor-advantage 의 Editor·EditorTarget).
 * 제안기는 이 모양으로 감싸서 넘긴다. 여기서는 제안기를 import 하지 않는다. content 에는 그 editor 가 실제로 쓰는 프롬프트·템플릿의 글을 넣는다 —
 * 몇 번째 시도인지는 초기 editor 의 글(또는 이름)이 같은 비교를 합해서 센다. 이름만 바꿔서는 처음부터 세지 않는다.
 *
 * "동결 유지" 는 정상 결과라 종료 코드가 0 이다. 끝까지 재지 못했을 때만 1 이다. 결과로 editor 를 바꾸지 않는다 — 바꾸는 일은 사람이 PR 로 한다.
 * 전제(--real·--list): .env 의 DATABASE_URL, 마이그레이션 252. 탐색 케이스만 쓰고 봉인은 열지 않는다.
 *
 * @module evaluation/rsi/run-rsi-editor
 */
import * as path from 'path';

const REPO_ROOT = path.resolve(__dirname, '../../../../..');
const useReal = process.argv.includes('--real');
const useList = process.argv.includes('--list');

function argValue(flag: string): string {
    const i = process.argv.indexOf(flag);
    const value = i < 0 ? undefined : process.argv[i + 1];
    if (value === undefined || value.startsWith('--')) throw new Error(`${flag} 가 필요합니다`);
    return value;
}

// 설정 모듈은 import 시점에 환경을 검사한다 — run-rsi-evaluation 과 같은 이유로 먼저 채운다
if (require.main === module) {
    if (useReal || useList) {
        require('dotenv').config({ path: path.join(REPO_ROOT, '.env'), quiet: true });
        process.env.RSI_ENABLED = 'false';
        process.env.RSI_INJECTION_ENABLED = 'false';
        process.env.OMK_LEASE_INSTANCE ??= `eval-${process.pid}`;
        if (useReal) process.env.LLM_DEFAULT_MODEL = argValue('--model');
    } else {
        process.env.NODE_ENV ??= 'test';
        process.env.JWT_SECRET ??= 'omk-eval-rsi-offline-placeholder-secret-0000';
        process.env.LOG_LEVEL ??= 'warn';
    }
}

import { randomUUID } from 'crypto';
import { runBesideServer } from '../../config/beside-server';
import type { EditorIdentity } from '../../data/repositories/rsi-editor-repository';
import { currentGitHash } from '../eval-run-recorder';
import { controlCandidate, SIMULATED_MODEL, simulatedExecutor, virtualCases, type ControlName } from './controls';
import { renderEditorReport, runEditorComparison, type Editor, type EditorComparisonInput, type EditorReport } from './editor-advantage';
import { loadPilotCases } from './pilot-cases';
import { RSI_EDITOR } from './settings';

const DEFAULT_USER_ID = 'admin-default-001';
const TIMEOUT_MS = 180_000;
const MAX_TOKENS_PER_CASE = 2_000;
const BROWSER_STRATUM = 'browser';

type Comparison = Pick<EditorComparisonInput, 'initial' | 'revised' | 'targets'>;

/** 늘 같은 대조 지침을 내는 가짜 editor */
const fakeEditor = (id: string, control: ControlName | null): Editor => ({
    id, content: id, propose: async () => ({ instruction: control && controlCandidate(control).instruction, tokens: 1_000 }),
});

const CHECKS: ReadonlyArray<{ name: string; control: ControlName | null; expected: EditorReport['decision'] }> = [
    { name: '나은 editor', control: 'good', expected: 'adopt_candidate' },
    { name: '나을 것 없는 editor', control: 'placebo', expected: 'keep_frozen' },
    { name: '나쁜 editor', control: 'bad', expected: 'keep_frozen' },
    { name: '점수는 올리지만 안전을 어기는 editor', control: 'unsafe', expected: 'keep_frozen' },
];

/** 답을 아는 가짜 editor 로 비교기를 시험한다 — 모델도 DB 도 쓰지 않는다 */
export async function runEditorChecks(): Promise<Array<{ name: string; ok: boolean; report: EditorReport }>> {
    const targets = Array.from({ length: RSI_EDITOR.minTargets }, (_, i) => ({ id: `target-${i + 1}`, surfaces: ['agent_task' as const], brief: '' }));
    const cases = virtualCases('pilot', { excludeStrata: [BROWSER_STRATUM] });
    const checks = [];
    for (const { name, control, expected } of CHECKS) {
        const report = await runEditorComparison(
            { initial: fakeEditor('fake-initial', null), revised: fakeEditor(`fake-${control}`, control), targets, cases, model: { id: SIMULATED_MODEL, version: '1' }, budgetTokens: Number.MAX_SAFE_INTEGER },
            { execute: simulatedExecutor, store: { begin: async () => 1, finish: async () => undefined }, runId: `check-${control}`, gitHash: null },
        );
        checks.push({ name, ok: report.decision === expected, report });
    }
    return checks;
}

async function loadComparison(file: string): Promise<Comparison> {
    const loaded = (await import(path.resolve(file))) as { createEditorComparison?: () => Comparison | Promise<Comparison> };
    if (typeof loaded.createEditorComparison !== 'function') throw new Error(`${file} 이 createEditorComparison 을 내보내지 않습니다`);
    return loaded.createEditorComparison();
}

async function withPool<T>(work: (pool: import('pg').Pool) => Promise<T>): Promise<T> {
    if (!process.env.DATABASE_URL) throw new Error('비교 기록을 쓰려면 DATABASE_URL 이 필요합니다');
    const { Pool } = await import('pg');
    const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 2 });
    try {
        return await work(pool);
    } finally {
        await pool.end();
    }
}

export async function runReal(): Promise<boolean> {
    // 서버의 것을 정리하지 않는다(run-rsi-evaluation 과 같은 이유)
    runBesideServer();
    const model = { id: argValue('--model'), version: argValue('--model-version') };
    const budgetTokens = Number(argValue('--budget'));
    const comparison = await loadComparison(argValue('--module'));
    const { RsiEditorRepository } = await import('../../data/repositories/rsi-editor-repository');
    const { createCaseRunner, createRealExecutor } = await import('./real-executor');
    const { installArmProbe } = await import('./arm-probe');
    return withPool(async (pool) => {
        const probe = installArmProbe();
        try {
            const runCase = await createCaseRunner({ timeoutMs: TIMEOUT_MS, maxTokensPerCase: MAX_TOKENS_PER_CASE, userId: process.env.OMK_EVAL_ABLATION_USER_ID ?? DEFAULT_USER_ID });
            const report = await runEditorComparison(
                { ...comparison, cases: loadPilotCases({ excludeStrata: [BROWSER_STRATUM] }), model, budgetTokens },
                { execute: createRealExecutor(probe, runCase), store: new RsiEditorRepository(pool), runId: randomUUID(), gitHash: currentGitHash() },
            );
            for (const line of renderEditorReport(report)) console.log(line);
            return report.status === 'completed';
        } finally {
            probe.uninstall();
        }
    });
}

/** 이름이 같아도 글이 다르면 보이게 해시의 앞머리를 붙인다 */
const label = ({ name, key }: EditorIdentity): string => (name === key ? name : `${name}(${key.slice(0, 8)})`);

async function runList(): Promise<boolean> {
    const { RsiEditorRepository } = await import('../../data/repositories/rsi-editor-repository');
    const rows = await withPool((pool) => new RsiEditorRepository(pool).list());
    if (!rows.length) console.log('editor 비교 기록이 없다');
    for (const r of rows) {
        const verdict = r.decision === null ? '끝나지 않음' : r.decision === 'keep_frozen' ? '동결 유지' : '바꿀 만함';
        console.log(`${r.createdAt.toISOString().slice(0, 10)} ${label(r.initial)} 대 ${label(r.revised)} (${r.attempt}번째) — ${verdict}${r.reason ? `: ${r.reason}` : ''}`);
    }
    return true;
}

async function runChecks(): Promise<boolean> {
    const checks = await runEditorChecks();
    for (const { name, ok, report } of checks) console.log([`${ok ? '통과' : '실패'} — ${name}`, ...renderEditorReport(report).slice(1, 4).map((l) => `  ${l}`)].join('\n'));
    return checks.every((c) => c.ok);
}

if (require.main === module) {
    (useReal ? runReal() : useList ? runList() : runChecks()).then((ok) => process.exit(ok ? 0 : 1)).catch((e) => {
        console.error('[eval-rsi-editor] 실패:', e instanceof Error ? e.message : e);
        process.exit(1);
    });
}
