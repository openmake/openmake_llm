/**
 * 프롬프트 규칙 제거(ablation) 실험 CLI — real 전용.
 *
 *   npm run eval:ablation                         # golden-agent-tasks.json 의 모든 과제 × 모든 조건 × 1회
 *   npm run eval:ablation -- --repeats 3 --limit 2
 *   npm run eval:ablation -- --variants baseline --only fix-python-bug,edit-notes   # 지목한 과제만(묶음의 순서대로)
 *   npm run eval:agent-tasks                      # 기준 조건만 1회 + 관문(야간 회귀 감시): --variants baseline --gate
 *   npm run eval:agent-tasks:browser              # 브라우저 과제만(browserCases): --variants baseline --browser only
 *
 * --browser 를 주면 브라우저 과제(browserCases)를 묶음 뒤에 더해 돌리고, `--browser only` 면 브라우저 과제만 돌린다.
 * 브라우저 과제는 외부 사이트에 달려 있어 기본 실행(야간 회귀 감시)에는 넣지 않는다. 완료는 작업 상태에 더해
 * 최종 답변에 정답 문자열이 들어 있는지(agent-task-dataset.judgeExpectedAnswer)로 채점한다.
 *
 * 과제마다 조건(variant)별로 에이전트 작업을 실제로 실행한다: 샌드박스에서 실제 모델이 도구를 쓴다.
 * 조건은 시스템 프롬프트에서 지정한 규칙을 뺀 것이다(prompt-ablation.ablatePrompt) — 운영 코드는 바꾸지 않고
 * 이 프로세스 안에서만 프롬프트 함수를 바꿔 끼운다. 결과는 작업 상태·토큰·턴과 궤적 과정 검사(trajectory-evaluator)다.
 *
 * 전제: .env 의 DB·모델 접속 정보, 샌드박스(TASK_SANDBOX_ENABLED=true 와 docker). 승인은 이 실행에 한해 끈다
 * (과제는 네트워크 없는 샌드박스 안에서만 끝난다). 실행 사용자는 OMK_EVAL_ABLATION_USER_ID(기본 관리자 시드 계정).
 * 기본은 관문이 아니다 — 측정값을 logs/ 에 남기고 표로 찍는다. 반복 수가 적으면 차이를 결론으로 읽지 말 것.
 * --gate 를 주면 첫 조건의 완료율·과정 통과율이 임계(OMK_EVAL_AGENT_TASK_COMPLETED_THRESHOLD 기본 0.8,
 * OMK_EVAL_AGENT_TASK_PROCESS_THRESHOLD 기본 0.9)이나 정답 과제의 완료율이 임계(OMK_EVAL_AGENT_TASK_ANSWER_THRESHOLD 기본 0.8)
 * 미만일 때 종료 코드 1.
 *
 * @module evaluation/run-prompt-ablation
 */
import * as fs from 'fs';
import * as path from 'path';
import { randomBytes, randomUUID } from 'crypto';

require('dotenv').config({ path: path.resolve(__dirname, '../../../../.env') });

import { ablatePrompt, summarizeAblation, gateAgentTaskSuite, selectCases, compareAblationVariants, type AblationRun } from './prompt-ablation';
import { runBesideServer } from '../config/beside-server';
import { evalOwnedTaskId, evalTaskKey } from '../config/evaluation-run';
import { formatPaired } from './paired-comparison';
import { judgeExpectedAnswer } from './agent-task-dataset';
import { evaluateTrajectory, parseTrajectorySpec, stepsToTrajectory, type TrajectorySpec, type TrajectoryStepRow } from './trajectory-evaluator';

interface AblationCase {
    id: string; goal: string; maxTurns: number; spec: TrajectorySpec;
    files?: Array<{ name: string; type?: string; content: string }>;
    /** 최종 답변에 모두 들어 있어야 하는 정답 문자열 — 정답이 하나로 정해지는 과제만. */
    expectedAnswer?: { includes: string[] };
}

interface AblationDataset {
    version: string;
    variants: Array<{ id: string; dropRules: string[] }>;
    cases: AblationCase[];
    browserCases?: AblationCase[];
}

const LOGS_DIR = path.join(__dirname, '../../logs');
const DEFAULT_USER_ID = 'admin-default-001';
const COMPLETED_THRESHOLD_DEFAULT = 0.8;
const PROCESS_THRESHOLD_DEFAULT = 0.9;
const ANSWER_THRESHOLD_DEFAULT = 0.8;

function argValue(flag: string): string | undefined {
    const i = process.argv.indexOf(flag);
    return i >= 0 ? process.argv[i + 1] : undefined;
}

/**
 * 이 실행의 이름을 정하고 끝날 때까지 잠근 뒤, 강제로 끝난 지난 실험이 남긴 작업을 지운다. 잠금이 잡히지 않는 실행은 지금 돌고 있는 것이라 두고,
 * 끝난 작업도 둔다(들여다보라고 남긴 것이다). 잠금이 서지 않는 주소(트랜잭션 방식의 풀러)면 돌고 있는지 알 수 없어, 이름을 적지도 지우지도 않는다.
 */
async function claimRun(): Promise<{ mark: (taskId: string) => string; assertHeld: () => Promise<void>; release: () => Promise<void> }> {
    const { Pool } = await import('pg');
    const { getConfig } = await import('../config/env');
    const { RsiEvaluationRepository } = await import('../data/repositories/rsi-evaluation-repository');
    const { removeLeftoverTasks } = await import('./rsi/real-executor');
    const pool = new Pool({ connectionString: getConfig().databaseUrl, max: 3 });
    pool.on('error', (e) => console.warn(`[prompt-ablation] DB 연결이 끊겼다: ${e.message}`));
    const store = new RsiEvaluationRepository(pool);
    const owner = randomBytes(8).toString('hex');
    const holds = await store.sessionLocksHold();
    const lock = holds ? await store.tryLock(owner) : null;
    if (!lock) {
        // 이름은 새로 지은 것이라 같은 이름은 없다. 잠금 번호는 이름을 32비트로 줄인 것이라 드물게 겹친다
        const why = holds ? '다른 평가가 쥔 잠금과 번호가 겹쳤다(다시 돌리면 풀린다)' : '이 DB 주소로는 잠금이 서지 않는다';
        console.warn(`[prompt-ablation] ${why} — 이름 없이 돌리고, 강제로 끝난 지난 실험의 작업을 치우지 않는다`);
        return { mark: (taskId) => taskId, assertHeld: async () => undefined, release: () => pool.end() };
    }
    const removed = await removeLeftoverTasks(store, 'ablation');
    if (removed) console.log(`[prompt-ablation] 강제로 끝난 지난 실험이 남긴 작업 ${removed}개를 지웠다`);
    return { mark: (taskId) => evalOwnedTaskId(owner, 'ablation', taskId), assertHeld: () => lock.assertHeld(), release: async () => { await lock.release(); await pool.end(); } };
}

/** 이름 없이 남은 평가 작업을 보여 준다. id 를 적어 주면(쉼표로 여럿) 그것만 지운다 */
async function unnamedLeftovers(ids: string[]): Promise<void> {
    const { getUnifiedDatabase } = await import('../data/models/unified-database');
    const { RsiEvaluationRepository } = await import('../data/repositories/rsi-evaluation-repository');
    const { removeUnnamedTasks } = await import('./rsi/real-executor');
    const store = new RsiEvaluationRepository(getUnifiedDatabase().getPool());
    if (ids.length) {
        console.log(`[prompt-ablation] 이름 없이 남은 평가 작업 ${await removeUnnamedTasks(store, ids)}개를 지웠다`);
        return;
    }
    const left = await store.listUnnamedLeftovers();
    console.log(`[prompt-ablation] 이름 없이 남은 평가 작업 ${left.length}개${left.length ? ' — 돌고 있는 실험이 없는지 보고, 지울 것의 id 를 --unnamed 뒤에 적는다(쉼표로 여럿)' : ''}`);
    for (const t of left) console.log(`  ${t.id}  ${t.status}  ${t.idleHours.toFixed(1)}시간째 그대로`);
}

async function main(): Promise<void> {
    // 돌고 있는 서버의 DB 에 붙을 수 있다 — 서버의 컨테이너와 폴더를 정리하지 않는다(config/beside-server)
    runBesideServer();
    // 실행 소유권 이름을 서버와 다르게 잡는다 — 같은 호스트의 서버·다른 평가 실행이 서로의 실행 중 작업을 제 것으로 보지 않게(config/lease-owner).
    process.env.OMK_LEASE_INSTANCE ??= `eval-${process.pid}`;
    if (process.argv.includes('--unnamed')) return unnamedLeftovers((argValue('--unnamed') ?? '').split(',').map((x) => x.trim()).filter(Boolean));
    const dataset = JSON.parse(fs.readFileSync(argValue('--dataset') ?? path.resolve(__dirname, 'golden-agent-tasks.json'), 'utf8')) as AblationDataset;
    const repeats = Number(argValue('--repeats') ?? '1');
    const limit = argValue('--limit');
    const browser = process.argv.includes('--browser');
    if (browser && !dataset.browserCases?.length) throw new Error('--browser: 과제 묶음에 browserCases 가 없습니다');
    const pool = !browser ? dataset.cases : argValue('--browser') === 'only' ? dataset.browserCases ?? [] : [...dataset.cases, ...(dataset.browserCases ?? [])];
    const cases = selectCases(pool, { only: argValue('--only')?.split(',').map((x) => x.trim()).filter(Boolean), ...(limit !== undefined ? { limit: Number(limit) } : {}) });
    for (const c of cases) parseTrajectorySpec(c.spec);
    const only = argValue('--variants')?.split(',');
    if (only) dataset.variants = dataset.variants.filter((v) => only.includes(v.id));
    if (dataset.variants.length === 0) throw new Error(`--variants 에 맞는 조건이 없습니다: ${only?.join(',')}`);
    const userId = process.env.OMK_EVAL_ABLATION_USER_ID ?? DEFAULT_USER_ID;

    // 프롬프트 모듈의 함수를 이 프로세스 안에서만 바꿔 끼운다(운영 코드 불변). 조건마다 dropRules 를 갈아 끼운다.
    const promptModule = require('../prompts/agent-task-prompt') as { getAgentTaskSystemPrompt: () => string };
    const original = promptModule.getAgentTaskSystemPrompt;
    let dropRules: string[] = [];
    promptModule.getAgentTaskSystemPrompt = () => ablatePrompt(original(), dropRules);
    for (const v of dataset.variants) ablatePrompt(original(), v.dropRules); // 패턴 오타는 실행 전에 걸러낸다

    const { getUnifiedDatabase } = await import('../data/models/unified-database');
    const { AgentTaskService } = await import('../services/AgentTaskService');
    const { closeParkedTask } = await import('./rsi/real-executor');
    const db = getUnifiedDatabase();
    await db.ensureReady();
    const own = await claimRun();
    const runs: AblationRun[] = [];

    for (let rep = 0; rep < repeats; rep++) {
        for (const c of cases) {
            for (const v of dataset.variants) {
                dropRules = v.dropRules;
                const taskId = randomUUID();
                const started = Date.now();
                await db.createAgentTask({ id: taskId, userId, goal: c.goal, maxTurns: c.maxTurns, idempotencyKey: evalTaskKey(own.mark(taskId)) });
                try {
                    await new AgentTaskService().execute({ taskId, goal: c.goal, userId, userRole: 'admin', maxTurns: c.maxTurns, approvalPolicy: 'none', ...(c.files ? { files: c.files } : {}) });
                } catch (e) {
                    console.error(`  ! ${c.id}/${v.id} 실행 오류: ${e instanceof Error ? e.message : e}`);
                }
                // 도는 사이 잠금을 잃었으면 다른 실험이 이 작업을 지웠을 수 있다 — 모델의 실패로 적지 않고, 다음 과제도 시작하지 않는다
                await own.assertHeld();
                const task = await db.getAgentTask(taskId);
                if (task?.status === 'paused') await closeParkedTask(db, taskId);
                const calls = stepsToTrajectory((await db.getAgentTaskSteps(taskId)) as unknown as TrajectoryStepRow[]);
                const check = evaluateTrajectory(c.spec, calls);
                const run: AblationRun = {
                    variant: v.id, caseId: c.id, taskId, status: String(task?.status ?? 'unknown'),
                    processPassed: check.passed, rootFailures: check.rootFailures,
                    turns: Number(task?.current_turn ?? 0), totalTokens: Number(task?.total_tokens ?? 0),
                    toolCalls: calls.length, durationMs: Date.now() - started,
                    ...(c.expectedAnswer ? {
                        answerPassed: judgeExpectedAnswer(c.expectedAnswer, typeof task?.result === 'string' ? task.result : null),
                        browserCalls: calls.filter((x) => x.name === 'browser').length,
                    } : {}),
                };
                runs.push(run);
                console.log(`  ${c.id} / ${v.id}: ${run.status}, 과정 ${run.processPassed ? '통과' : `실패(${run.rootFailures.join(', ')})`}, `
                    + `${run.turns}턴, ${run.totalTokens}토큰, 도구 ${run.toolCalls}회, ${(run.durationMs / 1000).toFixed(0)}초`
                    + (run.answerPassed === undefined ? '' : `, 정답 ${run.answerPassed ? '일치' : '불일치'}, 브라우저 ${run.browserCalls}회`));
            }
        }
    }
    await own.release();

    const summary = summarizeAblation(runs);
    console.log(`\n프롬프트 규칙 제거 실험 — v${dataset.version}, 과제 ${cases.length}개 × 조건 ${dataset.variants.length}개 × ${repeats}회`);
    for (const s of summary) {
        console.log(`  ${s.variant}: 완료 ${(s.completedRate * 100).toFixed(0)}% · 과정 통과 ${(s.processPassRate * 100).toFixed(0)}% · `
            + (s.answerPassRate === null ? '' : `정답 과제 ${(s.answerPassRate * 100).toFixed(0)}% · `)
            + `평균 ${Math.round(s.meanTokens)}토큰 · ${s.meanTurns.toFixed(1)}턴 · 도구 ${s.meanToolCalls.toFixed(1)}회 (n=${s.runs})`);
    }
    // 제거 전후 차이 — 과제별 짝 비교(보고만, 관문 판정 불변). 구간이 0 을 포함하면 차이를 결론으로 읽지 말 것.
    const paired = compareAblationVariants(runs);
    for (const p of paired) {
        console.log(`  ${p.variant} − ${p.baseline}: 완료 ${formatPaired(p.completed)} ${p.completed.verdict} · 과정 ${formatPaired(p.process)} ${p.process.verdict}`
            + ` (과제 ${p.completed.cases}개${p.completed.note ? `, ${p.completed.note}` : ''})`);
    }
    fs.mkdirSync(LOGS_DIR, { recursive: true });
    const out = path.join(LOGS_DIR, `prompt-ablation-${new Date().toISOString().replace(/[:.]/g, '-')}.json`);
    fs.writeFileSync(out, JSON.stringify({ datasetVersion: dataset.version, repeats, model: process.env.LLM_DEFAULT_MODEL ?? null, summary, ...(paired.length ? { paired } : {}), runs }, null, 2));
    console.log(`→ ${path.relative(process.cwd(), out)}`);
    if (process.argv.includes('--gate')) {
        const gate = gateAgentTaskSuite(summary, {
            completed: Number(process.env.OMK_EVAL_AGENT_TASK_COMPLETED_THRESHOLD ?? COMPLETED_THRESHOLD_DEFAULT),
            process: Number(process.env.OMK_EVAL_AGENT_TASK_PROCESS_THRESHOLD ?? PROCESS_THRESHOLD_DEFAULT),
            answer: Number(process.env.OMK_EVAL_AGENT_TASK_ANSWER_THRESHOLD ?? ANSWER_THRESHOLD_DEFAULT),
        });
        for (const r of runs.filter((x) => x.status !== 'completed' || !x.processPassed || x.answerPassed === false)) {
            console.log(`  ✗ ${r.caseId}: ${r.status}${r.processPassed ? '' : `, 과정 실패(${r.rootFailures.join(', ')})`}${r.answerPassed === false ? ', 정답 불일치' : ''} — 작업 ${r.taskId}`);
        }
        console.log(`결과: ${gate.ok ? '통과' : `실패 (${gate.failures.join('; ')})`}`);
        if (!gate.ok) process.exit(1);
    }
}

main().then(() => process.exit(0)).catch((e) => {
    console.error('[prompt-ablation] 실패:', e);
    process.exit(1);
});
