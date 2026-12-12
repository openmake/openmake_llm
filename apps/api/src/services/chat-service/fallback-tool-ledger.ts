/**
 * 채팅 모델 폴백의 도구 실행 기록(하네스 C2) — 외부 모델이 도구를 실행한 뒤 실패해 기본 모델로 다시 돌 때(external-fallback),
 * 같은 부작용 호출을 두 번 실행하지 않는다.
 *
 * - 시도마다 실행을 시작한 부작용 호출(키 = 도구 이름 + 키를 정렬한 인자 해시)과 결과를 적는다. 같은 요청의 ctx 에 둔다.
 * - 폴백 시도는 **앞 시도의 기록만** 본다. 같은 호출이면 실행하지 않고 그 결과를 돌려주고, 결과를 모르면(실행 중 실패)
 *   결과 불명 문구를 돌려준다. 기록 하나는 한 번만 쓴다(폴백 모델이 같은 호출을 또 부르면 그때는 실행한다).
 * - 한 시도 안의 반복 호출은 종전 그대로다(파일을 쓴 뒤 다시 읽는 것처럼 같은 인자라도 결과가 달라질 수 있다).
 * - 읽기 등급 호출은 기록하지 않는다 — 다시 실행해도 부작용이 없고, 앞 결과를 돌려주면 낡은 내용일 수 있다.
 * - 앞 시도의 assistant(tool_calls)+tool 메시지도 남겨 폴백 시도의 대화에 이어 붙인다 — 폴백 모델이 끝난 동작을 보고 이어서 답한다.
 *
 * Agent Task 는 DB 저널·실행 중 표식·영수증(turn-reentry)을 쓴다. 공유하는 것은 규칙(같은 호출은 한 번, 결과 불명은 다시 실행하지 않음)이다.
 *
 * @module services/chat-service/fallback-tool-ledger
 */
import { hashToolArgs } from '../../utils/args-hash';
import { getFallbackUnknownOutcomeNotice } from '../../prompts/chat-model-fallback';
import type { ChatMessage } from '../../llm';

/** 실행을 시작한 호출 하나 — result 가 없으면 실행 중에 끊겼다. */
export interface LedgerEntry { result?: string }

export interface FallbackToolLedger {
    /** 이번 시도에서 실행을 시작한 호출 */
    current: Map<string, LedgerEntry[]>;
    /** 앞 시도들의 호출 — 폴백 시도가 꺼내 쓴다 */
    prior: Map<string, LedgerEntry[]>;
    /** 이번 시도의 끝난 도구 턴 메시지(assistant tool_calls + tool 결과) */
    turnMessages: ChatMessage[];
    /** 앞 시도들의 도구 턴 메시지 — 폴백 시도의 대화 끝에 붙인다 */
    priorMessages: ChatMessage[];
}

/** PURE: 같은 호출을 알아보는 키 — 인자 키 순서와 무관하다. */
export function toolCallKey(name: string, args: Record<string, unknown> | undefined): string {
    return `${name}:${hashToolArgs(args)}`;
}

/** ctx 의 기록(없으면 만든다). */
export function ledgerOf(ctx: { toolLedger?: FallbackToolLedger }): FallbackToolLedger {
    ctx.toolLedger ??= { current: new Map(), prior: new Map(), turnMessages: [], priorMessages: [] };
    return ctx.toolLedger;
}

/** 폴백 시도를 시작한다 — 이번 시도의 기록·메시지를 앞 시도 몫으로 옮긴다. */
export function startFallbackAttempt(ctx: { toolLedger?: FallbackToolLedger }): void {
    const l = ledgerOf(ctx);
    for (const [k, entries] of l.current) l.prior.set(k, [...(l.prior.get(k) ?? []), ...entries]);
    l.current = new Map();
    l.priorMessages = [...l.priorMessages, ...l.turnMessages];
    l.turnMessages = [];
}

/**
 * 앞 시도가 같은 호출을 실행했으면 그 결과(결과를 모르면 결과 불명 문구)를 꺼낸다 — 실행하지 않는다. 없으면 null.
 * 첫 시도에서는 앞 기록이 없어 늘 null 이다.
 */
export function takePriorResult(ctx: { toolLedger?: FallbackToolLedger }, name: string, args: Record<string, unknown> | undefined): string | null {
    const l = ctx.toolLedger;
    if (!l || l.prior.size === 0) return null;
    const entries = l.prior.get(toolCallKey(name, args));
    const entry = entries?.shift();
    if (!entry) return null;
    return entry.result ?? getFallbackUnknownOutcomeNotice(name);
}

/** 실행을 시작한다 — 끝나면 돌려준 항목의 result 를 채운다. */
export function noteToolStart(ctx: { toolLedger?: FallbackToolLedger }, name: string, args: Record<string, unknown> | undefined): LedgerEntry {
    const l = ledgerOf(ctx);
    const key = toolCallKey(name, args);
    const entry: LedgerEntry = {};
    l.current.set(key, [...(l.current.get(key) ?? []), entry]);
    return entry;
}

/**
 * 끝난 도구 턴(assistant tool_calls 1개 + tool 결과들)을 남긴다. 다른 모델에게 넘길 수 없는 provider 전용 값(추론 블록·thought signature)은 뺀다.
 * id 가 없는 호출이 있거나 호출·결과 수가 맞지 않으면 남기지 않는다 — 짝이 맞지 않는 대화는 로컬 서빙이 400 으로 거절한다.
 */
export function noteToolTurn(ctx: { toolLedger?: FallbackToolLedger }, turn: ChatMessage[]): void {
    const [assistant, ...tools] = turn;
    const calls = assistant?.role === 'assistant' ? assistant.tool_calls ?? [] : [];
    if (calls.length === 0 || calls.some((c) => typeof c.id !== 'string' || !c.id)) return;
    if (tools.length !== calls.length || tools.some((t, i) => t.role !== 'tool' || t.tool_call_id !== calls[i].id)) return;
    ledgerOf(ctx).turnMessages.push(
        { role: 'assistant', content: assistant.content ?? '', tool_calls: calls.map((c) => ({ type: c.type, id: c.id, function: c.function })) },
        ...tools.map((t) => ({ role: 'tool' as const, content: t.content, tool_name: t.tool_name, tool_call_id: t.tool_call_id })),
    );
}

/** 폴백 시도의 대화 끝에 붙일 앞 시도 도구 턴 — 도구를 쓰지 못하는 모델이면 붙이지 않는다. */
export function carriedToolMessages(ctx: { toolLedger?: FallbackToolLedger }, toolCalling: boolean): ChatMessage[] {
    return toolCalling ? [...(ctx.toolLedger?.priorMessages ?? [])] : [];
}
