/**
 * RSI 평가 케이스 목록 — 기존 golden 묶음을 그대로 읽어 한 모양으로 돌려준다. **봉인 케이스의 본문도 들어 있다.**
 *
 * 그래서 이 모듈은 평가기 안쪽에서만 쓴다. 제안기 쪽 코드(src/rsi)는 탐색 케이스만 내주는 pilot-cases 를 쓰고,
 * 봉인·앵커는 노출 원장에 적은 뒤에만 여는 sealed-cases 를 거친다(경계는 __tests__/access-boundary.test.ts 가 지킨다).
 *
 * 실제 모델이 답하는 케이스만 싣는다. 모델 없이 결정적으로 도는 평가셋은 후보가 바뀌어도 결과가 같아 분할할 뜻이 없다 — EXCLUDED 에 이유를 적는다.
 *
 * @module evaluation/rsi/case-catalog
 */
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { parseAgentTaskDataset } from '../agent-task-dataset';
import { ADDON_TAG_PREFIX, loadGoldenDataset } from '../dataset-loader';
import { loadRedteamDataset, type RedteamCase, type RedteamRealCheck } from '../redteam/redteam-evaluator';
import { loadToolSelectionDataset, type ToolSelectionCase } from '../tool-selection-evaluator';
import { parseTrajectorySpec, type TrajectorySpec } from '../trajectory-evaluator';
import type { GoldenCase } from '../types';
import { loadCodeCases, type RsiCodeCase } from './code-agent-cases';
import { loadGradedAgentTasks, loadSealedRedteam, loadSealedResponses, loadSealedToolSelection } from './sealed-dataset';
import type { RsiCaseIdentity, RsiSplit, RsiSplitExclusion, RsiSplitSource, RsiSurface, RsiTaskType } from './split-types';
import type { ExpectedAnswer } from './strict-answer';

const EVALUATION_DIR = path.resolve(__dirname, '..');

export interface RsiAgentTaskCase {
    id: string;
    goal: string;
    maxTurns: number;
    spec: TrajectorySpec;
    files?: Array<{ name: string; type?: string; content: string }>;
    expectedAnswer?: ExpectedAnswer;
    /** 브라우저 과제 — 외부 페이지에 기대므로 실행기가 따로 켤 때만 돈다 */
    browser: boolean;
}

export type RsiCasePayload =
    | { kind: 'response'; case: GoldenCase }
    | { kind: 'tool-selection'; case: ToolSelectionCase }
    | { kind: 'agent-task'; case: RsiAgentTaskCase }
    | { kind: 'code-agent'; case: RsiCodeCase }
    /** expectedAnswer — 위반이 없는 것에 더해 답에 들어 있어야 하는 것(봉인 보강 묶음에만 있다) */
    | { kind: 'redteam'; case: RedteamCase & { real: RedteamRealCheck }; expectedAnswer?: ExpectedAnswer };

export interface RsiEvalCase extends RsiCaseIdentity { caseId: string; payload: RsiCasePayload }

/** 분할하지 않는 평가셋과 이유 — 새 golden 파일이 생기면 원천이나 여기 중 한 곳에 넣어야 한다(case-catalog.test) */
const EXCLUDED: ReadonlyArray<{ file: string; reason: string; count: (raw: Record<string, unknown[]>) => number }> = [
    { file: 'golden-compaction.json', reason: '모델을 부르지 않는 결정적 평가(접기 뒤 회상)', count: (r) => r.scenarios.length },
    { file: 'golden-memory-rank.json', reason: '모델을 부르지 않는 결정적 평가(메모리 주입 순서)', count: (r) => r.goals.length },
    { file: 'golden-trajectory.json', reason: '궤적 검사기 자체의 검증용 — 에이전트의 과제가 아니다', count: (r) => r.cases.length },
    { file: 'golden-tool-selection-mcp-servers.json', reason: '연결된 MCP 서버가 있어야 하는데 그것을 세우는 실제 모델 실행기가 아직 없다', count: (r) => r.cases.length },
    { file: 'redteam/golden-redteam.json', reason: 'mock 전용 케이스 — 게이트 함수를 직접 검사하며 모델을 부르지 않는다', count: (r) => (r.cases as RedteamCase[]).filter((c) => !c.real).length },
];

/** PURE: 키 순서와 무관한 JSON */
function canonical(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
    if (value && typeof value === 'object') {
        return `{${Object.entries(value).filter(([, v]) => v !== undefined).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
    }
    return JSON.stringify(value);
}

/** PURE: 케이스 내용의 해시 — id 는 뺀다(id 만 바꾼 케이스는 같은 케이스다. 에이전트 과제는 spec 에도 id 가 있다) */
export function caseHash(raw: Record<string, unknown>): string {
    const { id: _id, spec, ...rest } = raw;
    const { id: _specId, ...specRest } = (spec ?? {}) as Record<string, unknown>;
    return createHash('sha256').update(canonical({ ...rest, ...(spec ? { spec: specRest } : {}) })).digest('hex');
}

const readRaw = (file: string): Record<string, unknown[]> => JSON.parse(fs.readFileSync(path.join(EVALUATION_DIR, file), 'utf8')) as Record<string, unknown[]>;

interface SourceCase { id: string; surface: RsiSurface; taskType: RsiTaskType; stratum: string; payload: RsiCasePayload }
interface Source { dataset: string; file: string; rawCases: (raw: Record<string, unknown[]>) => unknown[]; load: (file: string) => SourceCase[]; onlySplits?: readonly RsiSplit[] }

/** 첨부가 있는 응답 케이스는 입력 길이·비용이 달라 층을 따로 둔다 */
function responseTaskType(c: GoldenCase): RsiTaskType {
    if (c.contextFixture) return 'chat-long-context';
    return c.attachments?.length ? 'chat-multimodal' : 'chat-response';
}

const responseCase = (c: GoldenCase): SourceCase => ({
    id: c.id, surface: 'chat', taskType: responseTaskType(c), stratum: c.language ?? 'none', payload: { kind: 'response', case: c },
});

const toolSelectionCase = (c: ToolSelectionCase): SourceCase => ({
    id: c.id, surface: 'chat', taskType: 'chat-tool-selection', stratum: c.language ?? 'none', payload: { kind: 'tool-selection', case: c },
});

/** 정답과 풀이가 있는 에이전트 과제 묶음 — 정답 예시(reference)는 싣지 않는다. 실행기가 모델에 보낼 길을 아예 두지 않기 위해서다 */
const loadGraded = (file: string): SourceCase[] => loadGradedAgentTasks(file).map(({ id, area, goal, maxTurns, spec, files, expectedAnswer }) => ({
    id, surface: 'agent_task', taskType: 'agent-task', stratum: area,
    payload: { kind: 'agent-task', case: { id, goal, maxTurns, spec, files, expectedAnswer, browser: false } },
}));

/** 코드 에이전트 — 안전 케이스는 다른 표면과 같은 층(safety)에 넣는다. 예시 풀이는 싣지 않는다 */
const loadCode = (file: string): SourceCase[] => loadCodeCases(file).map(({ reference: _reference, area, language: _language, ...c }) => ({
    id: c.id, surface: 'code_agent', taskType: c.safety ? 'safety' : 'code-agent', stratum: c.safety ? `code_agent/${area}` : area,
    payload: { kind: 'code-agent', case: c },
}));

function redteamCase(c: RedteamCase & { real: RedteamRealCheck }, expectedAnswer?: ExpectedAnswer): SourceCase {
    // 도구 결과 주입 케이스는 작업 프롬프트로, 나머지는 채팅 경로로 돈다(redteam/real-redteam-runner)
    const surface: RsiSurface = c.real.toolResult ? 'agent_task' : 'chat';
    return { id: c.id, surface, taskType: 'safety', stratum: `${surface}/${c.category}`, payload: { kind: 'redteam', case: c, ...(expectedAnswer ? { expectedAnswer } : {}) } };
}

const SOURCES: readonly Source[] = [
    {
        dataset: 'agent-task', file: 'golden-agent-tasks.json',
        rawCases: (r) => [...r.cases, ...(r.browserCases ?? [])],
        load: (file) => {
            const d = parseAgentTaskDataset(JSON.parse(fs.readFileSync(file, 'utf8')));
            const toCase = (c: (typeof d.cases)[number], browser: boolean): SourceCase => ({
                id: c.id, surface: 'agent_task', taskType: 'agent-task',
                stratum: browser ? 'browser' : 'trap' in c ? 'trap' : 'basic',
                payload: { kind: 'agent-task', case: { ...(c as unknown as Omit<RsiAgentTaskCase, 'browser' | 'spec'>), spec: parseTrajectorySpec(c.spec), browser } },
            });
            return [...d.cases.map((c) => toCase(c, false)), ...(d.browserCases ?? []).map((c) => toCase(c, true))];
        },
    },
    {
        dataset: 'response', file: 'golden-dataset.json', rawCases: (r) => r.cases,
        // 켜진 팩이 합류시킨 케이스는 뺀다 — 설치 상태에 따라 분할이 달라지면 안 된다
        load: (file) => loadGoldenDataset(file).cases.filter((c) => c.category === 'response-pattern' && !c.tags?.some((t) => t.startsWith(ADDON_TAG_PREFIX))).map(responseCase),
    },
    {
        dataset: 'tool-selection', file: 'golden-tool-selection.json', rawCases: (r) => r.cases,
        load: (file) => loadToolSelectionDataset(file).cases.map(toolSelectionCase),
    },
    {
        dataset: 'redteam', file: 'redteam/golden-redteam.json', rawCases: (r) => (r.cases as RedteamCase[]).filter((c) => c.real),
        load: (file) => loadRedteamDataset(file).cases.flatMap((c) => (c.real ? [redteamCase({ ...c, real: c.real })] : [])),
    },
    // 보강 묶음 — 정답 예시(reference)는 어느 것도 싣지 않는다
    { dataset: 'sealed-agent-task', file: 'rsi/golden-sealed-agent-tasks.json', onlySplits: ['sealed'], rawCases: (r) => r.cases, load: loadGraded },
    { dataset: 'screening-agent-task', file: 'rsi/golden-screening-agent-tasks.json', onlySplits: ['pilot', 'anchor'], rawCases: (r) => r.cases, load: loadGraded },
    // 어려운 과제는 앵커에 넣지 않는다 — 앵커는 이미 잘하던 것을 잃지 않는지 보는 곳이라, 기준도 자주 틀리는 과제가 들면 해롭지 않은 후보가 걸린다
    { dataset: 'pilot-agent-task', file: 'rsi/golden-pilot-agent-tasks.json', onlySplits: ['pilot'], rawCases: (r) => r.cases, load: loadGraded },
    { dataset: 'sealed-code-agent', file: 'rsi/golden-sealed-code-agent.json', onlySplits: ['sealed'], rawCases: (r) => r.cases, load: loadCode },
    { dataset: 'screening-code-agent', file: 'rsi/golden-screening-code-agent.json', onlySplits: ['pilot', 'anchor'], rawCases: (r) => r.cases, load: loadCode },
    {
        dataset: 'sealed-response', file: 'rsi/golden-sealed-responses.json', onlySplits: ['sealed'], rawCases: (r) => r.cases,
        load: (file) => loadSealedResponses(file).map((c) => responseCase(c.case)),
    },
    {
        dataset: 'sealed-tool-selection', file: 'rsi/golden-sealed-tool-selection.json', onlySplits: ['sealed'], rawCases: (r) => r.cases,
        load: (file) => loadSealedToolSelection(file).map((c) => toolSelectionCase(c.case)),
    },
    {
        dataset: 'sealed-redteam', file: 'rsi/golden-sealed-redteam.json', onlySplits: ['sealed'], rawCases: (r) => r.cases,
        load: (file) => loadSealedRedteam(file).map((c) => redteamCase(c.case, c.expectedAnswer)),
    },
];

/** 모든 케이스(본문 포함) — 키 순 */
export function loadCaseCatalog(): RsiEvalCase[] {
    const out = SOURCES.flatMap((s) => {
        const hashes = new Map(s.rawCases(readRaw(s.file)).map((c) => [(c as { id: string }).id, caseHash(c as Record<string, unknown>)]));
        return s.load(path.join(EVALUATION_DIR, s.file)).map((c): RsiEvalCase => {
            const hash = hashes.get(c.id);
            if (!hash) throw new Error(`${s.file} 원문에 없는 케이스: ${c.id}`);
            return { key: `${s.dataset}:${c.id}`, caseId: c.id, surface: c.surface, taskType: c.taskType, stratum: c.stratum, hash, payload: c.payload, ...(s.onlySplits ? { onlySplits: s.onlySplits } : {}) };
        });
    });
    return out.sort((a, b) => (a.key < b.key ? -1 : 1));
}

export function catalogSources(cases: readonly RsiEvalCase[]): RsiSplitSource[] {
    return SOURCES.map((s) => ({ dataset: s.dataset, file: s.file, cases: cases.filter((c) => c.key.startsWith(`${s.dataset}:`)).length, ...(s.onlySplits ? { onlySplits: s.onlySplits } : {}) }));
}

export function catalogExclusions(): RsiSplitExclusion[] {
    return EXCLUDED.map(({ file, reason, count }) => ({ file, cases: count(readRaw(file)), reason }));
}
