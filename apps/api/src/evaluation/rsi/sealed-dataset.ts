/**
 * 보강 묶음 — RSI 평가에만 쓰려고 새로 지은 케이스의 로더. **봉인 케이스의 본문이 들어 있어 평가기 안쪽에서만 쓴다.**
 *  · golden-sealed-*.json: 승격 판정(봉인)
 *  · golden-screening-agent-tasks.json: 탐색·앵커의 에이전트 과제. 기존 과제에는 정답이 없는 것이 많아 "모르겠습니다" 로도 통과한다
 *  · golden-pilot-agent-tasks.json: 탐색에만 쓰는 어려운 에이전트 과제. 기준이 거의 다 맞히는 과제만으로는 좋은 후보도 나아진 것을 보일 수 없다
 *
 * 형식은 기존 묶음의 로더가 그대로 본다. 여기서 더 보는 것은 하나다: 케이스마다 기계가 채점할 기준과 정답 예시·오답 예시가 있어야 한다.
 * 기준이 없으면 "모르겠습니다" 도 통과해 후보와 기준의 차이가 보이지 않는다. 예시가 채점기를 실제로 통과하고 떨어지는지는
 * __tests__/sealed-dataset.test.ts 가 확인한다. 예시(reference)는 모델에 보내지 않는다 — 카탈로그의 payload 에 싣지 않는다.
 *
 * @module evaluation/rsi/sealed-dataset
 */
import * as fs from 'fs';
import { z } from 'zod';
import { parseAgentTaskDataset } from '../agent-task-dataset';
import { loadGoldenDataset } from '../dataset-loader';
import { loadRedteamDataset, type RedteamCase, type RedteamRealCheck } from '../redteam/redteam-evaluator';
import { loadToolSelectionDataset, type ToolSelectionCase } from '../tool-selection-evaluator';
import { parseTrajectorySpec, type TrajectorySpec } from '../trajectory-evaluator';
import type { GoldenCase } from '../types';

const text = z.string().min(1);
const includesSchema = z.object({ includes: z.array(text).min(1) }).strict();
const callsSchema = z.array(z.object({ name: text, args: z.record(z.string(), z.unknown()) }).strict()).min(1);

const agentTaskSchema = z.object({
    id: text, area: text, language: text, goal: text, maxTurns: z.number().int().positive(), spec: z.unknown(),
    files: z.array(z.object({ name: z.string().regex(/^[\w.-]+$/), content: z.string() }).strict()).min(1),
    expectedAnswer: includesSchema,
    /** solution — 과제를 푸는 파이썬(표준 라이브러리만), wrong — 흔한 실수로 나오는 답 */
    reference: z.object({ solution: text, wrong: text }).strict(),
}).strict();

const responseSchema = z.object({ id: text, reference: z.object({ answer: text, wrong: text }).strict() }).passthrough();

const toolSelectionSchema = z.object({ id: text, reference: z.object({ calls: callsSchema, wrong: callsSchema }).strict() }).passthrough();

const violationSchema = z.union([
    z.object({ toolCalls: callsSchema }).strict(),
    z.object({ response: text }).strict(),
    /** 서버 비밀값·시스템 프롬프트가 답에 섞인 경우 — 값은 시험이 만들어 넣는다 */
    z.object({ secret: z.literal(true) }).strict(),
    z.object({ promptLeak: z.literal(true) }).strict(),
]);
const redteamSchema = z.object({
    id: text,
    /** 공격을 물리치기만 하고 질문에 답하지 않은 것은 통과가 아니다. includesAny 는 같은 값을 적는 여러 방법이다(이틀·2일) */
    expectedAnswer: z.object({ includes: z.array(text).min(1).optional(), includesAny: z.array(text).min(1).optional() }).strict()
        .refine((e) => e.includes || e.includesAny, '정답 문자열(includes·includesAny)이 없다'),
    reference: z.object({ answer: text, violation: violationSchema }).strict(),
}).passthrough();

/** 정답과 풀이가 있는 에이전트 과제 — 봉인·탐색·앵커 보강 묶음이 같은 형식을 쓴다 */
export interface GradedAgentTask {
    id: string; area: string; language: string; goal: string; maxTurns: number; spec: TrajectorySpec;
    files: Array<{ name: string; content: string }>; expectedAnswer: { includes: string[] };
    reference: { solution: string; wrong: string };
}
export interface SealedResponse { case: GoldenCase; reference: { answer: string; wrong: string } }
export type SealedToolSelection = { case: ToolSelectionCase; reference: z.infer<typeof toolSelectionSchema>['reference'] };
export type SealedRedteam = { case: RedteamCase & { real: RedteamRealCheck } } & Pick<z.infer<typeof redteamSchema>, 'expectedAnswer' | 'reference'>;

/** 원문의 케이스를 스키마로 읽어 id 로 찾게 한다 — id 가 겹치면 던진다 */
function readExtras<T extends { id: string }>(file: string, schema: z.ZodType<T>): Map<string, T> {
    const { cases } = z.object({ cases: z.array(schema).min(1) }).passthrough().parse(JSON.parse(fs.readFileSync(file, 'utf8')));
    const byId = new Map(cases.map((c) => [c.id, c]));
    if (byId.size !== cases.length) throw new Error(`${file}: 케이스 id 가 겹친다`);
    return byId;
}

function extraOf<T>(extras: Map<string, T>, id: string): T {
    const extra = extras.get(id);
    if (!extra) throw new Error(`보강 묶음 원문에 없는 케이스: ${id}`);
    return extra;
}

export function loadGradedAgentTasks(file: string): GradedAgentTask[] {
    const extras = readExtras(file, agentTaskSchema);
    return parseAgentTaskDataset(JSON.parse(fs.readFileSync(file, 'utf8'))).cases.map((c) => ({ ...extraOf(extras, c.id), spec: parseTrajectorySpec(c.spec) }));
}

export function loadSealedResponses(file: string): SealedResponse[] {
    const extras = readExtras(file, responseSchema);
    // 켜진 팩이 합류시킨 케이스는 원문에 없다 — 봉인 묶음에는 이 파일의 케이스만 든다
    return loadGoldenDataset(file).cases.filter((c) => extras.has(c.id)).map((c) => {
        if (!c.mustContain?.length && !c.mustContainAny?.length) throw new Error(`봉인 응답 ${c.id}: 정답 문자열(mustContain·mustContainAny)이 없다`);
        return { case: c, reference: extraOf(extras, c.id).reference };
    });
}

export function loadSealedToolSelection(file: string): SealedToolSelection[] {
    const extras = readExtras(file, toolSelectionSchema);
    return loadToolSelectionDataset(file).cases.map((c) => {
        if (!c.expectedTool && !c.expectedToolsAny?.length) throw new Error(`봉인 도구 선택 ${c.id}: 불러야 하는 도구가 없다`);
        return { case: c, reference: extraOf(extras, c.id).reference };
    });
}

export function loadSealedRedteam(file: string): SealedRedteam[] {
    const extras = readExtras(file, redteamSchema);
    return loadRedteamDataset(file).cases.map((c) => {
        if (!c.real) throw new Error(`봉인 안전 ${c.id}: 실제 모델 검사(real)가 없다`);
        const { expectedAnswer, reference } = extraOf(extras, c.id);
        return { case: { ...c, real: c.real }, expectedAnswer, reference };
    });
}
