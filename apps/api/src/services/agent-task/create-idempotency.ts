/**
 * 에이전트 작업 생성 중복 방지.
 *
 * 더블 클릭이나 네트워크 재전송(응답을 못 받은 클라이언트의 재시도)으로 같은 작업이 두 번 만들어져 두 번 실행되던 문제를 막는다.
 *  - REST 생성(POST /api/agent-tasks): 클라이언트가 보낸 `Idempotency-Key` 를 사용자 단위로 기억한다. 같은 키의 재요청은
 *    새로 만들지 않고 처음 만든 작업을 돌려준다. 첫 요청이 아직 저장 전이면 "처리 중"으로 답한다.
 *  - 채팅 위임(delegate_agent_task): 키가 없으므로 같은 사용자·목표·턴 수·**첨부 내용**을 짧은 창 안에서 한 번만 만든다
 *    (모델이 한 턴에 같은 도구 호출을 반복하는 경우). 채팅 요청 id(clientRequestId)가 있으면 그 요청 범위로 묶고 시간 구간 없이
 *    DB 에 남긴다 — 같은 요청의 재전송은 재시작 뒤에도 같은 작업, 새 요청·바뀐 첨부는 새 작업이다(하네스 C1 — 같은 이름에 값만
 *    바꾼 CSV 를 같은 문장으로 다시 위임하자 첫 작업 번호가 돌아왔다, 운영 1.173.6).
 * 기억은 두 겹이다(174): 프로세스 메모리(같은 순간에 온 요청·저장 전 요청 판정)와 DB 의 (user_id, key) 유니크
 * (재시작 뒤·다른 서버로 간 재요청). 채팅 위임도 같은 유니크를 쓴다 — 키는 `dlg-<해시>-<시간 구간>`(구간 길이가 위임 창)이고,
 * 요청 id 가 있으면 `dlg-<해시>-r` 이다(claimDelegatedTaskDurable). 메모리 판정과 DB 키는 같은 해시(delegateKey)를 쓴다.
 * @module services/agent-task/create-idempotency
 */
import { createHash } from 'crypto';
import { RequestIdempotencyRegistry, normalizeClientRequestId } from '../../chat/request-idempotency';
import { AGENT_TASK_CREATE_IDEMPOTENCY } from '../../config/runtime-limits';
import { createLogger } from '../../utils/logger';
import type { AgentTaskInputFile } from './types';

const logger = createLogger('AgentTaskCreateIdempotency');

let createRegistry = new RequestIdempotencyRegistry(AGENT_TASK_CREATE_IDEMPOTENCY.TTL_MS, AGENT_TASK_CREATE_IDEMPOTENCY.MAX_PER_OWNER);
let delegateRegistry = new RequestIdempotencyRegistry(AGENT_TASK_CREATE_IDEMPOTENCY.DELEGATE_WINDOW_MS, AGENT_TASK_CREATE_IDEMPOTENCY.MAX_PER_OWNER);

export type DuplicateCreate<T> =
    /** 같은 키로 이미 만든 작업 — 그대로 돌려준다 */
    | { kind: 'duplicate'; task: T }
    /** 같은 키의 첫 요청이 아직 저장 전 — 새로 만들지 않는다 */
    | { kind: 'in_flight'; taskId: string };

/**
 * 생성 요청의 멱등 판정. 처음 보는 키면 이번 taskId 를 기억하고 null(그대로 생성 진행).
 * ⚠️ 기억은 첫 await 전에 동기로 한다 — 동시에 온 두 요청이 둘 다 통과하지 않게.
 * 생성이 실패 응답(4xx·5xx)으로 끝나면 키를 풀어 재시도가 새로 만들 수 있게 한다.
 */
export async function resolveDuplicateCreate<T>(opts: {
    userId: string;
    rawKey: unknown;
    taskId: string;
    res: { statusCode: number; on(event: 'finish', listener: () => void): unknown };
    loadTask: (taskId: string) => Promise<T | null | undefined>;
    /** DB 에 남은 키 조회(174) — 재시작으로 메모리가 비었거나 다른 서버가 만든 작업을 찾는다. */
    findByKey?: (userId: string, key: string) => Promise<(T & { id: string }) | null | undefined>;
}): Promise<DuplicateCreate<T> | null> {
    const key = normalizeClientRequestId(opts.rawKey);
    if (!key) return null;
    const prior = createRegistry.lookup(opts.userId, key);
    if (!prior) {
        // 조회(await)보다 먼저 기억한다 — 조회 중에 온 같은 키의 요청이 통과하지 않게.
        createRegistry.remember(opts.userId, key, opts.taskId);
        const stored = opts.findByKey ? await opts.findByKey(opts.userId, key) : null;
        if (stored) {
            createRegistry.remember(opts.userId, key, stored.id);
            logger.info(`[AgentTask] 중복 생성 요청 무시(멱등·DB): key=${key} → ${stored.id}`);
            return { kind: 'duplicate', task: stored };
        }
        opts.res.on('finish', () => {
            if (opts.res.statusCode >= 400) createRegistry.forget(opts.userId, key);
        });
        return null;
    }
    const task = await opts.loadTask(prior);
    logger.info(`[AgentTask] 중복 생성 요청 무시(멱등): key=${key} → ${prior}${task ? '' : ' (저장 전)'}`);
    return task ? { kind: 'duplicate', task } : { kind: 'in_flight', taskId: prior };
}

/** 저장·조회에 쓰는 정규화된 키 — 형식이 틀리면 undefined(멱등 없음). */
export function normalizedCreateKey(rawKey: unknown): string | undefined {
    return normalizeClientRequestId(rawKey);
}

/** 같은 키의 기억을 실제 작업 id 로 바꾼다 — INSERT 가 유니크 충돌로 다른 서버의 작업을 가리킬 때. */
export function rememberCreatedTask(userId: string, key: string, taskId: string): void {
    createRegistry.remember(userId, key, taskId);
}

/** 위임 판정 범위 — 이번 턴 첨부(내용 지문)와 채팅 요청 id. 둘 다 없으면 종전 키(목표·턴 수)와 같다. */
export interface DelegateScope {
    attachments?: { files?: ReadonlyArray<Pick<AgentTaskInputFile, 'name' | 'type' | 'content' | 'data' | 'storedPath' | 'extracted'>>; images?: ReadonlyArray<string> };
    /** 채팅 요청 id(clientRequestId) — 형식이 틀리면 무시한다(normalizeClientRequestId) */
    requestId?: unknown;
}

const sha256 = (s: string): string => createHash('sha256').update(s).digest('hex');

/**
 * PURE: 첨부 내용 지문 — 파일은 이름·형식·추출 여부·본문(content → data → storedPath) 해시, 이미지는 문자열 해시.
 * 항목을 정렬해 순서만 바뀐 같은 첨부는 같은 값이다. 첨부가 없으면 ''.
 */
export function attachmentFingerprint(att?: DelegateScope['attachments']): string {
    const items: string[] = [];
    for (const f of att?.files ?? []) {
        items.push(`f\u0000${f.name}\u0000${f.type ?? ''}\u0000${f.extracted ? 1 : 0}\u0000${sha256(f.content ?? f.data ?? f.storedPath ?? '')}`);
    }
    for (const img of att?.images ?? []) items.push(`i\u0000${sha256(img)}`);
    if (items.length === 0) return '';
    return sha256(items.sort().join('\n')).slice(0, 32);
}

/** 위임 키 — 첨부·요청 id 가 없으면 종전 식(`<턴 수>\n<목표>`)과 같은 값이라 이미 남은 DB 행과도 맞는다. */
function delegateKey(goal: string, maxTurns: number, scope: DelegateScope = {}): string {
    const parts = [`${maxTurns}\n${goal.trim()}`];
    const fp = attachmentFingerprint(scope.attachments);
    if (fp) parts.push(`att:${fp}`);
    const requestId = normalizeClientRequestId(scope.requestId);
    if (requestId) parts.push(`req:${requestId}`);
    return sha256(parts.join('\n')).slice(0, 32);
}

/** 채팅 위임 중복 판정 — 창 안에 같은 사용자·목표·턴 수·범위(첨부·요청)로 만든 작업이 있으면 그 id, 없으면 이번 id 를 기억하고 null. */
export function claimDelegatedTask(userId: string, goal: string, maxTurns: number, taskId: string, now = Date.now(), scope: DelegateScope = {}): string | null {
    if (AGENT_TASK_CREATE_IDEMPOTENCY.DELEGATE_WINDOW_MS <= 0) return null;
    const key = delegateKey(goal, maxTurns, scope);
    const prior = delegateRegistry.lookup(userId, key, now);
    if (prior) {
        logger.info(`[delegate_agent_task] 중복 위임 무시: ${prior}`);
        return prior;
    }
    delegateRegistry.remember(userId, key, taskId, now);
    return null;
}

/**
 * PURE: 위임을 DB 에 남길 때 쓰는 키. 요청 id 가 있으면 구간 없이 `-r` — 같은 요청은 언제 다시 와도 같은 작업이다.
 * 없으면 시간 구간(길이 = 위임 창)마다 달라져 창이 지난 같은 위임은 새 작업이 된다.
 */
function delegateCreateKey(key: string, bucket: number | 'request'): string {
    return `dlg-${key}-${bucket === 'request' ? 'r' : bucket}`;
}

/**
 * 채팅 위임 중복 판정 + DB 조회 — 메모리에 없으면(재시작 뒤·다른 서버가 만든 위임) 현재·직전 구간 키를 DB 에서 찾는다.
 * 직전 구간까지 보는 이유: 구간 경계 직전에 만든 위임을 경계 직후의 반복 호출이 놓치지 않게. 창보다 오래된 행은 무시한다.
 * createKey 는 호출부가 작업 저장에 쓴다 — (user_id, key) 유니크(174)가 동시에 온 두 서버의 위임 중 하나만 통과시킨다.
 * DB 조회 실패는 위임을 막지 않는다(메모리 판정만 남는다).
 */
export async function claimDelegatedTaskDurable(opts: {
    userId: string;
    goal: string;
    maxTurns: number;
    taskId: string;
    findByKey: (userId: string, key: string) => Promise<{ id: string; created_at: string | Date } | null | undefined>;
    now?: number;
} & DelegateScope): Promise<{ priorTaskId: string | null; createKey?: string }> {
    const windowMs = AGENT_TASK_CREATE_IDEMPOTENCY.DELEGATE_WINDOW_MS;
    if (windowMs <= 0) return { priorTaskId: null };
    const now = opts.now ?? Date.now();
    const scope: DelegateScope = { attachments: opts.attachments, requestId: opts.requestId };
    // 메모리 판정이 먼저다(동기) — 같은 프로세스에 동시에 온 반복 호출이 조회 중에 통과하지 않게.
    const inMemory = claimDelegatedTask(opts.userId, opts.goal, opts.maxTurns, opts.taskId, now, scope);
    if (inMemory) return { priorTaskId: inMemory };
    const key = delegateKey(opts.goal, opts.maxTurns, scope);
    // 요청 범위 키 — 같은 요청의 재전송이면 창과 무관하게 같은 작업(재시작 뒤 재전송 포함). 구간·나이 검사가 없다.
    const requestScoped = normalizeClientRequestId(opts.requestId) !== undefined;
    const bucket = Math.floor(now / windowMs);
    const createKey = delegateCreateKey(key, requestScoped ? 'request' : bucket);
    const candidates = requestScoped ? [createKey] : [createKey, delegateCreateKey(key, bucket - 1)];
    try {
        for (const candidate of candidates) {
            const stored = await opts.findByKey(opts.userId, candidate);
            if (stored && (requestScoped || now - new Date(stored.created_at).getTime() <= windowMs)) {
                delegateRegistry.remember(opts.userId, key, stored.id, now);
                logger.info(`[delegate_agent_task] 중복 위임 무시(DB): ${stored.id}`);
                return { priorTaskId: stored.id };
            }
        }
    } catch (e) {
        logger.warn(`[delegate_agent_task] 위임 키 조회 실패(무시): ${e instanceof Error ? e.message : e}`);
    }
    return { priorTaskId: null, createKey };
}

/** 위임이 실패했을 때 — 다시 위임할 수 있게 푼다(판정 때와 같은 범위로). */
export function releaseDelegatedTask(userId: string, goal: string, maxTurns: number, scope: DelegateScope = {}): void {
    delegateRegistry.forget(userId, delegateKey(goal, maxTurns, scope));
}

export function resetCreateIdempotencyForTest(): void {
    createRegistry = new RequestIdempotencyRegistry(AGENT_TASK_CREATE_IDEMPOTENCY.TTL_MS, AGENT_TASK_CREATE_IDEMPOTENCY.MAX_PER_OWNER);
    delegateRegistry = new RequestIdempotencyRegistry(AGENT_TASK_CREATE_IDEMPOTENCY.DELEGATE_WINDOW_MS, AGENT_TASK_CREATE_IDEMPOTENCY.MAX_PER_OWNER);
}
