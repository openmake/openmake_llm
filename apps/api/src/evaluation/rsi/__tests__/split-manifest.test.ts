/**
 * RSI 분할 매니페스트 — 배정이 결정적이고, 층마다 비율을 지키며, 다시 만들어도 이미 배정된 케이스가 움직이지 않는지.
 */
import { createHash } from 'crypto';
import { RSI_SEALED_TARGETS, RSI_SPLIT_RATIOS } from '../settings';
import { buildSplitManifest, diffSplitManifest, parseSplitManifest, serializeSplitManifest, splitCapacity, splitManifestHash } from '../split-manifest';
import { RSI_SPLITS, type RsiCaseIdentity, type RsiSplit, type RsiSplitManifest, type RsiTaskType } from '../split-types';

const hashOf = (s: string): string => createHash('sha256').update(s).digest('hex');
const make = (taskType: RsiTaskType, n: number, stratum: (i: number) => string = () => 'a', prefix = 'd'): RsiCaseIdentity[] =>
    Array.from({ length: n }, (_, i) => {
        const key = `${prefix}:${taskType}-${String(i).padStart(3, '0')}`;
        return { key, surface: taskType === 'agent-task' ? 'agent_task' : 'chat', taskType, stratum: stratum(i), hash: hashOf(key) };
    });
const base = { sources: [{ dataset: 'd', file: 'golden-x.json', cases: 1 }], excluded: [] };
const splitMap = (m: RsiSplitManifest): Record<string, RsiSplit> => Object.fromEntries(m.cases.map((c) => [c.key, c.split]));
const countBy = (m: RsiSplitManifest, pick: (c: RsiSplitManifest['cases'][number]) => boolean): Record<RsiSplit, number> =>
    Object.fromEntries(RSI_SPLITS.map((s) => [s, m.cases.filter((c) => c.split === s && pick(c)).length])) as Record<RsiSplit, number>;

const CASES = [...make('agent-task', 20), ...make('chat-response', 40, (i) => (i % 4 === 0 ? 'en' : 'ko')), ...make('safety', 7)];

describe('buildSplitManifest', () => {
    test('입력 순서와 무관하게 같은 분할이 나온다', () => {
        const a = buildSplitManifest({ ...base, cases: CASES });
        const b = buildSplitManifest({ ...base, cases: [...CASES].reverse() });
        expect(serializeSplitManifest(b)).toBe(serializeSplitManifest(a));
    });

    test('시드가 다르면 배정이 달라진다', () => {
        expect(splitMap(buildSplitManifest({ ...base, cases: CASES, seed: 'other' }))).not.toEqual(splitMap(buildSplitManifest({ ...base, cases: CASES })));
    });

    test('층마다 비율을 지킨다 — 작은 층에서도 봉인이 비지 않는다', () => {
        const m = buildSplitManifest({ ...base, cases: CASES });
        expect(countBy(m, (c) => c.taskType === 'agent-task')).toEqual({ pilot: 8, sealed: 8, anchor: 4 });
        expect(countBy(m, (c) => c.taskType === 'chat-response')).toEqual({ pilot: 16, sealed: 16, anchor: 8 });
        for (const s of RSI_SPLITS) expect(Math.abs(countBy(m, (c) => c.taskType === 'safety')[s] - 7 * RSI_SPLIT_RATIOS[s])).toBeLessThan(1);
    });

    test('층 안의 갈래(언어)도 한 분할에 몰리지 않는다', () => {
        const m = buildSplitManifest({ ...base, cases: CASES });
        for (const [stratum, n] of [['en', 10], ['ko', 30]] as const) {
            const got = countBy(m, (c) => c.taskType === 'chat-response' && c.stratum === stratum);
            for (const s of RSI_SPLITS) expect(Math.abs(got[s] - n * RSI_SPLIT_RATIOS[s])).toBeLessThanOrEqual(1);
        }
    });

    test('케이스가 늘어도 이미 배정된 케이스는 제자리에 있고, 새 케이스는 모자란 분할로 간다', () => {
        const before = buildSplitManifest({ ...base, cases: CASES });
        const added = make('agent-task', 10, () => 'a', 'new');
        const after = buildSplitManifest({ ...base, cases: [...added, ...CASES], previous: before });
        const now = splitMap(after);
        for (const [key, split] of Object.entries(splitMap(before))) expect(now[key]).toBe(split);
        expect(countBy(after, (c) => c.taskType === 'agent-task')).toEqual({ pilot: 12, sealed: 12, anchor: 6 });
    });

    test('다시 만들어도 같은 매니페스트다', () => {
        const m = buildSplitManifest({ ...base, cases: CASES });
        expect(serializeSplitManifest(buildSplitManifest({ ...base, cases: CASES, previous: m }))).toBe(serializeSplitManifest(m));
    });

    test('내용을 고친 케이스는 자리를 지키고 해시만 바뀐다', () => {
        const m = buildSplitManifest({ ...base, cases: CASES });
        const target = m.cases.find((c) => c.split === 'pilot')!;
        const edited = CASES.map((c) => (c.key === target.key ? { ...c, hash: hashOf('edited') } : c));
        const next = buildSplitManifest({ ...base, cases: edited, previous: m }).cases.find((c) => c.key === target.key);
        expect(next).toMatchObject({ split: 'pilot', hash: hashOf('edited') });
    });

    test('탐색 케이스의 id 만 바꿔 봉인으로 옮길 수 없다 — 내용이 같으면 자리를 물려받는다', () => {
        const m = buildSplitManifest({ ...base, cases: CASES });
        const inLayer = (split: RsiSplit): string[] => m.cases.filter((c) => c.taskType === 'agent-task' && c.split === split).map((c) => c.key);
        const [target] = inLayer('pilot');
        const dropped = inLayer('sealed').slice(0, 2); // 봉인에 빈자리가 있어, 새 케이스라면 봉인으로 간다
        const cases = CASES.filter((c) => !dropped.includes(c.key)).map((c) => (c.key === target ? { ...c, key: `${target}-renamed` } : c));
        const fresh = cases.map((c) => (c.key === `${target}-renamed` ? { ...c, hash: hashOf('really new') } : c));
        expect(splitMap(buildSplitManifest({ ...base, cases: fresh, previous: m }))[`${target}-renamed`]).toBe('sealed');
        expect(splitMap(buildSplitManifest({ ...base, cases, previous: m }))[`${target}-renamed`]).toBe('pilot');
    });

    test('본문이 노출된 봉인 케이스는 탐색으로 내려오고, 다음에 다시 만들어도 봉인으로 돌아가지 않는다', () => {
        const m = buildSplitManifest({ ...base, cases: CASES });
        const leaked = m.cases.find((c) => c.split === 'sealed' && c.taskType === 'agent-task')!.key;
        const next = buildSplitManifest({ ...base, cases: CASES, previous: m, disclosed: [leaked] });
        expect(next.cases.find((c) => c.key === leaked)).toMatchObject({ split: 'pilot', retired: true });
        // 빈 봉인 자리는 탐색에서 채우지 않는다 — 탐색 케이스는 이미 본 것이다
        expect(countBy(next, (c) => c.taskType === 'agent-task').sealed).toBe(7);
        const later = buildSplitManifest({ ...base, cases: [...CASES, ...make('agent-task', 1, () => 'a', 'new')], previous: next });
        expect(later.cases.find((c) => c.key === leaked)).toMatchObject({ split: 'pilot', retired: true });
        expect(countBy(later, (c) => c.taskType === 'agent-task').sealed).toBe(8);
    });

    test('봉인 전용 케이스는 모두 봉인에 들어가고, 다른 케이스의 배정은 움직이지 않는다', () => {
        const extra = make('agent-task', 12, () => 'a', 'extra').map((c) => ({ ...c, onlySplits: ['sealed'] as const }));
        const sources = [...base.sources, { dataset: 'extra', file: 'golden-extra.json', cases: 12, onlySplits: ['sealed'] as const }];
        const without = splitMap(buildSplitManifest({ ...base, cases: CASES }));
        const m = buildSplitManifest({ ...base, sources, cases: [...extra, ...CASES] });
        expect(splitMap(m)).toEqual({ ...without, ...Object.fromEntries(extra.map((c) => [c.key, 'sealed'])) });
        // 이미 나눈 뒤에 더해도 처음부터 만든 것과 같다. 뒤에 오는 일반 케이스는 여전히 비율대로 간다
        const more = make('agent-task', 10, () => 'a', 'new');
        const later = buildSplitManifest({ ...base, sources, cases: [...CASES, ...extra, ...more], previous: buildSplitManifest({ ...base, cases: CASES }) });
        expect(countBy(later, (c) => c.key.startsWith('new:'))).toEqual(countBy(buildSplitManifest({ ...base, cases: [...CASES, ...more], previous: buildSplitManifest({ ...base, cases: CASES }) }), (c) => c.key.startsWith('new:')));
    });

    test('탐색·앵커 전용 케이스는 그 둘에만 비율대로(2:1) 들어가고, 봉인으로 새지 않는다', () => {
        const extra = make('agent-task', 18, (i) => (i % 3 ? 'a' : 'b'), 'extra').map((c) => ({ ...c, onlySplits: ['pilot', 'anchor'] as const }));
        const sources = [...base.sources, { dataset: 'extra', file: 'golden-extra.json', cases: 18, onlySplits: ['pilot', 'anchor'] as const }];
        const before = buildSplitManifest({ ...base, cases: CASES });
        const m = buildSplitManifest({ ...base, sources, cases: [...CASES, ...extra], previous: before });
        expect(countBy(m, (c) => c.key.startsWith('extra:'))).toEqual({ pilot: 12, sealed: 0, anchor: 6 });
        expect(splitMap(m)).toMatchObject(splitMap(before));
        // 묶음마다 따로 세므로 뒤에 오는 일반 케이스의 봉인 몫이 줄거나 늘지 않는다
        const more = make('agent-task', 10, () => 'a', 'new');
        expect(countBy(buildSplitManifest({ ...base, sources, cases: [...CASES, ...extra, ...more], previous: m }), (c) => c.key.startsWith('new:'))).toEqual({ pilot: 4, sealed: 4, anchor: 2 });
        const leaked = m.cases.map((c) => (c.key.startsWith('extra:') ? { ...c, split: 'sealed' } : c));
        expect(() => parseSplitManifest({ ...m, cases: leaked })).toThrow(/pilot·anchor 전용/);
    });

    test('노출된 봉인 전용 케이스는 탐색으로 내려오고, 그 밖의 봉인 전용 케이스가 봉인이 아니면 던진다', () => {
        const extra = make('agent-task', 2, () => 'a', 'extra').map((c) => ({ ...c, onlySplits: ['sealed'] as const }));
        const sources = [{ dataset: 'extra', file: 'golden-extra.json', cases: 2, onlySplits: ['sealed'] as const }];
        const m = buildSplitManifest({ ...base, sources, cases: extra });
        const next = buildSplitManifest({ ...base, sources, cases: extra, previous: m, disclosed: [extra[0].key] });
        expect(next.cases.map((c) => [c.split, c.retired])).toEqual([['pilot', true], ['sealed', undefined]]);
        expect(() => parseSplitManifest({ ...m, cases: m.cases.map((c) => ({ ...c, split: 'anchor' })) })).toThrow(/sealed 전용/);
    });

    test('노출 목록의 오타는 던진다', () => {
        expect(() => buildSplitManifest({ ...base, cases: CASES, disclosed: ['d:nope'] })).toThrow(/d:nope/);
    });
});

describe('parseSplitManifest', () => {
    const valid = buildSplitManifest({ ...base, cases: CASES });
    test.each([
        ['비율 합이 1 이 아님', { ...valid, ratios: { pilot: 0.3, sealed: 0.3, anchor: 0.3 } }, /합이 1/],
        ['같은 케이스가 두 번', { ...valid, cases: [...valid.cases, valid.cases[0]] }, /두 번/],
        ['노출된 케이스가 봉인에', { ...valid, cases: valid.cases.map((c) => (c.split === 'sealed' ? { ...c, retired: true } : c)) }, /노출된 케이스/],
        ['모르는 필드', { ...valid, note: 'x' }, /note/],
    ])('%s 은 던진다', (_name, raw, expected) => {
        expect(() => parseSplitManifest(raw)).toThrow(expected);
    });

    test('내용이 같은 케이스가 탐색과 봉인에 나뉘어 있으면 던진다', () => {
        const pilot = valid.cases.find((c) => c.split === 'pilot')!;
        const cases = valid.cases.map((c) => (c.split === 'sealed' ? { ...c, hash: pilot.hash } : c));
        expect(() => parseSplitManifest({ ...valid, cases })).toThrow(/내용이 같은 케이스/);
    });
});

test('diffSplitManifest — 배정 안 됨·사라짐·바뀜을 따로 센다', () => {
    const m = buildSplitManifest({ ...base, cases: CASES });
    const [first, second, ...rest] = CASES;
    const drift = diffSplitManifest(m, [{ ...second, hash: hashOf('edited') }, ...rest, ...make('safety', 1, () => 'a', 'new')]);
    expect(drift).toEqual({ unassigned: ['new:safety-000'], missing: [first.key], changed: [second.key] });
});

test('splitCapacity — 봉인 목표의 합은 204 이고(코드 에이전트 45건과 그 안전 9건이 들어 있다) 부족분은 음수가 되지 않는다', () => {
    expect(Object.values(RSI_SEALED_TARGETS).reduce((a, b) => a + b, 0)).toBe(204);
    const rows = splitCapacity(buildSplitManifest({ ...base, cases: CASES }), { ...RSI_SEALED_TARGETS, 'agent-task': 12, 'chat-response': 5 });
    expect(rows.find((r) => r.taskType === 'agent-task')).toEqual({ taskType: 'agent-task', pilot: 8, sealed: 8, anchor: 4, target: 12, shortage: 4 });
    expect(rows.find((r) => r.taskType === 'chat-response')?.shortage).toBe(0);
});

test('splitManifestHash — 배정이 하나라도 바뀌면 달라진다', () => {
    const m = buildSplitManifest({ ...base, cases: CASES });
    const moved = { ...m, cases: m.cases.map((c, i) => (i === 0 ? { ...c, split: c.split === 'pilot' ? 'sealed' as const : 'pilot' as const } : c)) };
    expect(splitManifestHash(moved)).not.toBe(splitManifestHash(m));
});
