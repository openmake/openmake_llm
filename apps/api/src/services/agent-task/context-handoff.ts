/**
 * 인계 요약 — 창 초과로 오래된 메시지를 버릴 때 그 자리에 남기는 짧은 요약 메시지.
 *
 * 종전에는 LLMClient 의 안전망(model-pool)이 요청 사본에서 오래된 메시지를 말없이 잘라냈다. 버렸다는
 * 표시도 요약도 없어, 모델은 이미 한 일을 모른 채 같은 일을 되풀이할 수 있었다.
 * 요약은 LLM 없이 기록에서 그대로 뽑는다: 사용한 도구 이름(전체), 원래 요청, 수행한 도구 호출(도구별 한 줄), 관련 파일 경로, 오류.
 * 이어가기 인계 턴에서 모델이 쓴 "확인된 사실"·"다음에 할 일"(handoff-notes)은 기록 뒤에 싣고, 앞선 요약에서 이어받는다
 * — 후속 세그먼트 안에서 압축이 일어나도 사라지지 않는다. 이 두 절은 기록 몫(SUMMARY_MAX_CHARS)과 따로 센다.
 * 원문은 agent_task_steps 에 그대로 남는다(대화만 줄인다).
 *
 * @module services/agent-task/context-handoff
 */
import { CONTEXT_HANDOFF, TOOL_DIGEST } from '../../config/agent-task-context';
import {
    HANDOFF_SUMMARY_MARKER, HANDOFF_SECTIONS, HANDOFF_OMITTED_LINE, HANDOFF_USED_TOOLS_PREFIX, TOOL_DIGEST_OUTCOME,
    getHandoffSummaryHeader, getHandoffGenericCall,
} from '../../prompts/agent-task-context';
import { foldedDigestOf, foldedHeadOf } from './context-fold';
import { digestToolCall, findToolCallArgs, toolErrorLine } from './tool-digest';
import { userWrittenGoal } from '../../prompts/agent-task-turn-context';
import type { ChatMessage } from '../../llm/types';
import { carryToolAnswers } from './tool-answers';
import { handoffNoteLimits, handoffNotesOf, handoffNotesText, tidyNote, type HandoffNotes } from './handoff-notes';

export function isHandoffSummary(content: string): boolean {
    return content.startsWith(HANDOFF_SUMMARY_MARKER);
}

/**
 * PURE: 인계 요약 본문에서 정리된 구간의 도구 이름을 읽는다(첫 절 앞의 "사용한 도구" 줄). 요약이 아니면 빈 목록.
 * 요약으로 바뀐 구간의 tool 메시지는 대화에서 사라지므로, 재개 때 사용 도구 복원은 이 줄에 기댄다.
 */
export function handoffUsedToolNames(content: string): string[] {
    if (!isHandoffSummary(content)) return [];
    for (const line of content.split('\n')) {
        if (line.startsWith('## ')) break;
        if (line.startsWith(HANDOFF_USED_TOOLS_PREFIX)) return line.slice(HANDOFF_USED_TOOLS_PREFIX.length).split(',').map((n) => n.trim()).filter(Boolean);
    }
    return [];
}

const ITEM = '- ';
const FAILED = [` → ${TOOL_DIGEST_OUTCOME.error}`, ` → ${TOOL_DIGEST_OUTCOME.timeout}`];

/** 앞선 요약의 한 절에서 항목(`- ` 줄)을 다시 읽는다. 생략 줄은 뺀다. */
function sectionItems(summary: string, title: string): string[] {
    const lines = summary.split('\n');
    const start = lines.indexOf(title);
    if (start < 0) return [];
    const items: string[] = [];
    for (let i = start + 1; i < lines.length && !lines[i].startsWith('## '); i++) {
        if (lines[i].startsWith(ITEM) && lines[i] !== HANDOFF_OMITTED_LINE) items.push(lines[i].slice(ITEM.length));
    }
    return items;
}

/** 인계 요약의 결정적 실행 기록만 읽는다. 모델이 쓴 "다음에 할 일" 은 수행 증거가 아니다. */
export function handoffToolCallLines(summary: string): string[] {
    return isHandoffSummary(summary) ? sectionItems(summary, HANDOFF_SECTIONS.calls) : [];
}

/** 항목별 마지막 등장 순서를 보존한다. 수행한 호출은 횟수도 증거이므로 중복을 유지한다. */
function mostRecent(items: string[]): string[] {
    return [...new Set(items.slice().reverse())].reverse();
}

/** 최신 항목부터 절마다 한 줄씩 배정한다. 잘린 호출을 수행 증거로 넘기지 않는다. */
function fitRecord(header: string, groups: Array<[string, string[], number]>): string {
    const limit = CONTEXT_HANDOFF.SUMMARY_MAX_CHARS;
    if (header.length >= limit) return header.slice(0, limit);
    let left = limit - header.length;
    const sections = groups.map(([title, items, max]) => ({
        title, items, cap: Math.min(max, items.length), lines: [] as string[],
    }));
    for (let round = 0; sections.some(s => round < s.cap); round++) {
        for (const s of sections) {
            if (round >= s.cap) continue;
            const line = ITEM + s.items[s.items.length - 1 - round];
            const size = line.length + 1 + (round === 0 ? s.title.length + 1 : 0);
            if (size > left) { s.cap = round; continue; }
            s.lines.push(line);
            left -= size;
        }
    }
    const result = [header];
    for (const { title, items, lines } of sections) {
        if (!lines.length) continue;
        result.push(title);
        if (lines.length < items.length && left > HANDOFF_OMITTED_LINE.length) {
            result.push(HANDOFF_OMITTED_LINE);
            left -= HANDOFF_OMITTED_LINE.length + 1;
        }
        result.push(...lines.reverse());
    }
    return result.join('\n');
}

/** 도구 결과 메시지 하나의 한 줄 — 접힌 스텁이면 실린 한 줄을, 아니면 인자와 결과에서 새로 만든다. */
function callLine(dropped: ChatMessage[], index: number): string {
    const m = dropped[index];
    const name = m.tool_name ?? 'tool';
    const body = foldedHeadOf(m.content);
    const err = toolErrorLine(body);
    return foldedDigestOf(m.content)
        ?? digestToolCall(m.tool_name, findToolCallArgs(dropped, index), body)
        ?? getHandoffGenericCall(name, err !== null, err ?? '');
}

/** PURE: 구간 안 앞선 요약들 중 마지막 것의 인계 노트 — 요약이 겹쳐도 하나만 이어받아 늘어나지 않는다. 없으면 빈 노트. */
function carriedNotes(messages: ChatMessage[]): HandoffNotes {
    const notes: HandoffNotes = { facts: '', nextSteps: '' };
    for (const m of messages) {
        if (m.role !== 'user' || !isHandoffSummary(m.content)) continue;
        const n = handoffNotesOf(m.content);
        if (n.facts) notes.facts = n.facts;
        if (n.nextSteps) notes.nextSteps = n.nextSteps;
    }
    return notes;
}

/** PURE: 요약에 실을 인계 노트 — 새로 받은 절이 있으면 그것, 없으면 앞선 요약의 것. 절마다 정리·상한 적용. */
function resolveNotes(carried: HandoffNotes, given: Partial<HandoffNotes>): HandoffNotes {
    const limits = handoffNoteLimits();
    return {
        facts: tidyNote(given.facts?.trim() || carried.facts, limits.facts),
        nextSteps: tidyNote(given.nextSteps?.trim() || carried.nextSteps, limits.nextSteps),
    };
}

/**
 * PURE: 버려지는 구간(dropped)에서 요약 본문을 만든다. 구간 안에 앞선 요약이 있으면 그 목록과 인계 노트(확인된 사실·다음에 할 일)를
 * 이어받는다. request 는 대화의 첫 user 메시지(작업 목표). notes 는 이어가기 인계 턴이 새로 받은 절 — 빈 절은 앞선 요약의 것을 쓴다.
 * 기록 부분만 SUMMARY_MAX_CHARS 로 자르고, 인계 노트는 그 뒤에 절마다의 상한(handoffNoteLimits)으로 싣는다.
 */
export function buildHandoffSummary(dropped: ChatMessage[], request: string, notes: Partial<HandoffNotes> = {}): string {
    const calls: string[] = [];
    const files: string[] = [];
    const errors: string[] = [];
    const tools = new Set<string>();
    let messages = 0;
    dropped.forEach((m, i) => {
        if (m.role === 'user' && isHandoffSummary(m.content)) {
            for (const name of handoffUsedToolNames(m.content)) tools.add(name);
            calls.push(...sectionItems(m.content, HANDOFF_SECTIONS.calls));
            files.push(...sectionItems(m.content, HANDOFF_SECTIONS.files));
            errors.push(...sectionItems(m.content, HANDOFF_SECTIONS.errors));
            return;
        }
        messages++;
        if (m.role === 'assistant') {
            for (const tc of m.tool_calls ?? []) {
                if (!TOOL_DIGEST.FILE_TOOLS.includes(tc.function.name) && !TOOL_DIGEST.SHELL_TOOLS.includes(tc.function.name)) continue;
                for (const key of CONTEXT_HANDOFF.PATH_ARG_KEYS) {
                    const v = (tc.function.arguments ?? {})[key];
                    if (typeof v === 'string' && v.length > 0 && v !== '.') files.push(v.replace(/[\r\n]+/g, ' '));
                }
            }
        }
        if (m.role !== 'tool') return;
        if (m.tool_name) tools.add(m.tool_name);
        const line = callLine(dropped, i);
        calls.push(line);
        if (FAILED.some((f) => line.includes(f))) errors.push(line);
    });
    const req = request.replace(/\s+/g, ' ').trim().slice(0, CONTEXT_HANDOFF.REQUEST_MAX_CHARS);
    const header = [
        getHandoffSummaryHeader(messages),
        ...(tools.size > 0 ? [`${HANDOFF_USED_TOOLS_PREFIX}${[...tools].join(', ')}`] : []),
        ...(req ? [HANDOFF_SECTIONS.request, req] : []),
    ].join('\n');
    const record = fitRecord(header, [
        [HANDOFF_SECTIONS.calls, calls, CONTEXT_HANDOFF.MAX_CALLS],
        [HANDOFF_SECTIONS.files, mostRecent(files), CONTEXT_HANDOFF.MAX_FILES],
        [HANDOFF_SECTIONS.errors, mostRecent(errors), CONTEXT_HANDOFF.MAX_ERRORS],
    ]);
    return record + handoffNotesText(resolveNotes(carriedNotes(dropped), notes));
}

/**
 * conversation 을 제자리에서 줄인다 — system 과 첫 user(목표)는 두고, 최근 메시지를 targetTokens 안에서
 * 뒤에서부터 남긴 뒤, 그 사이를 인계 요약 하나로 바꾼다. 줄일 것이 없으면 그대로 둔다.
 *
 *  - 남기는 구간이 tool 메시지로 시작하면 그 호출을 낸 assistant 까지 넓힌다(고아 tool 은 서버가 400).
 *  - 그래서 가장 최근 턴은 예산을 넘어도 통째로 남는다.
 *
 * estimate 는 메시지 묶음의 토큰 추정(호출부가 보정 계수를 곱해 넘긴다).
 */
export function compactWithHandoff(
    conversation: ChatMessage[], targetTokens: number, estimate: (messages: ChatMessage[]) => number,
): { dropped: number } {
    const head = conversation[0]?.role === 'system' ? 1 : 0;
    const anchor = conversation[head]?.role === 'user' && !isHandoffSummary(conversation[head].content) ? conversation[head] : null;
    const first = anchor ? head + 1 : head; // 여기부터가 버릴 수 있는 구간
    if (conversation.length - first < 2) return { dropped: 0 };
    if (estimate(conversation) <= targetTokens) return { dropped: 0 };

    // 요약 몫은 상한 글자 수만큼 떼어 둔다(한글은 글자당 1토큰 — 가장 큰 경우). 앞선 요약의 인계 노트를 이어받으면 그만큼 더.
    const notesChars = handoffNotesText(resolveNotes(carriedNotes(conversation.slice(first)), {})).length;
    const budget = targetTokens - estimate(conversation.slice(0, first)) - CONTEXT_HANDOFF.SUMMARY_MAX_CHARS - notesChars;
    let keepFrom = conversation.length;
    let used = 0;
    for (let i = conversation.length - 1; i >= first; i--) {
        const t = estimate([conversation[i]]);
        if (used + t > budget && keepFrom < conversation.length) break;
        used += t;
        keepFrom = i;
    }
    while (keepFrom > first && conversation[keepFrom].role === 'tool') keepFrom--;

    const dropped = conversation.slice(first, keepFrom);
    // 버릴 것이 없거나 앞선 요약 하나뿐이면 바꿔도 줄지 않는다.
    if (dropped.every((m) => m.role === 'user' && isHandoffSummary(m.content))) return { dropped: 0 };
    // 목표 끝에 붙은 대화의 자료는 요약에 옮기지 않는다 — 목표 메시지에 그대로 있고, 접근을 거두면 거기서만 빼면 되게
    const summary: ChatMessage = { role: 'user', content: buildHandoffSummary(dropped, userWrittenGoal(anchor?.content ?? '')), ...carryToolAnswers(dropped) };
    conversation.splice(first, dropped.length, summary);
    return { dropped: dropped.length };
}
