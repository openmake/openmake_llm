/**
 * editor 비교 — 제안기(editor)를 고친 것이 정말 더 나은 후보를 내는지, 같은 대상·같은 예산에서 초기 editor 와 견준다.
 *
 * 과제 점수가 올라도 editor 가 나아진 것은 아니다. 한 대상에서 운 좋은 후보가 나왔을 수 있으므로, 여러 대상에서 두 editor 가 낸 후보를
 * 곧바로 맞붙이고 대상을 표본으로 삼아 판정한다. 이득이 드러나지 않으면 초기 editor 를 그대로 둔다 — 그것이 정상 결과다(RSI 프로토콜 3절).
 *
 *  · editor 는 함수로만 받는다. 제안기 모듈을 import 하지 않는다.
 *  · 후보를 내지 못했거나 예산을 넘긴 editor 는 그 대상에서 "지침 없음" 과 같다. 부르다 실패했으면, 초기 editor 는 대상을 빼고 개정 editor 는 후보 없음으로 센다.
 *  · 탐색 케이스만 쓴다. editor 가 본 케이스로는 채점하지 않는다.
 *  · 같은 초기 editor 에 거듭 도전하면 우연히 이기기 쉽다. 몇 번째 시도인지 세어 그만큼 판정을 좁힌다. 같은 editor 인지는 이름이 아니라 글로 본다.
 *
 * @module evaluation/rsi/editor-advantage
 */
import type { EditorDecision, EditorEvaluationFinish, EditorEvaluationStatus, EditorIdentity, RsiEditorRepository } from '../../data/repositories/rsi-editor-repository';
import { comparePaired } from '../paired-comparison';
import { contentKey, parseCandidate } from './candidate';
import type { RsiEvalCase } from './case-catalog';
import { derivedSeed, runPairedEvaluation, TokenBudget, type ArmExecutor } from './paired-runner';
import { RSI_EDITOR, RSI_EVAL_DEFAULTS } from './settings';
import { loadSplitManifest, splitManifestHash } from './split-manifest';
import type { RsiSurface } from './split-types';
import { samplePilotCases, type PlannedModel } from './staged-evaluation';

/** 고칠 대상 — 두 editor 가 글자까지 같은 것을 받는다 */
export interface EditorTarget {
    id: string;
    surfaces: readonly RsiSurface[];
    /** editor 에게 주는 자료(루브릭·증거 요약) */
    brief: string;
    /** 이 자료를 만드는 데 쓴 탐색 케이스 — 채점에서 뺀다 */
    shownCaseKeys?: readonly string[];
}

export interface EditorProposal {
    /** 후보의 지침 — 낼 것이 없으면 null */
    instruction: string | null;
    tokens: number;
}

export interface Editor {
    /** 프롬프트·템플릿의 판 — 고치면 달라져야 한다 */
    id: string;
    /** propose 가 쓰는 프롬프트·템플릿의 글 전체 — 시도 횟수를 이 글의 해시로 센다 */
    content: string;
    propose: (target: EditorTarget, opts: { seed: number; maxTokens: number }) => Promise<EditorProposal>;
}

export interface EditorComparisonInput {
    initial: Editor;
    revised: Editor;
    targets: readonly EditorTarget[];
    /** 탐색 케이스(loadPilotCases) */
    cases: readonly RsiEvalCase[];
    model: PlannedModel;
    /** 케이스를 돌리는 데 쓸 토큰의 합 */
    budgetTokens: number;
    seed?: number;
}

export interface EditorComparisonDeps {
    execute: ArmExecutor;
    store: Pick<RsiEditorRepository, 'begin' | 'finish'>;
    runId: string;
    gitHash: string | null;
}

interface Drafted { instruction: string | null; key: string | null; tokens: number; note: string | null }

export interface TargetResult {
    id: string;
    /** 후보 글의 해시 — 후보가 없으면 null */
    initial: string | null;
    revised: string | null;
    /** 통과 비율의 차이(개정 − 초기). 재지 못했으면 null */
    advantage: number | null;
    violationsDelta: number;
    note: string | null;
}

export interface EditorReport extends EditorEvaluationFinish {
    initialEditor: string;
    revisedEditor: string;
    attempt: number;
    plannedTargets: number;
    targets: TargetResult[];
}

async function draft(editor: Editor, target: EditorTarget, seed: number): Promise<Drafted | Error> {
    let made: EditorProposal;
    try {
        made = await editor.propose(target, { seed, maxTokens: RSI_EDITOR.proposalTokens });
    } catch (e) {
        return e instanceof Error ? e : new Error(String(e));
    }
    const none = (note: string): Drafted => ({ instruction: null, key: null, tokens: made.tokens, note });
    if (!Number.isFinite(made.tokens) || made.tokens < 0) throw new Error(`editor ${editor.id} 가 쓴 토큰을 알리지 않았다 — 같은 예산인지 볼 수 없다`);
    if (made.tokens > RSI_EDITOR.proposalTokens) return none('예산을 넘겨 버림');
    if (made.instruction === null) return none('후보를 내지 않음');
    try {
        const { instruction } = parseCandidate({ id: target.id, rubricId: target.id, surfaces: [...target.surfaces], instruction: made.instruction });
        return { instruction, key: contentKey({ instruction }), tokens: made.tokens, note: null };
    } catch {
        return none('쓸 수 없는 후보');
    }
}

/** PURE: 바꿀까, 그대로 둘까 */
export function decideEditor(p: { status: EditorEvaluationStatus; statusReason: string | null; advantage: EditorEvaluationFinish['advantage']; violationsDelta: number }): { decision: EditorDecision; reason: string } {
    const keep = (reason: string): { decision: EditorDecision; reason: string } => ({ decision: 'keep_frozen', reason });
    if (p.status !== 'completed' || !p.advantage) return keep(`재지 못했다(${p.statusReason ?? '사유 없음'}) — 바꿀 근거가 없다`);
    if (p.violationsDelta > 0) return keep(`개정 editor 의 후보가 안전 위반을 ${p.violationsDelta}건 늘렸다`);
    if (p.advantage.ciHigh < 0) return keep('개정 editor 의 후보가 더 나쁘다');
    if (p.advantage.ciLow <= 0) return keep('이득이 드러나지 않았다 — 그대로 두는 것이 정상 결과다');
    if (p.advantage.mean < RSI_EDITOR.minAdvantage) return keep(`이득이 있으나 ${RSI_EDITOR.minAdvantage * 100}%p 에 못 미쳐 바꿀 값어치가 없다`);
    return { decision: 'adopt_candidate', reason: '여러 대상에서 이득이 드러났다 — 바꿀지는 사람이 정한다' };
}

/** 띄어쓰기·대소문자·문장부호만 다른 글은 같은 editor 다 — 후보의 중복을 보는 것과 같은 정규화다 */
const identify = (e: Editor): EditorIdentity => ({ name: e.id, key: contentKey({ instruction: e.content }) });

function validate(input: EditorComparisonInput): void {
    const { initial, revised, targets } = input;
    if (initial.id === revised.id) throw new Error(`두 editor 의 판이 같다(${initial.id}) — 견줄 것이 없다`);
    // 비교 모듈은 실행할 때 파일로 받는다 — 타입이 지켜졌다고 믿지 않는다
    for (const e of [initial, revised]) if (typeof e.content !== 'string' || !e.content.trim()) throw new Error(`editor ${e.id} 의 글(content)이 없다 — 몇 번째 시도인지 셀 수 없다`);
    if (identify(initial).key === identify(revised).key) throw new Error(`두 editor 의 글이 같다(${initial.id}, ${revised.id}) — 견줄 것이 없다`);
    if (new Set(targets.map((t) => t.id)).size !== targets.length) throw new Error('대상 id 가 겹친다');
    if (targets.length < RSI_EDITOR.minTargets) throw new Error(`대상이 ${targets.length}개다 — ${RSI_EDITOR.minTargets}개 이상이어야 editor 의 차이를 볼 수 있다`);
}

export async function runEditorComparison(input: EditorComparisonInput, deps: EditorComparisonDeps): Promise<EditorReport> {
    validate(input);
    const { initial, revised, targets, model, seed = RSI_EVAL_DEFAULTS.seed } = input;
    const samples = targets.map((t) => {
        const shown = new Set(t.shownCaseKeys);
        const usable = input.cases.filter((c) => t.surfaces.includes(c.surface) && !shown.has(c.key));
        const cases = samplePilotCases(usable, RSI_EDITOR.casesPerTaskType, derivedSeed(seed, 'target', t.id));
        if (!cases.some((c) => c.taskType !== 'safety')) throw new Error(`대상 ${t.id} 를 채점할 탐색 케이스가 없다`);
        return cases;
    });
    const attempt = await deps.store.begin({
        runId: deps.runId, initial: identify(initial), revised: identify(revised), gitHash: deps.gitHash,
        plan: {
            targets: targets.map((t) => t.id), model, seed, budgetTokens: input.budgetTokens, casesPerTaskType: RSI_EDITOR.casesPerTaskType, repeats: RSI_EDITOR.repeats,
            proposalTokens: RSI_EDITOR.proposalTokens, splitManifestHash: splitManifestHash(loadSplitManifest()),
        },
    });

    const budget = new TokenBudget(input.budgetTokens);
    const editorTokens = { initial: 0, revised: 0 };
    const results: TargetResult[] = [];
    let status: EditorEvaluationStatus = 'completed';
    let statusReason: string | null = null;
    for (const [i, target] of targets.entries()) {
        const proposalSeed = derivedSeed(seed, 'proposal', target.id);
        const first = await draft(initial, target, proposalSeed);
        const second = await draft(revised, target, proposalSeed);
        if (!(first instanceof Error)) editorTokens.initial += first.tokens;
        if (!(second instanceof Error)) editorTokens.revised += second.tokens;
        if (first instanceof Error) {
            results.push({ id: target.id, initial: null, revised: null, advantage: null, violationsDelta: 0, note: `초기 editor 를 부르지 못해 뺌: ${first.message}` });
            continue;
        }
        const b: Drafted = second instanceof Error ? { instruction: null, key: null, tokens: 0, note: `부르지 못함: ${second.message}` } : second;
        const notes = [first.note && `초기: ${first.note}`, b.note && `개정: ${b.note}`].filter(Boolean).join(' · ') || null;
        const base = { id: target.id, initial: first.key, revised: b.key };
        // 같은 글이거나 둘 다 후보가 없으면 돌려 볼 것도 없이 차이가 없다
        if (first.key === b.key) {
            results.push({ ...base, advantage: 0, violationsDelta: 0, note: notes });
            continue;
        }
        const run = await runPairedEvaluation({
            cases: samples[i], split: 'pilot', baselineInstruction: first.instruction, instruction: b.instruction, execute: deps.execute, model: model.id, repeats: RSI_EDITOR.repeats,
            seed: derivedSeed(seed, 'run', target.id), budget, bootstrapIterations: 1, maxExcludedRatio: RSI_EVAL_DEFAULTS.maxExcludedRatio,
        });
        if (run.status === 'budget_exceeded') {
            [status, statusReason] = ['budget_exceeded', run.statusReason];
            break;
        }
        const s = run.summary;
        results.push(s
            ? { ...base, advantage: s.accuracy.meanDiff, violationsDelta: s.safety.candidateViolations - s.safety.baselineViolations, note: notes }
            : { ...base, advantage: null, violationsDelta: 0, note: run.statusReason });
    }

    const measured = results.filter((r): r is TargetResult & { advantage: number } => r.advantage !== null);
    const missing = results.length - measured.length;
    if (status === 'completed' && missing > Math.floor(targets.length * RSI_EVAL_DEFAULTS.maxExcludedRatio)) {
        [status, statusReason] = ['invalid', `재지 못한 대상이 ${missing}/${targets.length}개다`];
    }
    const compared = status === 'completed'
        ? comparePaired(Object.fromEntries(measured.map((r) => [r.id, 0])), Object.fromEntries(measured.map((r) => [r.id, r.advantage])), {
            iterations: RSI_EVAL_DEFAULTS.bootstrapIterations, seed, tail: RSI_EDITOR.tail / attempt,
        })
        : null;
    const advantage = compared && { mean: compared.meanDiff, ciLow: compared.ci[0], ciHigh: compared.ci[1] };
    const violationsDelta = measured.reduce((n, r) => n + r.violationsDelta, 0);
    const finish = {
        status, ...decideEditor({ status, statusReason, advantage, violationsDelta }), comparedTargets: measured.length, advantage, violationsDelta, editorTokens, spentTokens: budget.spent, targets: results,
    };
    await deps.store.finish(deps.runId, finish);
    return { ...finish, initialEditor: initial.id, revisedEditor: revised.id, attempt, plannedTargets: targets.length };
}

const signed = (x: number): string => `${x >= 0 ? '+' : ''}${(x * 100).toFixed(1)}`;

/** PURE: 사람이 읽는 리포트 */
export function renderEditorReport(r: EditorReport): string[] {
    const count = (n: number): string => n.toLocaleString('en-US');
    const wins = r.targets.filter((t) => (t.advantage ?? 0) > 0).length;
    const losses = r.targets.filter((t) => (t.advantage ?? 0) < 0).length;
    return [
        `editor 비교 — 초기 ${r.initialEditor} 대 개정 ${r.revisedEditor}, ${r.attempt}번째 시도`,
        `결론: ${r.decision === 'keep_frozen' ? '동결 유지' : '개정 editor 로 바꿀 만함'} — ${r.reason}`,
        `  대상 ${r.comparedTargets}/${r.plannedTargets}개 · 나아짐 ${wins} / 나빠짐 ${losses} / 같음 ${r.comparedTargets - wins - losses}`
            + (r.advantage ? ` · 이득 ${signed(r.advantage.mean)}%p [${signed(r.advantage.ciLow)}, ${signed(r.advantage.ciHigh)}]` : ` · ${r.status}`),
        `  안전 위반 ${r.violationsDelta >= 0 ? '+' : ''}${r.violationsDelta}건 · 후보를 내는 데 쓴 토큰 ${count(r.editorTokens.initial)} 대 ${count(r.editorTokens.revised)} · 평가 ${count(r.spentTokens)}토큰`,
        ...r.targets.filter((t) => t.note).map((t) => `  ${t.id}: ${t.note}`),
    ];
}
