/** 함께 싣는 지침 — 무엇을 읽고 무엇을 빼는지, 계획과 해시에 어떻게 남는지, 리포트가 혼자 잰 결과임을 말하는지. 실제로 실리는 글은 arm-probe.test 가 본다. */
import { RSI_GUIDANCE } from '../../../config/rsi';
import type { GuidanceItem } from '../../../rsi/guidance';
import { parseCandidate, type RsiCandidate } from '../candidate';
import { besideCandidate, plannedGuidance, readCompanions, renderGuidance, type Companions } from '../companion-guidance';
import { createPlan, planHash, type PlanInput } from '../staged-evaluation';

const candidate: RsiCandidate = { id: 'c1', rubricId: 'r1', surfaces: ['chat'], instruction: '확인하고 답한다.' };
const item = (id: string, text: string): GuidanceItem => ({ id, kind: 'prompt', scope: { type: 'model', id: 'm' }, text, expires_at: '2999-01-01T00:00:00.000Z', stage: 'active' });
const companions = (chat: GuidanceItem[]): Companions => ({ agent_task: [], chat, code_agent: [] });
const input: PlanInput = { models: { pilot: { id: 'm', version: '1' }, holdout: { id: 'm', version: '1' } }, prompts: { baseline: 'b', candidate: 'c' } };

test('모두에게 적용 중인 것만 읽고, 이미 승격된 후보 자신의 글은 기준에서 뺀다', async () => {
    const listApplicable = jest.fn(async (p: { surface: string }) => ({ chat: [item('1', '다른 지침'), item('2', '확인하고  답한다')], agent_task: [item('3', '작업 지침')], code_agent: [item('4', '코드 지침')] })[p.surface] ?? []);
    const read = await readCompanions({ listApplicable, listMergedOriginals: async () => [] } as never, candidate);
    expect(read).toEqual({ agent_task: [item('3', '작업 지침')], chat: [item('1', '다른 지침')], code_agent: [item('4', '코드 지침')] });
    for (const [args] of listApplicable.mock.calls) expect(args).toMatchObject({ userId: '', canaryStages: [], limit: RSI_GUIDANCE.MAX_ROWS });
});

test('후보가 합쳐서 대신하는 원본에 표시하고, 계획과 리포트에도 적는다', async () => {
    const listApplicable = async (p: { surface: string }) => (p.surface === 'chat' ? [item('1', '원본'), item('2', '남는 지침')] : []);
    const listMergedOriginals = jest.fn(async () => ['1', '9']);
    const read = await readCompanions({ listApplicable, listMergedOriginals } as never, candidate);
    expect(listMergedOriginals).toHaveBeenCalledWith('c1');
    expect(read.chat).toEqual([{ ...item('1', '원본'), replaced: true }, item('2', '남는 지침')]);
    expect(besideCandidate(read.chat).map((i) => i.id)).toEqual(['2']);
    const planned = plannedGuidance(read);
    expect(planned).toMatchObject({ items: [{ id: '1', replaced: true }, { id: '2' }] });
    expect(renderGuidance(planned)).toMatch(/chat#1\(후보가 대신함\), chat#2/);
});

test('무엇과 함께 재는지가 계획의 해시에 들어가고, 계획에는 글이 아니라 글의 해시만 남는다', () => {
    const planWith = (c?: Companions) => createPlan(candidate, { ...input, companions: c });
    const alone = planWith();
    const together = planWith(companions([item('1', '다른 지침')]));
    expect(alone.guidance).toEqual({ mode: 'alone' });
    expect(together.guidance).toEqual({ mode: 'with_active', items: [{ surface: 'chat', id: '1', contentHash: expect.stringMatching(/^[0-9a-f]{64}$/) }] });
    expect(JSON.stringify(together)).not.toContain('다른 지침');
    const hashes = [alone, together, planWith(companions([item('1', '고친 지침')])), planWith(companions([]))].map(planHash);
    expect(new Set(hashes).size).toBe(4);
});

test('리포트는 혼자 잰 결과인지 함께 잰 결과인지 말한다', () => {
    expect(renderGuidance({ mode: 'alone' })).toMatch(/혼자 잰 결과다/);
    expect(renderGuidance(plannedGuidance(companions([item('1', '가'), item('2', '나')])))).toMatch(/2개와 함께 잰 결과다\(chat#1, chat#2\)/);
    expect(renderGuidance(plannedGuidance(companions([])))).toMatch(/적용 중인 것이 없다/);
});

test('운영이 싣는 상한보다 긴 후보는 받지 않는다 — 승격해도 실리지 않는다', () => {
    const raw = (length: number) => ({ id: 'c1', rubricId: 'r1', surfaces: ['chat'], instruction: '가'.repeat(length) });
    expect(parseCandidate(raw(RSI_GUIDANCE.MAX_CHARS)).instruction).toHaveLength(RSI_GUIDANCE.MAX_CHARS);
    expect(() => parseCandidate(raw(RSI_GUIDANCE.MAX_CHARS + 1))).toThrow();
});
