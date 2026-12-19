/**
 * 도구 호출 문맥 — 실행 중인 도구 호출의 정보를 호출 경로 아래(외부 MCP 클라이언트·공유 브라우저)까지 인자 없이 전한다.
 *
 * 에이전트 작업의 외부 도구 호출은 작업·호출 id 로 정해지는 멱등 키를 갖는다(services/agent-task/tool-receipt).
 * 공유 샌드박스 브라우저 호출은 호출 id·실행 전 체크포인트 저장 여부·대기 시간 통지를 받고, 실행 결과를 턴 실행기에 돌려준다.
 * 도구 런타임 포트의 시그니처를 바꾸지 않으려고 AsyncLocalStorage 로 싣는다. 문맥 밖(채팅 경로 등)에서는 둘 다 없다.
 *
 * @module utils/tool-call-context
 */
import { AsyncLocalStorage } from 'node:async_hooks';

/** 공유 브라우저 호출의 결과 — 결과 스텝을 저장한 뒤 턴 실행기가 settle() 을 부른다(ack·화면 본 세대 기록). */
export interface BrowserCallSettlement {
    /** 호출 전체를 실행하지 않았다 — 호출 횟수·실행 증거·반복 감지에서 뺀다 */
    notRun: boolean;
    settle?: () => Promise<void>;
}

export interface BrowserCallContext {
    callId: string;
    /** 미해결 쓰기 확인을 받을 사용자 */
    userId: string;
    /** 이 턴의 실행 전 체크포인트가 저장됐는가 — 아니면 쓰기가 든 호출을 실행하지 않는다 */
    checkpointSaved: boolean;
    /** 사람을 기다린 시간(돌려받기·확인) — 작업 시간 예산에서 뺀다 */
    onWaited: (ms: number) => void;
    /** 확인 대기에 들어갔다(작업 상태 paused + 알림). args 는 승인 행의 인자 — 질문이면 알림에 질문 앞부분을 싣는다 */
    onApprovalPending?: (toolName: string, args?: Record<string, unknown>) => void;
    /** 실행 흐름이 채운다 */
    settlement?: BrowserCallSettlement;
}

interface ToolCallContext {
    idempotencyKey?: string;
    browserCall?: BrowserCallContext;
}

const storage = new AsyncLocalStorage<ToolCallContext>();

export function runWithToolCallContext<T>(ctx: ToolCallContext, fn: () => T): T {
    return storage.run(ctx, fn);
}

/** 지금 실행 중인 도구 호출의 멱등 키 — 문맥 밖이면 undefined. */
export function getToolCallIdempotencyKey(): string | undefined {
    return storage.getStore()?.idempotencyKey;
}

/** 지금 실행 중인 공유 브라우저 호출 — 문맥 밖이면 undefined(그때는 실행하지 않는다). */
export function getBrowserCallContext(): BrowserCallContext | undefined {
    return storage.getStore()?.browserCall;
}
