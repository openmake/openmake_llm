/**
 * 클라이언트가 올린 증거 — 믿지 않는 입력이다. 모양이 맞는 것만 골라 원장(evidence-ledger)에 넘기고, 마스킹은 원장이 다시 한다.
 *
 * `detail` 은 정해진 필드만, 정해진 낱말·수·해시로만 받는다. 모르는 필드와 모양이 틀린 값은 버린다 — 대화·코드 조각이 들어올 길을 두지 않는다.
 * 받는 표면은 code_agent 뿐이다. 에이전트 작업과 채팅은 서버가 직접 모으므로, 클라이언트 말로 그 기록을 섞지 않는다.
 *
 * @module rsi/client-evidence
 */
import { z } from 'zod';
import { getConfig } from '../config/env';
import { RSI_EVIDENCE, RSI_GUIDANCE } from '../config/rsi';
import { getPool } from '../data/models/unified-database';
import { collectedSince, RsiCollectionRepository } from '../data/repositories/rsi-collection-repository';
import { CLIENT_SURFACES } from './client-limits';
import { collectingSince } from './collecting-since';
import { appendEvidence } from './evidence-ledger';
import { EVIDENCE_OUTCOMES, EVIDENCE_SCOPE_TYPES, EVIDENCE_SIGNAL_TYPES, type EvidenceEvent } from './evidence-types';
import { withheldGuidance } from './guidance';

/** 코드 에이전트의 에이전트 id — 범위 id 로 그대로 쓴다 */
export const CLIENT_AGENT_IDS = ['build', 'plan'] as const;
/** 끝난 까닭·실패의 갈래 — 여기 없는 낱말은 other 로 적는다 */
export const CLIENT_REASONS = [
    'answered', 'length_limit', 'empty_answer', 'step_limit', 'same_failure', 'api_error',
    'denied', 'timeout', 'bad_call', 'exit_code', 'no_file', 'edit_no_match', 'edit_ambiguous', 'other',
] as const;

/** 클라이언트 이름 — 증거와 지침이 같은 규칙을 쓴다 */
export const clientName = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);
const reference = z.string().trim().max(RSI_EVIDENCE.ID_MAX_CHARS).nullish();

/** 저장소·파일은 해시만 받는다 — 경로나 이름이 들어오지 않게 */
const HASH_RE = /^(?:sha256:)?[0-9a-f]{16,64}$/;
/** 그 밖의 범위는 식별자 — 빈칸·따옴표·꺾쇠, 절대 경로는 받지 않는다 */
const SCOPE_ID_RE = /^[\w.:@+-][\w.:@+/-]*$/;
/** 도구·프로그램·지침의 이름 — 글이 들어갈 자리가 아니다 */
const NAME_RE = /^[\w.:-]{1,64}$/;

const count = z.int().min(0).optional().catch(undefined);
const name = z.string().regex(NAME_RE).optional().catch(undefined);

/** 이벤트의 요약 — 틀린 값은 그 필드만 버린다. seconds 는 다르다: 시작한 때를 셈하는 값이라, 이것만 버리면 고지를 보기 전에 시작한 일이 지나간다 */
export const clientDetailSchema = z.object({
    /** 세션 안의 몇째 질문 / 그 질문 안의 몇째 이벤트 */
    question: count,
    n: count,
    tool: name,
    /** 명령이 부른 프로그램 — 클라이언트의 허용 목록에 있는 이름이거나 other */
    program: name,
    /** 다룬 파일의 해시 */
    target: z.string().regex(HASH_RE).optional().catch(undefined),
    reason: z.enum(CLIENT_REASONS).optional().catch('other'),
    exit_code: z.int().optional().catch(undefined),
    interactive: z.boolean().optional().catch(undefined),
    /** 멈춘 때 하던 일 — 도구 이름이거나 model */
    during: name,
    http_status: count,
    turns: count,
    tool_calls: count,
    tool_errors: count,
    denied: count,
    seconds: z.int().min(0).max(RSI_EVIDENCE.CLIENT_SECONDS_MAX).nullish(),
    /** 이 턴에 넣은 지침의 id */
    guidance_ids: z.array(z.string().regex(NAME_RE)).max(RSI_EVIDENCE.MAX_ENTRIES).optional().catch(undefined),
    /** 받았지만 상한을 넘어 넣지 못한 지침의 id */
    guidance_dropped_ids: z.array(z.string().regex(NAME_RE)).max(RSI_EVIDENCE.CLIENT_DROPPED_MAX).optional().catch(undefined),
    /** 그 지침들을 받은 답의 revision */
    guidance_revision: name,
});

const scopeIdFits = ({ type, id }: { type: string; id: string }): boolean => {
    if (type === 'repo') return HASH_RE.test(id);
    return type === 'agent' ? (CLIENT_AGENT_IDS as readonly string[]).includes(id) : SCOPE_ID_RE.test(id);
};

/** 이벤트 하나 — 모르는 필드는 버린다(새 클라이언트가 필드를 더해도 끊기지 않게) */
const eventSchema = z.object({
    /** 클라이언트가 이벤트를 만들 때 정한 UUID — 다시 보낼 때도 같다. 옛 클라이언트는 보내지 않는다 */
    id: z.uuid().optional(),
    ts: z.iso.datetime({ offset: true }),
    signal_type: z.enum(EVIDENCE_SIGNAL_TYPES),
    outcome: z.enum(EVIDENCE_OUTCOMES),
    surface: z.enum(CLIENT_SURFACES),
    scope: z.object({ type: z.enum(EVIDENCE_SCOPE_TYPES), id: z.string().max(RSI_EVIDENCE.ID_MAX_CHARS) })
        .refine(scopeIdFits),
    agent_id: z.enum(CLIENT_AGENT_IDS).nullish().catch(null),
    model_id: reference,
    task_ref: reference,
    detail: clientDetailSchema.optional(),
});

/** 묶음 — 이벤트는 하나씩 따로 검사하므로 여기서는 개수만 본다 */
export const clientEvidenceSchema = z.object({
    client: clientName,
    client_version: z.string().regex(/^[\w.+-]{1,64}$/),
    /** 보낸 때 — `ts` 와 같은 시계로 적는다. 틀리면 묶음을 거절한다. 무시하면 고지를 보기 전에 시작한 일이 지나간다 */
    sent_at: z.iso.datetime({ offset: true }).nullish(),
    events: z.array(z.unknown()).min(1).max(RSI_EVIDENCE.CLIENT_BATCH_MAX),
});
export type ClientEvidenceBatch = z.infer<typeof clientEvidenceSchema>;

/** PURE: 클라이언트의 시계가 앞선 만큼(밀리초). 늦거나 보낸 때를 모르면 0 — 늦은 시계는 시작을 이르게 보여 버리는 쪽이라 그대로 둔다 */
export const clockAhead = (sentAt: string | null | undefined, now: Date): number => (sentAt ? Math.max(0, Date.parse(sentAt) - now.getTime()) : 0);

/** PURE: 올라온 이벤트 하나 → 증거. 모양이 틀리면 null. 시계가 앞선 만큼(aheadMs) 당기고, 그래도 앞선 시각은 지금으로 자른 뒤에 걸린 시간을 뺀다. */
export function toClientEvent(raw: unknown, sender: { userId: string; client: string; clientVersion: string }, now: Date = new Date(), aheadMs = 0): EvidenceEvent | null {
    const parsed = eventSchema.safeParse(raw);
    if (!parsed.success) return null;
    const e = parsed.data;
    const ts = new Date(Math.min(Date.parse(e.ts) - aheadMs, now.getTime()));
    return {
        // 걸린 시간을 알리면 그만큼 앞이 시작한 때다
        surface: e.surface, signalType: e.signal_type, outcome: e.outcome, scope: e.scope, ts, startedAt: new Date(ts.getTime() - (e.detail?.seconds ?? 0) * 1000), source: 'client',
        userId: sender.userId, agentId: e.agent_id, modelId: e.model_id, taskRef: e.task_ref,
        payload: { ...e.detail, client: sender.client, client_version: sender.clientVersion },
        // 응답을 못 받은 클라이언트는 같은 묶음을 다시 보낸다. id 가 있으면 그것으로, 없으면 내용으로 겹침을 거른다
        dedupeKey: e.id ? `client:${sender.userId}:id:${e.id.toLowerCase()}` : `client:${sender.userId}:${sender.client}:${JSON.stringify(e)}`,
    };
}

/** 너무 길어 서버가 내려 주지 않은 지침을 끝난 질문의 넘침에 더한다 — 클라이언트는 받은 적이 없어 알릴 수 없다. 적지 않으면 승격했는데 실리지 않는 것을 아무도 모른다 */
async function withWithheld(userId: string, client: string, events: readonly EvidenceEvent[]): Promise<EvidenceEvent[]> {
    const found = new Map<string, Promise<readonly string[]>>();
    return Promise.all(events.map(async (e) => {
        if (e.signalType !== 'task_outcome') return e;
        const key = JSON.stringify([e.surface, e.agentId, e.modelId]);
        const lookup = found.get(key) ?? withheldGuidance({ userId, client, surface: e.surface, agentId: e.agentId, modelId: e.modelId });
        found.set(key, lookup);
        const withheld = await lookup;
        if (withheld.length === 0) return e;
        const { guidance_ids: ids = [], guidance_dropped_ids: told = [] } = e.payload as { guidance_ids?: string[]; guidance_dropped_ids?: string[] };
        return { ...e, payload: { ...e.payload, guidance_ids: ids, guidance_dropped_ids: [...new Set([...told, ...withheld])].slice(0, RSI_GUIDANCE.MAX_DROPPED_IDS) } };
    }));
}

/**
 * 묶음을 저장한다. accepted 는 받아들인 수(이미 있던 것 포함 — 다시 보낼 필요가 없다는 뜻), dropped 는 버린 수다.
 * RSI_ENABLED 가 꺼져 있거나, 사용자가 수집을 껐거나 고지를 보지 않았으면 전부 버린다(다시 켜거나 본 뒤에도 그전에 난 것은 버린다).
 * collecting 은 이 사용자의 신호를 지금 모으는가이다. 기능이 꺼져 있으면 설정을 읽지 않으므로 싣지 않는다. DB 오류는 던진다 — 클라이언트가 나중에 다시 보낸다.
 */
export async function acceptClientEvidence(userId: string, batch: ClientEvidenceBatch): Promise<{ accepted: number; dropped: number; collecting?: boolean }> {
    if (!getConfig().rsi.enabled) return { accepted: 0, dropped: batch.events.length };
    const sender = { userId, client: batch.client, clientVersion: batch.client_version };
    const now = new Date();
    const aheadMs = clockAhead(batch.sent_at, now);
    const [mine, since] = await Promise.all([new RsiCollectionRepository(getPool()).get(userId).then(collectedSince), collectingSince(getPool())]);
    const events = mine ? batch.events.map((raw) => toClientEvent(raw, sender, now, aheadMs))
        .filter((e): e is EvidenceEvent => e !== null && !((e.ts && e.ts < since) || (e.startedAt && e.startedAt < mine))) : [];
    await appendEvidence(await withWithheld(userId, batch.client, events));
    return { accepted: events.length, dropped: batch.events.length - events.length, collecting: mine !== null };
}
