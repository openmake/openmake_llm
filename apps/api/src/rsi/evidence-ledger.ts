/**
 * RSI 증거 원장 — 신호를 정규화·마스킹해 rsi_evidence 에 쌓는 유일한 곳.
 *
 * - RSI_ENABLED 가 꺼져 있으면 아무것도 쓰지 않고, 부르는 쪽이 넘긴 조립 함수도 실행하지 않는다.
 * - 실행 중인 작업·채팅에서는 recordEvidence 를 쓴다: 기다리지 않고, 어떤 실패도 밖으로 던지지 않는다.
 * - 사용자를 모르는 신호는 받지 않는다: 로그인하지 않은 방문자에게는 고지를 보일 길도, 끄고 지울 길도 없다. 에이전트 작업은 예약·트리거로 돌아도 늘 주인이 있다.
 * - 평가 실행의 채팅은 받지 않는다(config/evaluation-run). 평가가 만든 에이전트 작업은 수집 질의가 뺀다.
 * - 본문은 저장하지 않는다. 원본은 task_ref 가 가리키는 기존 표에 있다.
 *
 * @module rsi/evidence-ledger
 */
import { createHash } from 'node:crypto';
import { getConfig } from '../config/env';
import { isEvalChatUserId } from '../config/evaluation-run';
import { RSI_EVIDENCE } from '../config/rsi';
import { getPool } from '../data/models/unified-database';
import { RsiEvidenceRepository } from '../data/repositories/rsi-evidence-repository';
import { createLogger } from '../utils/logger';
import { isPersistableUserId } from '../utils/user-id-validation';
import { maskEvidencePayload, maskEvidenceText } from './evidence-mask';
import type { EvidenceEvent, EvidenceRow } from './evidence-types';

const logger = createLogger('RsiEvidence');

/** 키 순서와 무관하게 같은 값이면 같은 글이 되는 직렬화 */
function canonical(value: unknown): string {
    if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`;
    if (value && typeof value === 'object') {
        return `{${Object.entries(value).sort(([a], [b]) => (a < b ? -1 : 1)).map(([k, v]) => `${JSON.stringify(k)}:${canonical(v)}`).join(',')}}`;
    }
    return JSON.stringify(value) ?? 'null';
}

const sha256 = (text: string): string => createHash('sha256').update(text).digest('hex');

/** 서버와 화면이 만드는 번호의 모양 */
const UUID_RE = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

function identifier(value: string | null | undefined): string | null {
    const trimmed = value?.trim();
    return trimmed ? maskEvidenceText(trimmed, RSI_EVIDENCE.ID_MAX_CHARS) : null;
}

/** 원본을 가리키는 번호. 값 전체가 UUID 면 그대로 둔다 — 안의 숫자 줄이 전화번호로 보여 가려지면 그 답의 반응을 잇지 못한다 */
const reference = (value: string | null | undefined): string | null => (value && UUID_RE.test(value) ? value : identifier(value));

/** PURE: 이벤트 → 저장할 행. 마스킹하고 같은 종류를 묶는 지문을 붙인다(작업 참조·시각과 INSTANCE_KEYS 는 지문에서 뺀다). 시작한 때가 시각이 아니면 고지를 본 뒤의 일인지 가를 수 없어 null. */
export function toEvidenceRow(event: EvidenceEvent, now: Date = new Date()): EvidenceRow | null {
    if (event.startedAt && Number.isNaN(event.startedAt.getTime())) return null;
    const masked = maskEvidencePayload(event.payload);
    const messageId = event.payload?.message_id;
    const payload = typeof messageId === 'string' && 'message_id' in masked ? { ...masked, message_id: reference(messageId) } : masked;
    const instanceKeys: readonly string[] = RSI_EVIDENCE.INSTANCE_KEYS;
    const kind = Object.fromEntries(Object.entries(payload).filter(([key]) => !instanceKeys.includes(key)));
    const scopeId = identifier(event.scope.id) ?? 'unknown';
    const agentId = identifier(event.agentId);
    const ts = event.ts && !Number.isNaN(event.ts.getTime()) && event.ts <= now ? event.ts : now;
    return {
        ts: ts.toISOString(),
        started_at: (event.startedAt && event.startedAt < ts ? event.startedAt : ts).toISOString(),
        user_id: event.userId ?? null,
        surface: event.surface,
        source: event.source ?? 'server',
        signal_type: event.signalType,
        outcome: event.outcome,
        scope_type: event.scope.type,
        scope_id: scopeId,
        agent_id: agentId,
        model_id: identifier(event.modelId),
        task_ref: reference(event.taskRef),
        masked_payload: payload,
        hash: sha256(canonical([event.surface, event.signalType, event.outcome, event.scope.type, scopeId, agentId, kind])),
        // 열쇠에는 외부 값(메시지 id 등)이 섞인다 — 원문 대신 해시만 남긴다
        dedupe_key: event.dedupeKey ? sha256(event.dedupeKey) : null,
    };
}

/** 증거를 저장하고 새로 들어간 행 수를 돌려준다. 꺼져 있으면 0. DB 오류는 던진다 — 기다리는 쪽(수집기·API)이 처리한다. */
export async function appendEvidence(events: readonly EvidenceEvent[], repo?: RsiEvidenceRepository): Promise<number> {
    if (!getConfig().rsi.enabled) return 0;
    const kept = events.filter((e) => isPersistableUserId(e.userId) && !isEvalChatUserId(e.userId));
    if (kept.length === 0) return 0;
    return (repo ?? new RsiEvidenceRepository(getPool())).insertMany(kept.flatMap((e) => toEvidenceRow(e) ?? []));
}

/** 실행 경로에서 부르는 기록 — 기다리지 않고 던지지 않는다. 이벤트 조립도 꺼져 있으면 하지 않는다. */
export function recordEvidence(build: () => EvidenceEvent[] | Promise<EvidenceEvent[]>): void {
    if (!getConfig().rsi.enabled) return;
    void (async () => {
        try {
            await appendEvidence(await build());
        } catch (e) {
            logger.warn(`증거 기록 실패(무시): ${e instanceof Error ? e.message : String(e)}`);
        }
    })();
}
