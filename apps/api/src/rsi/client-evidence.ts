/**
 * 클라이언트가 올린 증거 — 믿지 않는 입력이다. 모양이 맞는 것만 골라 원장(evidence-ledger)에 넘기고, 마스킹은 원장이 다시 한다.
 *
 * 받는 표면은 code_agent 뿐이다. 에이전트 작업과 채팅은 서버가 직접 모으므로, 클라이언트 말로 그 기록을 섞지 않는다.
 *
 * @module rsi/client-evidence
 */
import { z } from 'zod';
import { getConfig } from '../config/env';
import { RSI_EVIDENCE } from '../config/rsi';
import { appendEvidence } from './evidence-ledger';
import { EVIDENCE_OUTCOMES, EVIDENCE_SCOPE_TYPES, EVIDENCE_SIGNAL_TYPES, type EvidenceEvent } from './evidence-types';

/** 클라이언트가 증거를 올리고 지침을 받는 표면 */
export const CLIENT_SURFACES = ['code_agent'] as const;

/** 클라이언트 이름 — 증거와 지침이 같은 규칙을 쓴다 */
export const clientName = z.string().regex(/^[a-z][a-z0-9-]{0,31}$/);
const reference = z.string().trim().max(RSI_EVIDENCE.ID_MAX_CHARS).nullish();

/** 저장소는 해시만 받는다 — 경로나 이름이 범위 id 로 들어오지 않게 */
const REPO_HASH_RE = /^(?:sha256:)?[0-9a-f]{16,64}$/;
/** 그 밖의 범위는 식별자 — 빈칸·따옴표·꺾쇠, 절대 경로는 받지 않는다 */
const SCOPE_ID_RE = /^[\w.:@+-][\w.:@+/-]*$/;

/** 이벤트 하나 — 모르는 필드는 버린다(새 클라이언트가 필드를 더해도 끊기지 않게) */
const eventSchema = z.object({
    ts: z.iso.datetime({ offset: true }),
    signal_type: z.enum(EVIDENCE_SIGNAL_TYPES),
    outcome: z.enum(EVIDENCE_OUTCOMES),
    surface: z.enum(CLIENT_SURFACES),
    scope: z.object({ type: z.enum(EVIDENCE_SCOPE_TYPES), id: z.string().max(RSI_EVIDENCE.ID_MAX_CHARS) })
        .refine((s) => (s.type === 'repo' ? REPO_HASH_RE : SCOPE_ID_RE).test(s.id)),
    agent_id: reference,
    model_id: reference,
    task_ref: reference,
    detail: z.record(z.string(), z.unknown()).optional(),
});

/** 묶음 — 이벤트는 하나씩 따로 검사하므로 여기서는 개수만 본다 */
export const clientEvidenceSchema = z.object({
    client: clientName,
    client_version: z.string().regex(/^[\w.+-]{1,64}$/),
    events: z.array(z.unknown()).min(1).max(RSI_EVIDENCE.CLIENT_BATCH_MAX),
});
export type ClientEvidenceBatch = z.infer<typeof clientEvidenceSchema>;

/** PURE: 올라온 이벤트 하나 → 증거. 모양이 틀리면 null. */
export function toClientEvent(raw: unknown, sender: { userId: string; client: string; clientVersion: string }): EvidenceEvent | null {
    const parsed = eventSchema.safeParse(raw);
    if (!parsed.success) return null;
    const e = parsed.data;
    return {
        surface: e.surface, signalType: e.signal_type, outcome: e.outcome, scope: e.scope, ts: new Date(e.ts), source: 'client',
        userId: sender.userId, agentId: e.agent_id, modelId: e.model_id, taskRef: e.task_ref,
        payload: { ...e.detail, client: sender.client, client_version: sender.clientVersion },
        // 응답을 못 받은 클라이언트는 같은 묶음을 글자까지 같게 다시 보낸다
        dedupeKey: `client:${sender.userId}:${sender.client}:${JSON.stringify(e)}`,
    };
}

/**
 * 묶음을 저장한다. accepted 는 받아들인 수(이미 있던 것 포함 — 다시 보낼 필요가 없다는 뜻), dropped 는 버린 수다.
 * RSI_ENABLED 가 꺼져 있으면 전부 버린다. DB 오류는 던진다 — 클라이언트가 나중에 다시 보낸다.
 */
export async function acceptClientEvidence(userId: string, batch: ClientEvidenceBatch): Promise<{ accepted: number; dropped: number }> {
    if (!getConfig().rsi.enabled) return { accepted: 0, dropped: batch.events.length };
    const sender = { userId, client: batch.client, clientVersion: batch.client_version };
    const events = batch.events.map((raw) => toClientEvent(raw, sender)).filter((e) => e !== null);
    await appendEvidence(events);
    return { accepted: events.length, dropped: batch.events.length - events.length };
}
