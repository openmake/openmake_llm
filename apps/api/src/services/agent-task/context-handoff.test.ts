import { buildHandoffSummary, compactWithHandoff, isHandoffSummary, handoffUsedToolNames, handoffToolCallLines } from './context-handoff';
import { usedToolNamesFrom } from './turn-reentry';
import { CONTEXT_HANDOFF } from '../../config/agent-task-context';
import { AGENT_TASK_LONG_RUNNING } from '../../config/agent-task-long-running';
import { foldOldToolResults } from './context-fold';
import type { ChatMessage } from '../../llm/types';
import { CONTINUATION_NEXT_STEPS_HEADING, getContinuationNotice } from '../../prompts/agent-task-continuation';
import { HANDOFF_SECTIONS, HANDOFF_TRUNCATED_LINE } from '../../prompts/agent-task-context';
import { getVisionResultText } from '../../prompts/agent-task-vision';
import { handoffNotesOf, handoffNotesText } from './handoff-notes';

/** 메시지 하나를 글자 수로 세는 단순 추정기 — 테스트가 예산을 계산하기 쉽게 한다. */
const byChars = (msgs: ChatMessage[]): number => msgs.reduce((n, m) => n + m.content.length, 0);

function turn(t: number, name: string, args: Record<string, unknown>, result: string): ChatMessage[] {
    return [
        { role: 'assistant', content: '', tool_calls: [{ id: `c${t}`, type: 'function', function: { name, arguments: args } }] },
        { role: 'tool', content: result, tool_name: name, tool_call_id: `c${t}` },
    ];
}

function conv(): ChatMessage[] {
    return [
        { role: 'system', content: 'sys' },
        { role: 'user', content: '결제 모듈의 반올림 오류를 고쳐 주세요' },
        ...turn(0, 'bash', { command: 'npm test -- billing' }, `Error: [stderr]\n${'x'.repeat(400)}\nexpected 10.5 received 10.4\n[exit=1 900ms]`),
        ...turn(1, 'str_replace_editor', { command: 'view', path: 'src/billing/round.ts' }, 'v'.repeat(400)),
        ...turn(2, 'str_replace_editor', { command: 'str_replace', path: 'src/billing/round.ts' }, '치환 완료: src/billing/round.ts'),
        ...turn(3, 'bash', { command: 'npm test -- billing' }, `[stdout]\n${'o'.repeat(400)}\n[exit=0 800ms]`),
        ...turn(4, 'file_ops', { op: 'write', path: 'notes.md' }, '기록됨: notes.md'),
    ];
}

describe('buildHandoffSummary', () => {
    it('원래 요청·수행한 도구 호출·관련 파일·오류를 뽑는다', () => {
        const c = conv();
        const s = buildHandoffSummary(c.slice(2, 8), c[1].content);
        expect(isHandoffSummary(s)).toBe(true);
        expect(s).toContain('결제 모듈의 반올림 오류를 고쳐 주세요');
        expect(s).toContain('npm test -- billing');
        expect(s).toContain('view src/billing/round.ts');
        expect(s).toContain('str_replace src/billing/round.ts');
        expect(s).toContain('- src/billing/round.ts');
        expect(s).toContain('expected 10.5 received 10.4');
        // 파일 경로는 한 번만
        expect(s.split('- src/billing/round.ts').length - 1).toBe(1);
    });

    it('이미 접힌 스텁에서도 한 줄을 읽는다', () => {
        const c = conv();
        foldOldToolResults(c, { keepTurns: 1, minChars: 100, headChars: 40, minBatchSavedChars: 0 });
        const s = buildHandoffSummary(c.slice(2, 8), c[1].content);
        expect(s).toContain('npm test -- billing');
        expect(s).toContain('expected 10.5 received 10.4');
        expect(s).not.toContain('이미 읽고 처리한');
    });

    it('앞선 인계 요약이 버려지는 구간에 있으면 그 목록을 이어받는다', () => {
        const c = conv();
        const first = buildHandoffSummary(c.slice(2, 6), c[1].content);
        const second = buildHandoffSummary([{ role: 'user', content: first }, ...c.slice(6, 10)], c[1].content);
        expect(second).toContain('view src/billing/round.ts');       // 첫 요약에서
        expect(second).toContain('str_replace src/billing/round.ts'); // 새 구간에서
        expect(second.split('[인계 요약]').length - 1).toBe(1);
        expect(second.split('expected 10.5 received 10.4').length - 1).toBeLessThanOrEqual(2); // 호출 목록 + 오류
    });
});

describe('compactWithHandoff', () => {
    it('예산을 넘으면 오래된 메시지를 요약 하나로 바꾸고 system·목표·최근 턴은 남긴다', () => {
        const c = conv();
        const before = c.length;
        const tail = c.slice(-2).map((m) => ({ ...m }));
        const r = compactWithHandoff(c, 900, byChars);
        expect(r.dropped).toBeGreaterThan(0);
        expect(c.length).toBeLessThan(before);
        expect(c[0].content).toBe('sys');
        expect(c[1].content).toContain('결제 모듈');
        expect(c[2].role).toBe('user');
        expect(isHandoffSummary(c[2].content)).toBe(true);
        expect(c.slice(-2)).toEqual(tail);
        // 남은 구간이 고아 tool 메시지로 시작하지 않는다
        expect(c[3].role).not.toBe('tool');
        // tool 메시지는 모두 앞선 assistant 의 호출과 짝이 맞는다
        const ids = new Set(c.flatMap((m) => m.tool_calls?.map((tc) => tc.id) ?? []));
        expect(c.filter((m) => m.role === 'tool').every((m) => ids.has(m.tool_call_id))).toBe(true);
    });

    it('예산 안이면 아무 것도 바꾸지 않는다', () => {
        const c = conv();
        const before = JSON.stringify(c);
        expect(compactWithHandoff(c, 1_000_000, byChars)).toEqual({ dropped: 0 });
        expect(JSON.stringify(c)).toBe(before);
    });

    it('버리는 메시지에 실린 사용자용 조각은 요약이 이어 싣는다', () => {
        const c = conv();
        c[3].toolAnswers = ['[설치 확인](/install/p1)'];
        compactWithHandoff(c, 900, byChars);
        c.push(...turn(5, 'bash', { command: 'git status' }, `[stdout]\n${'s'.repeat(900)}\n[exit=0 5ms]`));
        compactWithHandoff(c, 900, byChars);
        expect(c.filter((m) => m.toolAnswers).map((m) => [isHandoffSummary(m.content), m.toolAnswers])).toEqual([[true, ['[설치 확인](/install/p1)']]]);
    });

    it('최근 턴 하나가 예산보다 커도 그 턴(assistant+tool)은 통째로 남긴다', () => {
        const c = conv();
        compactWithHandoff(c, 10, byChars);
        const last = c[c.length - 1];
        expect(last.role).toBe('tool');
        expect(c[c.length - 2].tool_calls?.[0].id).toBe(last.tool_call_id);
    });

    it('두 번 줄여도 요약은 하나만 남는다', () => {
        const c = conv();
        compactWithHandoff(c, 900, byChars);
        c.push(...turn(5, 'bash', { command: 'git status' }, `[stdout]\n${'s'.repeat(900)}\n[exit=0 5ms]`));
        compactWithHandoff(c, 900, byChars);
        expect(c.filter((m) => isHandoffSummary(m.content)).length).toBe(1);
        expect(c[2].content).toContain('npm test -- billing');
    });
});

describe('구간 안 압축 — 후속 세그먼트의 첫 메시지(인계문)가 버려질 때', () => {
    const NEXT = '1. crop 스크립트를 쓴다\n2. 슬라이드를 만든다';
    const FACTS = '- 단 경계 y: 103-259, 318-476\n- 부를 순서: 1절 → 후렴 (불확실)';
    /** 후속 세그먼트의 시드 — [system, 목표, 인계 요약 + 다음에 할 일 + 이어진 세션 안내](continuation 의 seeded 와 같은 모양) */
    function successorConv(withFacts = false): ChatMessage[] {
        const c = conv();
        const prev = withFacts
            ? buildHandoffSummary(c.slice(2, 6), c[1].content, { facts: FACTS, nextSteps: NEXT })
            : `${buildHandoffSummary(c.slice(2, 6), c[1].content)}\n\n${CONTINUATION_NEXT_STEPS_HEADING}\n${NEXT}`;
        return [
            c[0], c[1],
            { role: 'user', content: `${prev}\n\n${getContinuationNotice(1, 'tokens', { facts: withFacts })}` },
            ...turn(10, 'bash', { command: 'python3 crop.py' }, `[stdout]\n${'c'.repeat(600)}\n[exit=0 5ms]`),
            ...turn(11, 'bash', { command: 'ls out' }, `[stdout]\n${'l'.repeat(600)}\n[exit=0 5ms]`),
        ];
    }
    const more = (t: number): ChatMessage[] => turn(t, 'bash', { command: `echo ${t}` }, `[stdout]\n${'m'.repeat(600)}\n[exit=0 5ms]`);

    it('앞 세션이 적은 "다음에 할 일" 이 새 요약에 원문 그대로 남는다(이어진 세션 안내는 빼고)', () => {
        const c = successorConv();
        expect(compactWithHandoff(c, 900, byChars).dropped).toBeGreaterThan(0);
        expect(isHandoffSummary(c[2].content)).toBe(true);
        expect(c[2].content).toContain(`${CONTINUATION_NEXT_STEPS_HEADING}\n${NEXT}`);
        expect(c[2].content).not.toContain('이어진 세션 1');
        expect(c[2].content).toContain('python3 crop.py');
    });

    it('"확인된 사실" 도 원문 그대로 남고, 다음에 할 일보다 앞에 있다', () => {
        const c = successorConv(true);
        compactWithHandoff(c, 1500, byChars);
        expect(handoffNotesOf(c[2].content)).toEqual({ facts: FACTS, nextSteps: NEXT });
        expect(c[2].content.indexOf(HANDOFF_SECTIONS.facts)).toBeLessThan(c[2].content.indexOf(HANDOFF_SECTIONS.nextSteps));
    });

    it('여러 번 압축해도 두 절은 하나씩만 — 겹치며 늘어나지 않는다', () => {
        const c = successorConv(true);
        compactWithHandoff(c, 1500, byChars);
        const once = handoffNotesText(handoffNotesOf(c[2].content)).length;
        for (let t = 20; t < 24; t++) {
            c.push(...more(t));
            compactWithHandoff(c, 1500, byChars);
        }
        const s = c[2].content;
        expect(c.filter((m) => isHandoffSummary(m.content))).toHaveLength(1);
        expect(s.split(HANDOFF_SECTIONS.facts)).toHaveLength(2);
        expect(s.split(HANDOFF_SECTIONS.nextSteps)).toHaveLength(2);
        expect(handoffNotesText(handoffNotesOf(s)).length).toBe(once);
        expect(s).toContain('echo 22'); // 기록은 이어진다
    });
});

describe('인계 요약의 인계 노트(확인된 사실·다음에 할 일)', () => {
    const big = (): ChatMessage[] => Array.from({ length: CONTEXT_HANDOFF.MAX_CALLS + 5 }, (_, i) =>
        turn(i, 'bash', { command: `echo ${'x'.repeat(200)} ${i}` }, '[stdout]\nok\n[exit=0 5ms]')).flat();

    it('기록이 SUMMARY_MAX_CHARS 를 넘어 잘려도 두 절은 온전히 끝에 남는다(절마다 상한은 따로)', () => {
        const facts = Array.from({ length: 80 }, (_, i) => `- 사실 ${i}: ${'값'.repeat(60)}`).join('\n');
        expect(facts.length).toBeGreaterThan(AGENT_TASK_LONG_RUNNING.HANDOFF_FACTS_MAX_CHARS);
        const s = buildHandoffSummary(big(), '목표', { facts, nextSteps: '1. 결과물 만들기' });
        const notes = handoffNotesOf(s);
        expect(notes.nextSteps).toBe('1. 결과물 만들기');
        expect(notes.facts.length).toBeLessThanOrEqual(AGENT_TASK_LONG_RUNNING.HANDOFF_FACTS_MAX_CHARS);
        expect(notes.facts.startsWith('- 사실 0: ')).toBe(true);
        expect(notes.facts.endsWith(HANDOFF_TRUNCATED_LINE)).toBe(true);
        // 기록 몫은 종전 상한 그대로
        expect(s.indexOf(`\n\n${HANDOFF_SECTIONS.facts}`)).toBeLessThanOrEqual(CONTEXT_HANDOFF.SUMMARY_MAX_CHARS);
    });

    it('새로 받은 절이 앞선 요약의 절을 대신하고, 빈 절은 앞선 요약의 것을 잇는다', () => {
        const prev = buildHandoffSummary(conv().slice(2, 6), '목표', { facts: '- 옛 사실', nextSteps: '1. 옛 할 일' });
        const dropped: ChatMessage[] = [{ role: 'user', content: prev }, ...conv().slice(6)];
        expect(handoffNotesOf(buildHandoffSummary(dropped, '목표', { facts: '- 새 사실', nextSteps: '1. 새 할 일' }))).toEqual({ facts: '- 새 사실', nextSteps: '1. 새 할 일' });
        expect(handoffNotesOf(buildHandoffSummary(dropped, '목표', { facts: '  ', nextSteps: '1. 새 할 일' }))).toEqual({ facts: '- 옛 사실', nextSteps: '1. 새 할 일' });
        expect(handoffNotesOf(buildHandoffSummary(dropped, '목표'))).toEqual({ facts: '- 옛 사실', nextSteps: '1. 옛 할 일' });
    });

    it('압축의 요약 몫에 이어받을 두 절의 크기를 더해 둔다 — 줄인 뒤에도 목표 크기를 넘지 않는다', () => {
        const limits = { facts: AGENT_TASK_LONG_RUNNING.HANDOFF_FACTS_MAX_CHARS, nextSteps: AGENT_TASK_LONG_RUNNING.HANDOFF_TURN_MAX_CHARS };
        const facts = Array.from({ length: 200 }, (_, i) => `- 사실 ${i}: ${'값'.repeat(40)}`).join('\n');
        const next = Array.from({ length: 100 }, (_, i) => `${i + 1}. 할 일 ${'일'.repeat(40)}`).join('\n');
        const c = conv();
        const seed = buildHandoffSummary(c.slice(2, 4), c[1].content, { facts, nextSteps: next });
        expect(seed.length).toBeGreaterThan(limits.facts + limits.nextSteps); // 두 절이 상한까지 찼다
        const conversation: ChatMessage[] = [c[0], c[1], { role: 'user', content: seed }];
        for (let t = 30; t < 60; t++) conversation.push(...turn(t, 'bash', { command: `echo ${t}` }, `[stdout]\n${'r'.repeat(600)}\n[exit=0 5ms]`));
        const target = byChars(conversation.slice(0, 2)) + CONTEXT_HANDOFF.SUMMARY_MAX_CHARS + limits.facts + limits.nextSteps + 2000;
        expect(compactWithHandoff(conversation, target, byChars).dropped).toBeGreaterThan(0);
        expect(byChars(conversation)).toBeLessThanOrEqual(target);
    });

    it('이미지 보기 호출은 요약의 호출 목록에 파일 경로와 관찰 기록 앞부분으로 남는다', () => {
        const dropped = turn(0, 'analyze_image', { image_path: 'uploads/a.png', question: '몇 단인가' }, getVisionResultText('uploads/a.png', '3단 악보, 각 단 4마디.'));
        expect(handoffToolCallLines(buildHandoffSummary(dropped, '목표'))).toEqual(['analyze_image uploads/a.png → 성공 (3단 악보, 각 단 4마디.)']);
    });
});

describe('인계 요약의 사용 도구 이름 — 재개 때 usedTools 복원', () => {
    it('요약이 버려진 구간의 도구 이름을 지니고, usedToolNamesFrom 이 그것을 읽는다', () => {
        const c = conv();
        compactWithHandoff(c, 900, byChars);
        // 요약으로 바뀐 구간의 str_replace_editor 는 대화의 tool 메시지에 더는 없다.
        expect(c.some((m) => m.role === 'tool' && m.tool_name === 'str_replace_editor')).toBe(false);
        expect(handoffUsedToolNames(c[2].content).sort()).toEqual(['bash', 'str_replace_editor']);
        expect([...usedToolNamesFrom(c)].sort()).toEqual(['bash', 'file_ops', 'str_replace_editor']);
    });

    it('체크포인트 직렬화·역직렬화를 거쳐도 복원된다', () => {
        const c = conv();
        compactWithHandoff(c, 900, byChars);
        const restored = JSON.parse(JSON.stringify({ conversation: c, completedTurn: 5 })).conversation as ChatMessage[];
        expect([...usedToolNamesFrom(restored)].sort()).toEqual(['bash', 'file_ops', 'str_replace_editor']);
    });

    it('두 번째 요약이 앞선 요약을 이어받아도 이름 집합이 유지된다', () => {
        const c = conv();
        compactWithHandoff(c, 900, byChars);
        c.push(...turn(5, 'web_search', { query: 'q' }, 'w'.repeat(900)));
        c.push(...turn(6, 'bash', { command: 'git status' }, `[stdout]\n${'s'.repeat(900)}\n[exit=0 5ms]`));
        compactWithHandoff(c, 900, byChars);
        expect(c.filter((m) => isHandoffSummary(m.content)).length).toBe(1);
        expect(handoffUsedToolNames(c[2].content).sort()).toEqual(['bash', 'file_ops', 'str_replace_editor', 'web_search']);
        expect([...usedToolNamesFrom(c)].sort()).toEqual(['bash', 'file_ops', 'str_replace_editor', 'web_search']);
    });

    it('"수행한 호출" 목록이 상한으로 잘려도 이름 집합은 온전하다', () => {
        const dropped: ChatMessage[] = [
            ...turn(0, 'str_replace_editor', { command: 'str_replace', path: 'a.ts' }, '치환 완료: a.ts'),
            ...Array.from({ length: CONTEXT_HANDOFF.MAX_CALLS + 20 }, (_, i) =>
                turn(i + 1, 'bash', { command: `echo ${'x'.repeat(300)} ${i}` }, '[stdout]\nok\n[exit=0 5ms]')).flat(),
        ];
        const s = buildHandoffSummary(dropped, '목표');
        expect(s.length).toBeLessThanOrEqual(CONTEXT_HANDOFF.SUMMARY_MAX_CHARS);
        expect(s).not.toContain('str_replace a.ts'); // 호출 목록에서는 밀려났다
        expect(handoffUsedToolNames(s).sort()).toEqual(['bash', 'str_replace_editor']);
    });

    it('요약이 아닌 본문에서는 아무 이름도 읽지 않는다', () => {
        expect(handoffUsedToolNames('사용한 도구: bash')).toEqual([]);
        expect([...usedToolNamesFrom([{ role: 'user', content: '사용한 도구: bash 로 해줘' }])]).toEqual([]);
    });
});

describe('긴 작업의 인계 기록 예산', () => {
    it('넘치면 최근 호출, 경로, 오류를 완전한 줄로 유지하고 같은 오류 목록을 중복하지 않는다', () => {
        const messages = Array.from({ length: 60 }, (_, i) => turn(i, 'bash',
            { command: 'run-' + i + '-' + 'x'.repeat(130) }, 'Error: failure-' + i + '-' + 'y'.repeat(170))).flat();
        messages.push(...turn(60, 'file_ops', { op: 'write', path: 'last.txt' }, 'ok'));
        messages.push(...turn(61, 'bash', { command: 'check-final' }, 'Error: last-failure'));
        messages.push(...turn(62, 'bash', { command: 'check-final' }, 'Error: last-failure'));
        const s = buildHandoffSummary(messages, '목표', { facts: '확인', nextSteps: '재검증' });
        expect(s.indexOf(HANDOFF_SECTIONS.facts)).toBeLessThanOrEqual(CONTEXT_HANDOFF.SUMMARY_MAX_CHARS + 2);
        expect(handoffToolCallLines(s).slice(-2).every(line => line.includes('check-final'))).toBe(true);
        expect(s).toContain('- last.txt');
        const errors = s.split(HANDOFF_SECTIONS.errors)[1];
        expect(errors?.split('check-final')).toHaveLength(2);
        const next = buildHandoffSummary([{ role: 'user', content: s }], '목표');
        expect(handoffToolCallLines(next).at(-1)).toContain('check-final');
        expect(handoffNotesOf(next)).toEqual({ facts: '확인', nextSteps: '재검증' });
    });

    it('0개로 설정한 목록에는 항목을 싣지 않는다', () => {
        const limit = jest.replaceProperty(CONTEXT_HANDOFF, 'MAX_CALLS', 0);
        try {
            expect(handoffToolCallLines(buildHandoffSummary(conv().slice(2), '목표'))).toEqual([]);
        } finally { limit.restore(); }
    });
});
