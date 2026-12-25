/**
 * 후보의 계보 — 어느 루브릭과 어느 스킬 판에서 나왔고, 승인 뒤 어떤 단계를 거쳤는지를 간선으로 편다(관리자 상세의 lineage.edges).
 *
 * @module rsi/lineage
 */
export const LINEAGE_NODES = ['rubric', 'skill_version', 'candidate', 'step'] as const;
export const LINEAGE_KINDS = ['proposed', 'revised', 'approved', 'moved', 'renewed', 'paused', 'resumed', 'demoted', 'consolidated', 'remeasured'] as const;

/** status 는 루브릭·후보의 지금 상태나 단계의 이름. 스킬 판에는 없다 */
export interface LineageNode { type: (typeof LINEAGE_NODES)[number]; id: string; status: string | null }
export interface LineageEdge { kind: (typeof LINEAGE_KINDS)[number]; from: LineageNode; to: LineageNode; at: Date | string; by: string | null; reason: string | null }

interface CandidateNode { id: string; status: string; created_at: Date }
/** 후보가 다른 후보를 이은 일 — 여러 지침을 하나로 합쳤거나(from 은 원본들), 판정이 낡아 같은 글을 새 후보로 다시 재거나 */
interface Succession { at: Date | string; by: string; note: string | null; from: ReadonlyArray<Pick<CandidateNode, 'id' | 'status'>>; to: Pick<CandidateNode, 'id' | 'status'> }
interface HistoryItem { step: string; by: string; at: string; reason: string | null; event?: 'paused' | 'resumed' | null }

const kindOf = (item: HistoryItem, previous: HistoryItem | undefined): LineageEdge['kind'] =>
    item.event ? item.event : item.step === 'demoted' ? 'demoted' : !previous ? 'approved' : previous.step === item.step ? 'renewed' : 'moved';

/**
 * PURE: 간선 목록. 루브릭 → 그 루브릭에서 나온 후보들(이 후보 말고도), 고칠 스킬 판 → 이 후보, 이 후보 → 승격 단계, 합치기의 원본 → 결과, 낡은 후보 → 다시 재는 후보 순서다.
 * 같은 단계를 두 번 거칠 수 있어 단계 노드의 id 는 이력의 순번이다.
 */
export function lineageEdges(p: {
    rubric: { id: string; status: string };
    candidate: CandidateNode & { target: string | null; parent_version: string | null };
    siblings: readonly CandidateNode[];
    history: readonly HistoryItem[];
    merges?: readonly Succession[];
    remeasures?: readonly Succession[];
}): LineageEdge[] {
    const { candidate: c } = p;
    const rubric: LineageNode = { type: 'rubric', id: p.rubric.id, status: p.rubric.status };
    const node = ({ id, status }: Pick<CandidateNode, 'id' | 'status'>): LineageNode => ({ type: 'candidate', id, status });
    const step = (i: number): LineageNode => (i < 0 ? node(c) : { type: 'step', id: String(i), status: p.history[i].step });
    const succession = (kind: LineageEdge['kind'], list: readonly Succession[] = []): LineageEdge[] =>
        list.flatMap((m) => m.from.map((o) => ({ kind, from: node(o), to: node(m.to), at: m.at, by: m.by, reason: m.note })));
    return [
        ...[...p.siblings].sort((a, b) => Number(a.id) - Number(b.id)).map((s): LineageEdge => ({ kind: 'proposed', from: rubric, to: node(s), at: s.created_at, by: null, reason: null })),
        ...(c.parent_version ? [{ kind: 'revised' as const, from: { type: 'skill_version' as const, id: `${c.target ?? ''}@${c.parent_version}`, status: null }, to: node(c), at: c.created_at, by: null, reason: null }] : []),
        ...p.history.map((h, i): LineageEdge => ({ kind: kindOf(h, p.history[i - 1]), from: step(i - 1), to: step(i), at: h.at, by: h.by, reason: h.reason })),
        ...succession('consolidated', p.merges),
        ...succession('remeasured', p.remeasures),
    ];
}
