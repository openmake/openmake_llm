/**
 * 인계 노트 — 이어가기 인계 턴에서 모델이 쓴 두 절("확인된 사실"·"다음에 할 일")을 가르고, 인계 요약에 싣고, 다시 읽는 규칙.
 * 전부 PURE 다(설정 상한만 읽는다). 인계 턴(continuation)·인계 요약(context-handoff)·재생 스크립트가 같은 함수를 쓴다.
 *
 * 2026-12-16 운영 체인(13099604, 5구간)에서 인계 턴은 "남은 일만" 을 받아, 알아낸 값(좌표·읽은 글자)을 적을 칸이 없었고
 * 구간 안 압축이 일어나면 그 "다음에 할 일" 마저 사라졌다. 알아낸 값은 "확인된 사실" 절로 따로 받고, 두 절은 압축을 거쳐도 이어진다.
 *
 *  - 절 머리는 앞뒤 공백·`#` 개수·굵게(`**`·`__`)·백틱·끝 쌍점 같은 사소한 차이를 받아들인다.
 *  - 본문의 `## ` 줄은 한 단계 낮춘다(`### `) — 인계 요약의 절 경계(`## `)를 본문이 깨지 못하게.
 *  - 상한은 절마다 따로이고, 넘으면 줄 경계에서 자르고 생략 줄(HANDOFF_TRUNCATED_LINE)을 남긴다.
 *
 * @module services/agent-task/handoff-notes
 */
import { AGENT_TASK_LONG_RUNNING as C } from '../../config/agent-task-long-running';
import { HANDOFF_FACTS_CAPTION, HANDOFF_SECTIONS, HANDOFF_TRUNCATED_LINE } from '../../prompts/agent-task-context';
import { stripContinuationNotice } from '../../prompts/agent-task-continuation';
import { redactSecrets } from '../../utils/redact';

/** 인계 노트 두 절의 본문 — 없는 절은 빈 문자열. */
export interface HandoffNotes { facts: string; nextSteps: string }
/** 절마다의 글자 수 상한. */
export interface HandoffNoteLimits { facts: number; nextSteps: number }

type NoteKind = keyof HandoffNotes;
const NOTE_HEADINGS: Record<NoteKind, string> = { facts: HANDOFF_SECTIONS.facts, nextSteps: HANDOFF_SECTIONS.nextSteps };
const NOTE_KINDS = Object.keys(NOTE_HEADINGS) as NoteKind[];

/** 인계 요약의 절 경계 — context-handoff 의 절 읽기와 같은 규칙(줄 머리의 `## `). */
const SECTION_PREFIX = '## ';

/** PURE(설정 읽기): 설정의 절마다 상한 — 확인된 사실은 HANDOFF_FACTS_MAX_CHARS, 다음에 할 일은 HANDOFF_TURN_MAX_CHARS. */
export function handoffNoteLimits(): HandoffNoteLimits {
    return { facts: C.HANDOFF_FACTS_MAX_CHARS, nextSteps: C.HANDOFF_TURN_MAX_CHARS };
}

/** 머리 꾸밈 — 굵게·기울임(`*`·`_`)과 백틱. */
const HEADING_EMPHASIS = /[*_`]/g;
/** 머리 앞 `#` 1~6개와 뒤 공백. */
const HEADING_HASHES = /^#{1,6}\s*/;
/** 머리 끝 쌍점(반각·전각). */
const HEADING_TRAILING_COLON = /[:：]\s*$/;

/** 머리 비교용으로 편다 — `#`·굵게·백틱·끝 쌍점·공백 차이를 지운다. */
function headingKey(line: string): string {
    return line.replace(HEADING_EMPHASIS, '').trim().replace(HEADING_HASHES, '').replace(HEADING_TRAILING_COLON, '').replace(/\s+/g, ' ').trim();
}
const NOTE_KEYS = new Map(NOTE_KINDS.map((k) => [headingKey(NOTE_HEADINGS[k]), k] as const));

/** PURE: 이 줄이 인계 노트 절 머리면 그 종류, 아니면 null. */
function noteKindOf(line: string): NoteKind | null {
    return NOTE_KEYS.get(headingKey(line)) ?? null;
}

/** PURE: 본문의 `## ` 줄을 `### ` 로 낮춘다 — 인계 요약의 절 경계를 깨지 못하게. 이미 낮춘 줄은 그대로(여러 번 불러도 같다). */
export function neutralizeSectionHeadings(body: string): string {
    return body.split('\n').map((l) => (l.startsWith(SECTION_PREFIX) ? `#${l}` : l)).join('\n');
}

/**
 * PURE: max 자 안으로 줄 경계에서 자른다. 잘랐으면 끝에 생략 줄을 둔다(생략 줄까지 max 안). 첫 줄부터 넘치면 그 줄을 글자로 자른다.
 * 상한이 생략 줄보다 작으면 글자로만 자른다. 상한 안이면 그대로(여러 번 불러도 같다).
 */
export function clipAtLine(text: string, max: number): string {
    if (text.length <= max) return text;
    const room = max - HANDOFF_TRUNCATED_LINE.length - 1;
    if (room <= 0) return text.slice(0, max);
    const kept: string[] = [];
    let used = 0;
    for (const line of text.split('\n')) {
        const add = (kept.length > 0 ? 1 : 0) + line.length;
        if (used + add > room) break;
        kept.push(line);
        used += add;
    }
    while (kept.length > 0 && kept[kept.length - 1].trim() === '') kept.pop();
    if (kept.length === 0) kept.push(text.slice(0, room));
    return [...kept, HANDOFF_TRUNCATED_LINE].join('\n');
}

/**
 * PURE: 절 본문 정리 — 자격증명 모양(키·토큰·JWT·`*_KEY=` 등, utils/redact.redactSecrets)을 가리고, 앞뒤 빈 줄을 떼고,
 * `## ` 줄을 낮추고, 상한으로 자른다. 두 절은 모델이 쓴 글이라 도구 결과에서 옮겨 적은 비밀값이 들어올 수 있고,
 * `continuation.summary` 와 후속 첫 메시지에 그대로 남는다. 자르기 전에 가려 잘린 비밀값 조각이 남지 않게 한다.
 * 가린 표시는 다시 가리지 않으므로 여러 번 불러도 같다.
 */
export function tidyNote(body: string, max: number): string {
    return clipAtLine(neutralizeSectionHeadings(redactSecrets(body.replace(/\r\n?/g, '\n').replace(/^\s*\n/, '').replace(/\s+$/, ''))), max).trim();
}

/**
 * PURE: 인계 턴 답을 두 절로 가른다.
 *  - "확인된 사실" 머리가 없으면 답 전체가 다음에 할 일이다(종전과 같다 — "다음에 할 일" 머리 줄만 뗀다).
 *  - 머리가 있으면 머리마다 다음 머리 전까지가 그 절이다(첫 머리 앞의 말은 버린다). 같은 머리가 두 번이면 이어 붙인다.
 *  - "다음에 할 일" 머리가 없으면 nextSteps 는 빈 문자열 — 호출부가 계획의 미완 항목 → 고정 문구로 대신한다.
 */
export function splitHandoffAnswer(text: string, limits: HandoffNoteLimits): HandoffNotes {
    const lines = text.replace(/\r\n?/g, '\n').split('\n');
    const marks = lines.flatMap((l, i) => { const k = noteKindOf(l); return k ? [{ i, k }] : []; });
    if (!marks.some((m) => m.k === 'facts')) {
        return { facts: '', nextSteps: tidyNote(lines.filter((l) => noteKindOf(l) !== 'nextSteps').join('\n'), limits.nextSteps) };
    }
    const parts: Record<NoteKind, string[]> = { facts: [], nextSteps: [] };
    marks.forEach((m, j) => { parts[m.k].push(...lines.slice(m.i + 1, marks[j + 1]?.i ?? lines.length)); });
    return { facts: tidyNote(parts.facts.join('\n'), limits.facts), nextSteps: tidyNote(parts.nextSteps.join('\n'), limits.nextSteps) };
}

/** 요약 본문에서 한 절(머리 줄 다음부터 다음 `## ` 줄 전까지)을 원문 그대로 읽는다. 없으면 빈 문자열. */
function sectionBlock(lines: string[], heading: string): string {
    const start = lines.indexOf(heading);
    if (start < 0) return '';
    let end = start + 1;
    while (end < lines.length && !lines[end].startsWith(SECTION_PREFIX)) end++;
    return lines.slice(start + 1, end).join('\n');
}

/**
 * PURE: 인계 요약(또는 후속 첫 메시지)에 실린 두 절을 다시 읽는다 — 확인된 사실은 머리 아래 안내 줄(HANDOFF_FACTS_CAPTION)을 떼고,
 * 다음에 할 일은 끝에 붙은 이어진 세션 안내를 뗀다. 없는 절은 빈 문자열.
 */
export function handoffNotesOf(summary: string): HandoffNotes {
    const lines = summary.split('\n');
    const facts = sectionBlock(lines, NOTE_HEADINGS.facts).split('\n');
    if (facts[0]?.trim() === HANDOFF_FACTS_CAPTION) facts.shift();
    return {
        facts: facts.join('\n').trim(),
        nextSteps: stripContinuationNotice(sectionBlock(lines, NOTE_HEADINGS.nextSteps)).trim(),
    };
}

/** PURE: 인계 요약 끝에 붙일 두 절 — 확인된 사실(머리·안내 줄·본문) 다음에 다음에 할 일. 본문이 빈 절은 싣지 않는다. 앞에 빈 줄을 둔다. */
export function handoffNotesText(notes: HandoffNotes): string {
    return (notes.facts ? `\n\n${NOTE_HEADINGS.facts}\n${HANDOFF_FACTS_CAPTION}\n${notes.facts}` : '')
        + (notes.nextSteps ? `\n\n${NOTE_HEADINGS.nextSteps}\n${notes.nextSteps}` : '');
}
