/**
 * 임베딩 모델(text.embed)을 최근에 부른 결과 — 막힌 것을 로그뿐 아니라 그 사용자의 설정 화면에도 보이려고 남긴다.
 *
 * text-embed 의 거절·막힘 기억은 다시 부를 때까지만(몇 분) 남으므로, 나중에 설정을 연 사용자에게는 이미 지워져 있다. 여기서는 다음에
 * 성공할 때까지(늦어도 EMBED_STATUS_TTL_MS) 남긴다. 열쇠는 행위자와 모델이고, 키를 바꾸면 앞의 기록은 쓰지 않는다. 키 원문·공급자의
 * 응답 본문은 담지 않는다. 프로세스 메모리의 값이라 재시작하면 처음부터다. 서버 키의 모델이 막혀 있으면 since 는 같은 모델을 먼저 부른
 * 사람이 막힌 시각일 수 있다(누구인지는 넘어오지 않는다).
 *
 * @module services/orchestrator/embed-health
 */
import { createHash } from 'crypto';
import type { EmbedModelProblemReason } from '@openmake/shared-types';
import { CAPABILITY_LIMITS } from '../../config/capabilities';

/** 누가 어떤 모델·키로 부르는가(TextEmbedTarget 의 일부) */
export interface EmbedSubject {
    actorUserId?: string;
    modelKey: string;
    target: { headers: Record<string, string> };
}

export interface EmbedProblem {
    reason: EmbedModelProblemReason;
    /** 마지막 성공 뒤 처음 실패한 시각(ms) */
    since: number;
    /** 이때까지 부르지 않는다(ms) — 쉬지 않는 실패면 없다 */
    until?: number;
}

interface Health { key: string; at: number; problem?: EmbedProblem }

/** `${행위자}\u0000${modelKey}` → 마지막 결과 */
const healthBySubject = new Map<string, Health>();

/**
 * 키 지문 = 해석된 인증 헤더의 SHA-256 앞 16자(평문 키는 메모에 남기지 않는다). 해석은 매 호출 키를 새로 복호화하므로
 * 사용자가 키를 교체하면 지문이 달라진다.
 */
export function keyFingerprint(headers: Record<string, string>): string {
    const canonical = JSON.stringify(Object.keys(headers).sort().map((k) => [k, headers[k]]));
    return createHash('sha256').update(canonical).digest('hex').slice(0, 16);
}

const subjectKey = (s: EmbedSubject): string => `${s.actorUserId}\u0000${s.modelKey}`;
const expired = (h: Health, now: number): boolean => now - h.at >= CAPABILITY_LIMITS.EMBED_STATUS_TTL_MS;

/**
 * 쉬는 동안(until 전)에는 언제까지 쉬는지 모르는 결과로 덮지 않는다 — 막히기 전에 보낸 호출이 늦게 끝나도 다음 호출은 여전히 걸러진다.
 * 답이 없어 쉬는 것(timeout)은 도구 선별만 쉬고 다른 기능은 계속 부르므로, 성공하면 모델이 답한 것으로 고친다.
 */
function save(s: EmbedSubject, problem: EmbedProblem | undefined): void {
    const now = Date.now();
    for (const [k, h] of healthBySubject) if (expired(h, now)) healthBySubject.delete(k);
    const last = embedHealth(s)?.problem;
    if (problem?.until === undefined && (last?.until ?? 0) > now && (problem || last?.reason !== 'timeout')) return;
    healthBySubject.set(subjectKey(s), { key: keyFingerprint(s.target.headers), at: now, problem });
}

/** 성공 — 쉬는 중이 아니면 앞의 문제를 지운다. 사용자가 없는 호출은 보일 사람이 없어 남기지 않는다 */
export function noteEmbedOk(s: EmbedSubject): void {
    if (s.actorUserId) save(s, undefined);
}

/** 실패, 또는 최근 실패 때문에 부르지 않음(at = 그 실패의 시각). 이어지는 실패면 처음 시각을 지킨다 */
export function noteEmbedProblem(s: EmbedSubject, p: { reason: EmbedModelProblemReason; at?: number; until?: number }): void {
    if (!s.actorUserId) return;
    save(s, { reason: p.reason, since: embedHealth(s)?.problem?.since ?? p.at ?? Date.now(), until: p.until });
}

/** 마지막 결과 — 부른 적이 없거나, 오래됐거나, 그 뒤로 키가 바뀌었으면 undefined */
export function embedHealth(s: EmbedSubject): { problem?: EmbedProblem } | undefined {
    const h = healthBySubject.get(subjectKey(s));
    return h && !expired(h, Date.now()) && h.key === keyFingerprint(s.target.headers) ? h : undefined;
}

/** 테스트용 초기화 */
export function clearEmbedHealth(): void {
    healthBySubject.clear();
}
