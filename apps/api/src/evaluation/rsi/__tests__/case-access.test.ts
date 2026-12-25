/**
 * 저장소의 분할 매니페스트와 케이스 열기 — 매니페스트가 지금 평가셋과 맞는지, 탐색 통로로 봉인이 새지 않는지,
 * 봉인은 원장에 적은 뒤에만 열리는지.
 */
import * as fs from 'fs';
import * as path from 'path';
import type { HoldoutExposure } from '../../../data/repositories/rsi-holdout-ledger-repository';
import { caseHash, catalogExclusions, catalogSources, loadCaseCatalog } from '../case-catalog';
import { getPilotCase, HoldoutAccessError, loadPilotCases } from '../pilot-cases';
import { HOLDOUT_EVALUATOR, openHoldoutCases, type HoldoutAccess } from '../sealed-cases';
import { buildSplitManifest, diffSplitManifest, loadSplitManifest, serializeSplitManifest, SPLIT_MANIFEST_PATH } from '../split-manifest';
import * as splitManifest from '../split-manifest';
import { renderCapacity } from '../run-rsi-split';
import { HOLDOUT_SPLITS, RSI_TASK_TYPES } from '../split-types';

const manifest = loadSplitManifest();
const catalog = loadCaseCatalog();
const REGENERATE = 'npm --workspace apps/api run eval:rsi:split -- --write 로 다시 만들어 같은 PR 에 넣는다';
const keysOf = (split: string): string[] => manifest.cases.filter((c) => c.split === split).map((c) => c.key);

describe('splits.json — 저장소 평가셋과 일치', () => {
    test(`평가셋이 바뀌었으면 매니페스트도 바뀌어야 한다 — ${REGENERATE}`, () => {
        expect(diffSplitManifest(manifest, catalog)).toEqual({ unassigned: [], missing: [], changed: [] });
    });

    test('손으로 고친 배정이 없다 — 처음부터 만든 결과와 같다(노출로 내린 케이스가 생기면 그 이력만큼만 다르다)', () => {
        const rebuilt = buildSplitManifest({ cases: catalog, sources: catalogSources(catalog), excluded: catalogExclusions(), previous: manifest });
        expect(fs.readFileSync(SPLIT_MANIFEST_PATH, 'utf8')).toBe(serializeSplitManifest(rebuilt));
        if (!manifest.cases.some((c) => c.retired)) {
            const scratch = buildSplitManifest({ cases: catalog, sources: catalogSources(catalog), excluded: catalogExclusions() });
            expect(serializeSplitManifest(scratch)).toBe(serializeSplitManifest(manifest));
        }
    });

    test('모든 golden 파일이 원천이거나 이유를 적은 제외 목록에 있다', () => {
        const dir = path.resolve(__dirname, '../..');
        const golden = ['', 'redteam', 'rsi'].flatMap((sub) => fs.readdirSync(path.join(dir, sub)).filter((f) => /^golden-.*\.json$/.test(f)).map((f) => (sub ? `${sub}/${f}` : f)));
        const listed = new Set([...manifest.sources, ...manifest.excluded].map((s) => s.file));
        expect(golden.filter((f) => !listed.has(f))).toEqual([]);
        expect(golden.length).toBeGreaterThan(0);
    });

    test('작업유형마다 세 분할이 모두 있고, 세 표면이 모두 봉인에 있다', () => {
        for (const taskType of RSI_TASK_TYPES) {
            for (const split of ['pilot', 'sealed', 'anchor']) {
                expect({ taskType, split, has: manifest.cases.some((c) => c.taskType === taskType && c.split === split) }).toEqual({ taskType, split, has: true });
            }
        }
        expect(new Set(manifest.cases.filter((c) => c.split === 'sealed').map((c) => c.surface))).toEqual(new Set(['agent_task', 'chat', 'code_agent']));
    });
});

test('caseHash — id 와 키 순서는 보지 않고 내용만 본다', () => {
    const a = caseHash({ id: 'x', goal: 'g', spec: { id: 'x', requiredTools: ['bash'] } });
    expect(caseHash({ spec: { requiredTools: ['bash'], id: 'y' }, goal: 'g', id: 'y' })).toBe(a);
    expect(caseHash({ id: 'x', goal: 'g2', spec: { id: 'x', requiredTools: ['bash'] } })).not.toBe(a);
    expect(caseHash({ id: 'x', goal: 'g', spec: { id: 'x', requiredTools: ['python'] } })).not.toBe(a);
});

describe('탐색 통로', () => {
    test('탐색 케이스만, 본문과 함께 돌려준다', () => {
        const cases = loadPilotCases();
        expect(cases.map((c) => c.key).sort()).toEqual(keysOf('pilot').sort());
        expect(cases.every((c) => Boolean(c.payload.case))).toBe(true);
    });

    test('표면·작업유형으로 고른다', () => {
        expect(new Set(loadPilotCases({ surfaces: ['agent_task'] }).map((c) => c.surface))).toEqual(new Set(['agent_task']));
        expect(new Set(loadPilotCases({ taskTypes: ['chat-response'] }).map((c) => c.taskType))).toEqual(new Set(['chat-response']));
    });

    test('봉인·앵커 케이스를 지목해도 본문이 나오지 않고, 없는 케이스와 구분되지 않는다', () => {
        const message = (key: string): string => {
            try {
                getPilotCase(key);
            } catch (e) {
                expect(e).toBeInstanceOf(HoldoutAccessError);
                return (e as Error).message.replace(key, '');
            }
            throw new Error(`열렸다: ${key}`);
        };
        const unknown = message('response:does-not-exist');
        for (const split of HOLDOUT_SPLITS) expect(message(keysOf(split)[0])).toBe(unknown);
        expect(getPilotCase(keysOf('pilot')[0]).key).toBe(keysOf('pilot')[0]);
    });
});

describe('봉인 열기', () => {
    const access: HoldoutAccess = { exposedTo: HOLDOUT_EVALUATOR, purpose: '봉인 평가', exposure: 'evaluation', candidateId: 'c1', runId: 'r1' };
    const recorder = () => {
        const rows: HoldoutExposure[] = [];
        return { rows, record: async (entries: readonly HoldoutExposure[]) => { rows.push(...entries); } };
    };
    afterEach(() => jest.restoreAllMocks());

    test('읽은 케이스를 모두, 누가·무엇 때문에 읽었는지와 함께 적는다', async () => {
        const ledger = recorder();
        const cases = await openHoldoutCases('sealed', access, ledger, { surfaces: ['chat'] });
        expect(cases.length).toBeGreaterThan(0);
        expect(cases.every((c) => c.surface === 'chat' && keysOf('sealed').includes(c.key))).toBe(true);
        expect(ledger.rows).toEqual(cases.map((c) => ({
            split: 'sealed', caseId: c.key, caseHash: c.hash, exposedTo: HOLDOUT_EVALUATOR, exposure: 'evaluation', purpose: '봉인 평가', candidateId: 'c1', runId: 'r1',
        })));
    });

    test('원장에 적지 못하면 열지 않는다', async () => {
        await expect(openHoldoutCases('anchor', access, { record: () => Promise.reject(new Error('DB 없음')) })).rejects.toThrow('DB 없음');
    });

    test('평가 실행기가 아니면 평가 노출로 적을 수 없다 — 본문을 본 것으로 적어야 한다', async () => {
        const ledger = recorder();
        await expect(openHoldoutCases('sealed', { ...access, exposedTo: 'proposer' }, ledger)).rejects.toThrow(HoldoutAccessError);
        expect(ledger.rows).toEqual([]);
        await openHoldoutCases('sealed', { ...access, exposedTo: 'reviewer', exposure: 'disclosure' }, ledger);
        expect(ledger.rows.length).toBe(keysOf('sealed').length);
    });

    test.each([['누가', { exposedTo: ' ' }], ['목적', { purpose: '' }]])('%s 를 비우면 거절한다', async (_name, patch) => {
        const ledger = recorder();
        await expect(openHoldoutCases('sealed', { ...access, ...patch }, ledger)).rejects.toThrow(HoldoutAccessError);
        expect(ledger.rows).toEqual([]);
    });

    test('봉인한 뒤 내용이 바뀐 케이스가 있으면 하나도 열지 않는다', async () => {
        const target = keysOf('sealed')[0];
        jest.spyOn(splitManifest, 'loadSplitManifest').mockReturnValue({ ...manifest, cases: manifest.cases.map((c) => (c.key === target ? { ...c, hash: '0'.repeat(64) } : c)) });
        const ledger = recorder();
        await expect(openHoldoutCases('sealed', access, ledger)).rejects.toThrow(target);
        expect(ledger.rows).toEqual([]);
    });
});

test('renderCapacity — 합계 줄에 부족분을 더한다', () => {
    const text = renderCapacity([
        { taskType: 'agent-task', pilot: 1, sealed: 2, anchor: 1, target: 5, shortage: 3 },
        { taskType: 'safety', pilot: 1, sealed: 4, anchor: 1, target: 4, shortage: 0 },
    ]);
    expect(text).toMatch(/합계\s+탐색 2 · 봉인 6 · 앵커 2 · 봉인 목표 9 · 부족 3/);
});
