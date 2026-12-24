/**
 * RSI 분할 매니페스트 — 어느 케이스가 탐색·봉인·앵커인지. golden 파일은 옮기거나 쪼개지 않고 분할은 이 매니페스트로만 표현한다.
 *
 * 배정은 결정적이다: 작업유형(층)마다 (갈래, 시드+케이스 id 의 해시) 순으로 줄을 세우고, 한 건씩 비율에서 가장 모자란 분할에 넣는다.
 * 한번 배정된 케이스는 다시 만들어도 제자리에 남는다 — 케이스가 늘 때마다 자리가 바뀌면 탐색에서 이미 본 케이스가 봉인으로 옮겨 가
 * "처음 보는 케이스" 라는 전제가 깨진다. 옮길 수 있는 방향은 하나뿐이다: 본문이 노출된 봉인·앵커 케이스가 탐색으로 내려온다(retired).
 *
 * 보강 묶음(onlySplits)은 정해 둔 분할에만 넣는다. 부족한 분할을 메우려고 지은 것이라 세 분할로 나누면 정작 메울 곳에는 일부만 간다.
 *
 * 이 모듈은 케이스 본문을 읽지 않는다.
 *
 * @module evaluation/rsi/split-manifest
 */
import { createHash } from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import { z } from 'zod';
import { RSI_SEALED_TARGETS, RSI_SPLIT_RATIOS, RSI_SPLIT_SEED } from './settings';
import {
    RSI_SPLITS, RSI_SURFACES, RSI_TASK_TYPES,
    type RsiCaseIdentity, type RsiSplit, type RsiSplitEntry, type RsiSplitExclusion, type RsiSplitManifest, type RsiSplitSource, type RsiTaskType,
} from './split-types';

/** 이 모듈과 이름이 같으면 안 된다 — ts-node 는 './split-manifest' 를 .ts 보다 .json 으로 먼저 찾는다 */
export const SPLIT_MANIFEST_PATH = path.resolve(__dirname, 'splits.json');
const MANIFEST_VERSION = 1;
/** 비율 부족분이 같을 때의 순서 — 가장 모자란 봉인부터 채운다 */
const TIE_ORDER: readonly RsiSplit[] = ['sealed', 'pilot', 'anchor'];
/** 비율 합·부족분 비교의 부동소수 오차 */
const EPSILON = 1e-9;

const entrySchema = z.object({
    key: z.string().regex(/^[^:]+:.+$/),
    surface: z.enum(RSI_SURFACES),
    taskType: z.enum(RSI_TASK_TYPES),
    stratum: z.string().min(1),
    split: z.enum(RSI_SPLITS),
    hash: z.string().regex(/^[0-9a-f]{64}$/),
    retired: z.literal(true).optional(),
}).strict();

const manifestSchema = z.object({
    version: z.literal(MANIFEST_VERSION),
    seed: z.string().min(1),
    ratios: z.object({ pilot: z.number().min(0), sealed: z.number().min(0), anchor: z.number().min(0) }).strict(),
    sources: z.array(z.object({ dataset: z.string().min(1), file: z.string().min(1), cases: z.number().int().positive(), onlySplits: z.array(z.enum(RSI_SPLITS)).min(1).optional() }).strict()).min(1),
    excluded: z.array(z.object({ file: z.string().min(1), cases: z.number().int().nonnegative(), reason: z.string().min(1) }).strict()),
    cases: z.array(entrySchema).min(1),
}).strict();

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');
const compare = (a: string, b: string): number => (a < b ? -1 : a > b ? 1 : 0);

/** 매니페스트 검증 — 형식, 비율 합, 키 중복, "노출된 케이스는 탐색에만", "같은 내용이 두 분할에 있지 않다" 를 본다. 어긋나면 던진다. */
export function parseSplitManifest(raw: unknown): RsiSplitManifest {
    const manifest = manifestSchema.parse(raw) as RsiSplitManifest;
    const sum = RSI_SPLITS.reduce((n, s) => n + manifest.ratios[s], 0);
    if (Math.abs(sum - 1) > EPSILON) throw new Error(`분할 비율의 합이 1 이 아니다: ${sum}`);
    const allowed = new Map(manifest.sources.map((s) => [s.dataset, s.onlySplits]));
    const seen = new Set<string>();
    const splitByHash = new Map<string, RsiSplitEntry>();
    for (const c of manifest.cases) {
        if (seen.has(c.key)) throw new Error(`분할 매니페스트에 같은 케이스가 두 번 있다: ${c.key}`);
        seen.add(c.key);
        if (c.retired && c.split !== 'pilot') throw new Error(`노출된 케이스가 ${c.split} 에 있다: ${c.key}`);
        const only = allowed.get(c.key.slice(0, c.key.indexOf(':')));
        if (only && !only.includes(c.split) && !c.retired) throw new Error(`${only.join('·')} 전용 케이스가 ${c.split} 에 있다: ${c.key}`);
        // 같은 문제가 탐색에도 있으면 봉인한 것이 아니다
        const twin = splitByHash.get(c.hash);
        if (twin && twin.split !== c.split) throw new Error(`내용이 같은 케이스가 다른 분할에 있다: ${twin.key}(${twin.split}), ${c.key}(${c.split})`);
        splitByHash.set(c.hash, c);
    }
    return manifest;
}

export function loadSplitManifest(filePath: string = SPLIT_MANIFEST_PATH): RsiSplitManifest {
    return parseSplitManifest(JSON.parse(fs.readFileSync(filePath, 'utf8')));
}

/** PURE: 케이스마다 한 줄 — 배정이 바뀌면 diff 에 그 케이스의 줄만 나온다 */
export function serializeSplitManifest(m: RsiSplitManifest): string {
    const rows = (xs: readonly unknown[]): string => (xs.length ? `[\n${xs.map((x) => `    ${JSON.stringify(x)}`).join(',\n')}\n  ]` : '[]');
    return [
        '{',
        `  "version": ${m.version},`,
        `  "seed": ${JSON.stringify(m.seed)},`,
        `  "ratios": ${JSON.stringify(m.ratios)},`,
        `  "sources": ${rows(m.sources)},`,
        `  "excluded": ${rows(m.excluded)},`,
        `  "cases": ${rows(m.cases)}`,
        '}',
        '',
    ].join('\n');
}

/** PURE: 매니페스트 해시 — 평가 기록(프로토콜 해시)에 넣어 어느 분할로 잰 결과인지 남긴다 */
export function splitManifestHash(m: RsiSplitManifest): string {
    return sha256(serializeSplitManifest(m));
}

export interface BuildSplitInput {
    cases: readonly RsiCaseIdentity[];
    sources: readonly RsiSplitSource[];
    excluded: readonly RsiSplitExclusion[];
    /** 지금 매니페스트 — 있으면 이미 배정된 케이스는 자리를 지킨다 */
    previous?: RsiSplitManifest;
    /** 본문이 노출된 케이스 키 — 봉인·앵커에서 탐색으로 내린다 */
    disclosed?: readonly string[];
    seed?: string;
    ratios?: Readonly<Record<RsiSplit, number>>;
}

/**
 * PURE: 분할 만들기.
 *
 * 내용이 바뀐 케이스(같은 키, 다른 해시)도 자리를 지키고 해시만 갱신한다 — 고친 봉인 케이스를 새 케이스로 보고 다시 배정하면
 * 탐색으로 갈 수 있고, 거꾸로 탐색에서 본 케이스를 조금 고쳐 봉인으로 되돌리는 길이 열린다.
 */
export function buildSplitManifest(input: BuildSplitInput): RsiSplitManifest {
    const seed = input.seed ?? input.previous?.seed ?? RSI_SPLIT_SEED;
    const ratios = { ...(input.ratios ?? RSI_SPLIT_RATIOS) };
    const known = new Map((input.previous?.cases ?? []).map((c) => [c.key, c]));
    // id 만 바꾼 케이스는 새 케이스가 아니다 — 내용이 같으면 먼저 배정된 자리를 물려받는다
    const knownByHash = new Map((input.previous?.cases ?? []).map((c) => [c.hash, c]));
    const disclosed = new Set(input.disclosed ?? []);
    const unknownDisclosed = [...disclosed].filter((k) => !input.cases.some((c) => c.key === k));
    if (unknownDisclosed.length) throw new Error(`노출됐다고 지정한 케이스가 평가셋에 없다: ${unknownDisclosed.join(', ')}`);

    const out: RsiSplitEntry[] = [];
    for (const taskType of RSI_TASK_TYPES) {
        // 보강 묶음은 따로 센다 — 섞어 세면 그 분할이 이미 찬 것으로 보여 뒤에 오는 일반 케이스가 다른 분할로만 간다
        const pools = new Map<string, Record<RsiSplit, number>>();
        const poolOf = (c: RsiCaseIdentity): Record<RsiSplit, number> => {
            const name = (c.onlySplits ?? RSI_SPLITS).join();
            return pools.get(name) ?? pools.set(name, { pilot: 0, sealed: 0, anchor: 0 }).get(name)!;
        };
        const place = (c: RsiCaseIdentity, split: RsiSplit, retired: boolean): void => {
            poolOf(c)[split]++;
            out.push({ key: c.key, surface: c.surface, taskType: c.taskType, stratum: c.stratum, split, hash: c.hash, ...(retired ? { retired: true as const } : {}) });
        };
        const layer = input.cases.filter((c) => c.taskType === taskType);
        const fresh: RsiCaseIdentity[] = [];
        for (const c of layer) {
            const before = known.get(c.key) ?? knownByHash.get(c.hash);
            if (disclosed.has(c.key) || before?.retired) place(c, 'pilot', before?.split !== 'pilot' || before.retired === true);
            else if (before) place(c, before.split, false);
            else fresh.push(c);
        }
        const rank = (c: RsiCaseIdentity): string => sha256(`${seed}\n${c.key}`);
        fresh.sort((a, b) => compare(a.stratum, b.stratum) || compare(rank(a), rank(b)));
        for (const c of fresh) {
            const counts = poolOf(c);
            const open = TIE_ORDER.filter((s) => (c.onlySplits ?? RSI_SPLITS).includes(s));
            const share = open.reduce((n, s) => n + ratios[s], 0);
            const total = counts.pilot + counts.sealed + counts.anchor + 1;
            const deficit = (s: RsiSplit): number => (ratios[s] / share) * total - counts[s];
            place(c, open.reduce((best, s) => (deficit(s) > deficit(best) + EPSILON ? s : best)), false);
        }
    }
    out.sort((a, b) => compare(a.key, b.key));
    return parseSplitManifest({ version: MANIFEST_VERSION, seed, ratios, sources: [...input.sources], excluded: [...input.excluded], cases: out });
}

export interface SplitDrift {
    /** 평가셋에 있으나 배정되지 않은 케이스 */
    unassigned: string[];
    /** 배정돼 있으나 평가셋에서 사라진 케이스 */
    missing: string[];
    /** 배정 뒤 내용이 바뀐 케이스 */
    changed: string[];
}

/** PURE: 매니페스트와 지금 평가셋의 차이 */
export function diffSplitManifest(manifest: RsiSplitManifest, cases: readonly RsiCaseIdentity[]): SplitDrift {
    const assigned = new Map(manifest.cases.map((c) => [c.key, c]));
    const current = new Set(cases.map((c) => c.key));
    return {
        unassigned: cases.filter((c) => !assigned.has(c.key)).map((c) => c.key).sort(compare),
        missing: manifest.cases.filter((c) => !current.has(c.key)).map((c) => c.key).sort(compare),
        changed: cases.filter((c) => assigned.has(c.key) && assigned.get(c.key)?.hash !== c.hash).map((c) => c.key).sort(compare),
    };
}

export interface SplitCapacityRow { taskType: RsiTaskType; pilot: number; sealed: number; anchor: number; target: number; shortage: number }

/** PURE: 작업유형별 분할 수와 봉인 목표 대비 부족분 */
export function splitCapacity(manifest: RsiSplitManifest, targets: Readonly<Record<RsiTaskType, number>> = RSI_SEALED_TARGETS): SplitCapacityRow[] {
    return RSI_TASK_TYPES.map((taskType) => {
        const count = (s: RsiSplit): number => manifest.cases.filter((c) => c.taskType === taskType && c.split === s).length;
        const sealed = count('sealed');
        return { taskType, pilot: count('pilot'), sealed, anchor: count('anchor'), target: targets[taskType], shortage: Math.max(0, targets[taskType] - sealed) };
    });
}
