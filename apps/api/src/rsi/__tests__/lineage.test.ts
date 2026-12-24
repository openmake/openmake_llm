import { lineageEdges } from '../lineage';

const at = new Date('2027-01-01T00:00:00Z');
const own = { id: '12', status: 'canary', created_at: at, target: null, parent_version: null };
const rubric = { id: '4', status: 'accepted' };
const short = (edges: ReturnType<typeof lineageEdges>) => edges.map((e) => [e.kind, `${e.from.type}:${e.from.id}`, `${e.to.type}:${e.to.id}`, e.to.status]);

it('같은 루브릭에서 나온 후보를 번호 순서로 잇는다 — 물린 것도 남는다', () => {
    const siblings = [own, { id: '9', status: 'rejected', created_at: at }];
    expect(short(lineageEdges({ rubric, candidate: own, siblings, history: [] }))).toEqual([['proposed', 'rubric:4', 'candidate:9', 'rejected'], ['proposed', 'rubric:4', 'candidate:12', 'canary']]);
});

it('스킬 개정은 고칠 판을 부모로 잇는다', () => {
    const candidate = { ...own, target: 'pdf', parent_version: 'abc' };
    expect(short(lineageEdges({ rubric, candidate, siblings: [], history: [] }))).toEqual([['revised', 'skill_version:pdf@abc', 'candidate:12', 'canary']]);
});

it('승격 이력은 거친 순서대로 이어지고, 같은 단계를 다시 거쳐도 노드가 겹치지 않는다', () => {
    const history = ['approved', 'canary:admin', 'canary:opt_in', 'canary:admin', 'canary:admin', 'demoted'].map((step, i) => ({ step, by: `b${i}`, at: `t${i}`, reason: i ? `r${i}` : null }));
    const edges = lineageEdges({ rubric, candidate: own, siblings: [], history });
    expect(short(edges)).toEqual([
        ['approved', 'candidate:12', 'step:0', 'approved'], ['moved', 'step:0', 'step:1', 'canary:admin'], ['moved', 'step:1', 'step:2', 'canary:opt_in'],
        ['moved', 'step:2', 'step:3', 'canary:admin'], ['renewed', 'step:3', 'step:4', 'canary:admin'], ['demoted', 'step:4', 'step:5', 'demoted'],
    ]);
    expect(edges.at(-1)).toMatchObject({ by: 'b5', at: 't5', reason: 'r5' });
});

it('멈춤과 재개는 단계를 옮긴 것이나 기간을 늘린 것과 구분한다', () => {
    const history = ([['approved', null], ['canary:admin', null], ['canary:admin', 'paused'], ['canary:admin', 'resumed'], ['canary:admin', null]] as const).map(([step, event], i) => ({ step, event, by: 'b', at: `t${i}`, reason: null }));
    expect(lineageEdges({ rubric, candidate: own, siblings: [], history }).map((e) => e.kind)).toEqual(['approved', 'moved', 'paused', 'resumed', 'renewed']);
});
