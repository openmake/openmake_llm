/**
 * 외부 도구 판정 기록(하네스 P1 작업 2) — 실제 사용 중 관찰한 "지원/미지원" 을 프로세스 안에만 잠시 기억한다.
 *
 * 범위(scope)는 사용자·전역, 키 지문, fullId, 엔드포인트·경로 버전, 직결·게이트웨이, 스트림 여부, 선택 방식으로 나눈다 —
 * 같은 모델이라도 다른 사용자의 키·다른 경로의 판정을 빌려 쓰지 않는다. 키 지문은 키 버전이 있으면 그 값, 없으면
 * 프로세스 전용 비밀로 계산한 HMAC 이다(원문 키와 HMAC 은 기록·로그에 남기지 않는다). 식별할 수 없으면 기억하지 않는다.
 *
 * - unknown 은 저장하지 않는다. 미지원 10분, 지원 60분(설정값), 최대 2,048건.
 * - 키가 바뀌면(같은 묶음에 다른 지문) 이전 항목을 지우고, 바뀌기 전에 시작한 요청의 늦은 응답은 무시한다.
 * - 다른 워커에는 공유되지 않는다 — 요청 시점의 판정은 각 요청이 따로 들고 간다(이 기록은 다음 요청의 참고일 뿐).
 * - 이 모듈은 아무것도 보내지 않는다. 별도 유료 자동 탐색은 없다(관리자 수동 검증만 합성 echo 도구로, 실행하지 않는다).
 *
 * @module services/external-tool-evidence
 */
import { createHash, createHmac, randomBytes } from 'node:crypto';
import { externalToolPolicy } from '../config/runtime-limits';
import type { ToolChoiceMode, ToolEvidence } from '../llm/external-tool-policy';

/** 비밀이 없는 범위 식별자 — 요청 직전에 stream·choice 를 채운다 */
export interface ToolScopeBase {
    /** 'global'(서버 공용 키) 또는 'user:<id>'(사용자 키) */
    owner: string;
    /** keyRefOf() 결과 — null 이면 식별 불가(기억하지 않는다) */
    keyRef: string | null;
    fullId: string;
    endpoint: string;
    /** 같은 엔드포인트의 호출 규약 — 예: chat.completions */
    pathVersion: string;
    via: 'direct' | 'gateway';
}
export interface ToolEvidenceScope extends ToolScopeBase {
    stream: boolean;
    choice: ToolChoiceMode;
}

/** 공통 호출 규약 이름 — 외부 채팅 어댑터와 LLMClient 가 같은 `/chat/completions` 를 쓴다 */
export const CHAT_COMPLETIONS_PATH = 'chat.completions';

const salt = randomBytes(32);

/** 키 지문 — 버전이 있으면 버전, 없으면 프로세스 전용 HMAC. 둘 다 없으면 null(식별 불가). */
export function keyRefOf(src: { keyVersion?: string | number | null; key?: string | null }): string | null {
    if (src.keyVersion !== undefined && src.keyVersion !== null && String(src.keyVersion) !== '') return `v:${String(src.keyVersion)}`;
    if (src.key) return `h:${createHmac('sha256', salt).update(src.key).digest('hex')}`;
    return null;
}

const digest = (parts: unknown[]): string => createHash('sha256').update(JSON.stringify(parts)).digest('hex');
const bindingIdOf = (s: ToolScopeBase): string => digest([s.owner, s.fullId, s.endpoint, s.pathVersion, s.via]);
const scopeIdOf = (s: ToolEvidenceScope): string => digest([s.owner, s.keyRef, s.fullId, s.endpoint, s.pathVersion, s.via, s.stream, s.choice]);

interface Entry { verdict: 'supported' | 'unsupported'; expiresAt: number; bindingId: string }
const entries = new Map<string, Entry>();
/** 묶음별 현재 키 지문과 그 지문을 처음 본 시각 — 키 교체 감지·늦은 응답 무시용 */
const generations = new Map<string, { keyRef: string; since: number }>();
/** 묶음별 무효화 시각 — 그 전에 시작한 요청의 관찰은 버린다 */
const invalidatedAt = new Map<string, number>();

function purgeBinding(bindingId: string): void {
    for (const [id, e] of entries) if (e.bindingId === bindingId) entries.delete(id);
}

/** 이 묶음에 새 키가 쓰이기 시작했으면 이전 항목을 지우고 세대를 바꾼다. 반환: 세대 시작 시각 */
function noteGeneration(bindingId: string, keyRef: string, now: number): number {
    const g = generations.get(bindingId);
    if (g && g.keyRef === keyRef) return g.since;
    if (g) purgeBinding(bindingId);
    if (generations.size >= externalToolPolicy().evidenceMaxEntries) generations.delete(generations.keys().next().value!);
    generations.set(bindingId, { keyRef, since: now });
    return now;
}

/** 현재 기억하는 판정 — 없거나 만료·식별 불가면 unknown */
export function lookup(scope: ToolEvidenceScope, now: number): ToolEvidence {
    if (!scope.keyRef) return 'unknown';
    const bindingId = bindingIdOf(scope);
    noteGeneration(bindingId, scope.keyRef, now);
    const id = scopeIdOf(scope);
    const e = entries.get(id);
    if (!e) return 'unknown';
    if (e.expiresAt <= now) { entries.delete(id); return 'unknown'; }
    return e.verdict;
}

/**
 * 관찰 기록. startedAt 은 그 응답을 낳은 요청의 시작 시각 — 그 뒤에 키가 바뀌었거나 무효화됐으면 버린다.
 * 반환: 기록했는가(unknown·식별 불가·오래된 응답이면 false).
 */
export function observe(scope: ToolEvidenceScope, verdict: ToolEvidence, now: number, startedAt: number = now): boolean {
    if (verdict === 'unknown' || !scope.keyRef) return false;
    const bindingId = bindingIdOf(scope);
    const g = generations.get(bindingId);
    if (g && g.keyRef !== scope.keyRef && g.since > startedAt) return false; // 교체 전 키로 시작한 요청의 늦은 응답
    if ((invalidatedAt.get(bindingId) ?? -Infinity) > startedAt) return false;
    noteGeneration(bindingId, scope.keyRef, now);
    const policy = externalToolPolicy();
    const id = scopeIdOf(scope);
    entries.delete(id); // 다시 넣어 삽입 순서(오래된 것부터 내보내기)를 갱신한다
    while (entries.size >= policy.evidenceMaxEntries) entries.delete(entries.keys().next().value!);
    entries.set(id, { verdict, bindingId, expiresAt: now + (verdict === 'unsupported' ? policy.unsupportedTtlMs : policy.supportedTtlMs) });
    return true;
}

/** 키 교체·OAuth 갱신·엔드포인트 변경 등으로 이 묶음(모든 키·스트림·선택 방식)의 판정을 버린다 */
export function invalidate(scope: ToolScopeBase, now: number = Date.now()): void {
    const bindingId = bindingIdOf(scope);
    purgeBinding(bindingId);
    generations.delete(bindingId);
    invalidatedAt.set(bindingId, now);
    if (invalidatedAt.size > externalToolPolicy().evidenceMaxEntries) invalidatedAt.delete(invalidatedAt.keys().next().value!);
}

/* ── 관리자 수동 검증(선택) ── 합성 echo 도구만 보낸다. 모델이 불러도 실행하지 않고 호출 형태만 판정한다. */
export const SYNTHETIC_ECHO_TOOL = {
    type: 'function' as const,
    function: {
        name: 'echo_probe',
        description: 'Echo the given text back. Diagnostic only; it is never executed.',
        parameters: { type: 'object', properties: { text: { type: 'string' } }, required: ['text'] },
    },
};
const inflight = new Map<string, Promise<ToolEvidence>>();

/** 같은 범위의 동시 검증을 하나로 합친다. probe 는 echo 도구를 실어 한 번 보내고 판정만 돌려준다(실행 금지). */
export function verifyToolSupportOnce(
    scope: ToolEvidenceScope,
    probe: (tool: typeof SYNTHETIC_ECHO_TOOL) => Promise<ToolEvidence>,
    now: () => number = Date.now,
): Promise<ToolEvidence> {
    const id = scopeIdOf(scope);
    const running = inflight.get(id);
    if (running) return running;
    const startedAt = now();
    const p = probe(SYNTHETIC_ECHO_TOOL)
        .then((verdict) => { observe(scope, verdict, now(), startedAt); return verdict; })
        .finally(() => inflight.delete(id));
    inflight.set(id, p);
    return p;
}

export function resetToolEvidenceForTest(): void {
    entries.clear();
    generations.clear();
    invalidatedAt.clear();
    inflight.clear();
}

/** 관측용 — 현재 항목 수(내용·범위는 내보내지 않는다) */
export function toolEvidenceSize(): number {
    return entries.size;
}
