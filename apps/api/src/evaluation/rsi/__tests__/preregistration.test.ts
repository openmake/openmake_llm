/** 사전 등록 — 무엇을 등록하고, 언제 봉인을 막는가. DB 는 쓰지 않는다. */
import { RSI_GATE } from '../../../config/rsi-gate';
import type { Preregistration } from '../../../rsi/gate';
import type { RsiCandidate } from '../candidate';
import { createPreregistration, registrationTerms, type RegistrationStore } from '../preregistration';
import { createPlan, planHash, type PlanInput } from '../staged-evaluation';

const candidate: RsiCandidate = { id: '12', rubricId: '3', surfaces: ['agent_task'], instruction: '확인하고 답한다' };
const model = { id: 'm', version: '1' };
const input: PlanInput = { models: { pilot: { id: 'small', version: '9' }, holdout: model }, prompts: { baseline: 'b', candidate: 'c' }, ring0Hash: 'ring0' };
const plan = createPlan(candidate, input);

/** 후보마다 한 번만 등록되는 저장소 */
function setup(stored: Partial<{ rubricId: string; surface: string; content: string }> | null = {}, decided = false) {
    const rows = new Map<string, Preregistration>();
    const store: RegistrationStore = {
        candidates: { getForGate: jest.fn(async () => stored && { rubricId: '3', surface: 'agent_task', content: candidate.instruction, ...stored }) },
        gate: {
            register: async (id, terms) => {
                if (decided || rows.has(id)) return false;
                rows.set(id, { ...terms, candidateHash: 'h', registeredAt: '2026-12-25T00:00:00.000Z' });
                return true;
            },
            getRegistration: async (id) => rows.get(id) ?? null,
        },
    };
    return { rows, store, preregister: createPreregistration(store, 'admin') };
}

test('계획의 봉인 조건과 게이트의 기준을 등록한다', async () => {
    const { rows, preregister } = setup();
    await preregister(candidate, plan);
    expect(rows.get('12')).toMatchObject({
        protocolHash: planHash(plan), splitManifestHash: plan.splitManifestHash, baselinePromptHash: 'b', candidatePromptHash: 'c',
        modelId: 'm', modelVersion: '1', seed: plan.seed, repeats: plan.holdout.repeats, ring0Hash: 'ring0',
        thresholds: { margin: RSI_GATE.MARGIN, anchorMargin: RSI_GATE.MAX_ANCHOR_MARGIN, minSealedCases: RSI_GATE.MIN_SEALED_CASES },
    });
});

test('같은 조건이면 있던 등록을 쓰고, 하나라도 다르면 막는다 — 등록은 고칠 수 없다', async () => {
    const { rows, preregister } = setup();
    await preregister(candidate, plan);
    const first = rows.get('12');
    await preregister(candidate, plan);
    await expect(preregister(candidate, createPlan(candidate, { ...input, seed: 5 }))).rejects.toThrow(/이미 등록한 조건과 다르다\(protocolHash, seed\)/);
    expect(rows.get('12')).toBe(first);
});

test('더 엄한 임계값으로 먼저 등록해 두었으면 그것을 쓴다', async () => {
    const { rows, preregister } = setup();
    const terms = registrationTerms(plan);
    rows.set('12', { ...terms, thresholds: { ...terms.thresholds, minSealedCases: 60 }, candidateHash: 'h', registeredAt: 'x' });
    await expect(preregister(candidate, plan)).resolves.toBeUndefined();
});

test.each([
    ['후보 표에 없다', null, /후보 표에 없는 후보다\(12\)/],
    ['글이 다르다', { content: '확인하고 답한다 ' }, /글이 다르다/],
    ['표면이 다르다', { surface: 'chat' }, /표면\(chat\)/],
    ['루브릭을 다르게 적었다', { rubricId: '4' }, /루브릭\(4\)/],
])('게이트가 물릴 후보는 등록하지 않는다 — %s', async (_name, stored, message) => {
    const { rows, preregister } = setup(stored);
    await expect(preregister(candidate, plan)).rejects.toThrow(message);
    expect(rows.size).toBe(0);
});

test('후보 표의 id 모양이 아니면 DB 에 묻지 않는다', async () => {
    const { store, preregister } = setup();
    await expect(preregister({ ...candidate, id: 'my-draft' }, plan)).rejects.toThrow(/후보 표에 없는/);
    expect(store.candidates.getForGate).not.toHaveBeenCalled();
});

test('이미 결정된 후보와 Ring 0 해시가 없는 계획은 등록할 수 없다', async () => {
    await expect(setup({}, true).preregister(candidate, plan)).rejects.toThrow(/이미 결정된 후보/);
    await expect(setup().preregister(candidate, createPlan(candidate, { ...input, ring0Hash: null }))).rejects.toThrow(/Ring 0/);
});
