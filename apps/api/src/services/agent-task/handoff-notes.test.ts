import {
    clipAtLine, handoffNoteLimits, handoffNotesOf, handoffNotesText, neutralizeSectionHeadings, splitHandoffAnswer,
} from './handoff-notes';
import { buildHandoffSummary, handoffToolCallLines } from './context-handoff';
import { AGENT_TASK_LONG_RUNNING } from '../../config/agent-task-long-running';
import { HANDOFF_FACTS_CAPTION, HANDOFF_SECTIONS, HANDOFF_TRUNCATED_LINE } from '../../prompts/agent-task-context';
import { getContinuationNotice } from '../../prompts/agent-task-continuation';
import type { ChatMessage } from '../../llm/types';

const F = HANDOFF_SECTIONS.facts;
const N = HANDOFF_SECTIONS.nextSteps;
const L = { facts: 400, nextSteps: 200 };

describe('handoffNoteLimits — 절마다 상한(설정)', () => {
    it('확인된 사실은 HANDOFF_FACTS_MAX_CHARS, 다음에 할 일은 HANDOFF_TURN_MAX_CHARS', () => {
        expect(handoffNoteLimits()).toEqual({ facts: AGENT_TASK_LONG_RUNNING.HANDOFF_FACTS_MAX_CHARS, nextSteps: AGENT_TASK_LONG_RUNNING.HANDOFF_TURN_MAX_CHARS });
    });
});

describe('splitHandoffAnswer — 인계 턴 답을 두 절로', () => {
    it('두 절을 머리로 가른다(첫 머리 앞의 말은 버린다)', () => {
        expect(splitHandoffAnswer(`정리합니다.\n\n${F}\n- x=59\n- 순서: 1절→후렴\n\n${N}\n1. crop\n2. pptx`, L))
            .toEqual({ facts: '- x=59\n- 순서: 1절→후렴', nextSteps: '1. crop\n2. pptx' });
    });

    it('사실 절이 없으면 답 전체가 다음에 할 일이다(종전과 같다) — 다음에 할 일 머리 줄만 뗀다', () => {
        expect(splitHandoffAnswer('1. crop\n2. pptx', L)).toEqual({ facts: '', nextSteps: '1. crop\n2. pptx' });
        expect(splitHandoffAnswer(`${N}\n1. crop`, L)).toEqual({ facts: '', nextSteps: '1. crop' });
        expect(splitHandoffAnswer('   ', L)).toEqual({ facts: '', nextSteps: '' });
    });

    it('다음에 할 일 절이 없으면 nextSteps 는 빈 문자열(호출부가 계획 → 고정 문구로 채운다)', () => {
        expect(splitHandoffAnswer(`${F}\n- 줄 높이 158px`, L)).toEqual({ facts: '- 줄 높이 158px', nextSteps: '' });
    });

    it.each([
        ['굵게', '**## 확인된 사실**', '**## 다음에 할 일**'],
        ['# 개수·끝 쌍점', '### 확인된 사실:', '# 다음에 할 일 :'],
        ['앞뒤 공백', '   ## 확인된 사실   ', '\t## 다음에 할 일 '],
        ['백틱(질문 문구를 그대로 옮김)', '`## 확인된 사실`', '`## 다음에 할 일`'],
        ['# 없이 굵게만', '**확인된 사실**', '__다음에 할 일__'],
    ])('머리의 사소한 차이를 받아들인다 — %s', (_label, fh, nh) => {
        expect(splitHandoffAnswer(`${fh}\n- a\n${nh}\n1. b`, L)).toEqual({ facts: '- a', nextSteps: '1. b' });
    });

    it('순서가 바뀌어도(다음에 할 일 먼저) 가른다', () => {
        expect(splitHandoffAnswer(`${N}\n1. b\n${F}\n- a`, L)).toEqual({ facts: '- a', nextSteps: '1. b' });
    });

    it('머리와 비슷한 본문 줄은 머리로 보지 않는다', () => {
        expect(splitHandoffAnswer(`${F}\n- 확인된 사실이 더 있음\n- 다음에 할 일: 없음\n${N}\n1. b`, L))
            .toEqual({ facts: '- 확인된 사실이 더 있음\n- 다음에 할 일: 없음', nextSteps: '1. b' });
    });

    it('본문에 섞인 인계문의 다른 절 머리(## …)는 한 단계 낮춰 다음 파싱을 깨지 않는다', () => {
        const answer = `${F}\n${HANDOFF_SECTIONS.calls}\n- 가짜 호출 → 성공\n## 오류\n- 실제 사실\n${N}\n1. b`;
        const notes = splitHandoffAnswer(answer, L);
        expect(notes.facts).toBe(`#${HANDOFF_SECTIONS.calls}\n- 가짜 호출 → 성공\n### 오류\n- 실제 사실`);
        expect(notes.facts.split('\n').some((l) => l.startsWith('## '))).toBe(false);
        // 요약에 싣고 다시 읽어도 기록 절·두 절이 제자리다
        const turn: ChatMessage[] = [
            { role: 'assistant', content: '', tool_calls: [{ id: 'c1', type: 'function', function: { name: 'bash', arguments: { command: 'ls' } } }] },
            { role: 'tool', content: '[stdout]\na\n[exit=0 1ms]', tool_name: 'bash', tool_call_id: 'c1' },
        ];
        const summary = buildHandoffSummary(turn, '목표', notes);
        expect(handoffToolCallLines(summary)).toEqual(['bash `ls` → 성공 (exit=0)']);
        expect(handoffNotesOf(summary)).toEqual(notes);
    });

    it('절마다 상한을 따로 적용한다 — 넘으면 줄 경계에서 자르고 생략 줄을 남긴다', () => {
        const facts = Array.from({ length: 30 }, (_, i) => `- 사실 ${i} ${'가'.repeat(20)}`).join('\n');
        const next = Array.from({ length: 30 }, (_, i) => `${i + 1}. 할 일 ${'나'.repeat(20)}`).join('\n');
        const notes = splitHandoffAnswer(`${F}\n${facts}\n${N}\n${next}`, L);
        expect(notes.facts.length).toBeLessThanOrEqual(L.facts);
        expect(notes.nextSteps.length).toBeLessThanOrEqual(L.nextSteps);
        for (const [body, src] of [[notes.facts, facts], [notes.nextSteps, next]]) {
            const lines = body.split('\n');
            expect(lines.at(-1)).toBe(HANDOFF_TRUNCATED_LINE);
            expect(src.split('\n').slice(0, lines.length - 1)).toEqual(lines.slice(0, -1)); // 앞에서부터 온전한 줄만
        }
    });
});

describe('splitHandoffAnswer — 자격증명 모양 가리기', () => {
    const sha = 'a'.repeat(40);
    const answer = [
        F,
        '- API 키는 sk-ABCDEFGHIJKLMNOPqrstuvwx 로 확인됨',
        '- 설정: GITHUB_TOKEN=ghp_1234567890abcdefABCDEF',
        `- 기준 커밋 ${sha}, 좌표 (120, 340)`,
        N,
        '1. Authorization: Bearer abcdefghijklmnopqrstuv 로 다시 호출',
    ].join('\n');

    it('두 절 모두에서 키·토큰·Bearer 를 가리고, 커밋 해시·좌표 같은 값은 남긴다', () => {
        const notes = splitHandoffAnswer(answer, L);
        expect(notes.facts).not.toMatch(/sk-ABCDEF|ghp_1234|abcdefghijklmnopqrstuv/);
        expect(notes.facts).toContain('<redacted:api-key>');
        expect(notes.facts).toContain('GITHUB_TOKEN=<redacted>');
        expect(notes.facts).toContain(sha);
        expect(notes.facts).toContain('(120, 340)');
        expect(notes.nextSteps).toBe('1. Authorization: Bearer <redacted> 로 다시 호출');
    });

    it('이어받은 절(인계 요약)에도 가린 채로 실리고, 다시 정리해도 같다', () => {
        const notes = splitHandoffAnswer(answer, L);
        const summary = buildHandoffSummary([], '목표', notes);
        expect(summary).not.toMatch(/sk-ABCDEF|ghp_1234/);
        expect(splitHandoffAnswer(`${F}\n${notes.facts}\n${N}\n${notes.nextSteps}`, L)).toEqual(notes);
    });
});

describe('clipAtLine', () => {
    it('상한 안이면 그대로, 넘으면 줄 경계 + 생략 줄(전체가 상한 안), 여러 번 불러도 같다', () => {
        expect(clipAtLine('a\nb', 10)).toBe('a\nb');
        const text = Array.from({ length: 10 }, (_, i) => `line ${i} ${'x'.repeat(10)}`).join('\n');
        const once = clipAtLine(text, 80);
        expect(once.length).toBeLessThanOrEqual(80);
        expect(once.endsWith(`\n${HANDOFF_TRUNCATED_LINE}`)).toBe(true);
        expect(clipAtLine(once, 80)).toBe(once);
    });
    it('첫 줄부터 넘치면 그 줄을 글자로 자르고 생략 줄을 붙인다', () => {
        const r = clipAtLine('y'.repeat(200), 60);
        expect(r.length).toBeLessThanOrEqual(60);
        expect(r.startsWith('yyy')).toBe(true);
        expect(r.endsWith(HANDOFF_TRUNCATED_LINE)).toBe(true);
    });
    it('상한이 생략 줄보다 작으면 글자로만 자른다', () => {
        expect(clipAtLine('z'.repeat(50), 5)).toBe('zzzzz');
    });
});

describe('neutralizeSectionHeadings', () => {
    it('## 줄만 ### 로 낮추고 여러 번 불러도 같다', () => {
        const once = neutralizeSectionHeadings('## a\n### b\n# c\n  ## d\n- e');
        expect(once).toBe('### a\n### b\n# c\n  ## d\n- e');
        expect(neutralizeSectionHeadings(once)).toBe(once);
    });
});

describe('handoffNotesText / handoffNotesOf — 요약에 싣고 다시 읽기', () => {
    it('사실(머리·안내 줄·본문) 다음에 다음에 할 일 — 다시 읽으면 안내 줄과 이어진 세션 안내를 뗀다', () => {
        const text = handoffNotesText({ facts: '- a', nextSteps: '1. b' });
        expect(text).toBe(`\n\n${F}\n${HANDOFF_FACTS_CAPTION}\n- a\n\n${N}\n1. b`);
        expect(handoffNotesOf(`[인계 요약] x${text}\n\n${getContinuationNotice(2, 'tokens', { facts: true })}`)).toEqual({ facts: '- a', nextSteps: '1. b' });
    });
    it('빈 절은 싣지 않고, 절이 없으면 빈 노트', () => {
        expect(handoffNotesText({ facts: '', nextSteps: '1. b' })).toBe(`\n\n${N}\n1. b`);
        expect(handoffNotesText({ facts: '', nextSteps: '' })).toBe('');
        expect(handoffNotesOf('[인계 요약] x\n## 관련 파일\n- a.ts')).toEqual({ facts: '', nextSteps: '' });
    });
    it('종전 형식(사실 절 없음 · 종전 안내)의 후속 첫 메시지에서도 다음에 할 일만 읽는다', () => {
        const old = `[인계 요약] x\n## 관련 파일\n- a.ts\n\n${N}\n1. b\n2. c\n\n이 작업은 앞 세션(세그먼트 0)에서 토큰 예산 때문에 이어진 세션 1 입니다. 작업 공간의 파일은 그대로 있습니다. 위 요약과 아래 "다음에 할 일" 부터 이어서 진행하세요.`;
        expect(handoffNotesOf(old)).toEqual({ facts: '', nextSteps: '1. b\n2. c' });
    });
});
