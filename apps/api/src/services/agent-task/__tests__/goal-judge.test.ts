/**
 * goal-judge 유닛테스트 — 목표 달성 판정 LLM 1회 호출의 반환 계약과 fail-open 안전속성.
 *
 * 이 모듈이 담당하는 계약은 판정 결과(true=달성 / false=미달성 / null=판정 불가)뿐이다.
 * 게이트(AGENT_TASK_GOAL_JUDGE)·아티팩트 유무 분기·마커([GOAL_INCOMPLETE])·failed(goal_incomplete)
 * 종료는 호출자(AgentTaskService)가 담당하며 agent-task-input-files.test.ts 가 통합 커버한다.
 * 여기서는 judge 가 false 를 돌려주는 경로(계약의 goal-judge 쪽 절반)와 fail-open 을 고정한다.
 */
import { judgeGoalAchieved, buildJudgeExecutionContext, buildJudgeToolEvidence,  judgeGoal, buildJudgeArtifactSummary, withUserRejectionsJudgeNote, withWorkspaceJudgeNote } from '../goal-judge';
import { AGENT_TASK_LIMITS } from '../../../config/runtime-limits';
import type { LLMClient } from '../../../llm';
import { buildContinuationSummary } from '../continuation';
import type { ChatMessage } from '../../../llm/types';

/** chat mock 을 심은 LLMClient 스텁 생성. */
function makeClient(chat: jest.Mock): LLMClient {
    return { chat } as unknown as LLMClient;
}

const signal = new AbortController().signal;

describe('withWorkspaceJudgeNote', () => {
    it('실제 파일 목록과 조회 성공한 빈 목록을 구분한다', () => {
        expect(withWorkspaceJudgeNote('ctx', ['output.txt'])).toContain('"output.txt"');
        expect(withWorkspaceJudgeNote('ctx', [])).toContain('WORKSPACE_FILES (0;');
    });

    it('파일이 많으면 전체 수를 남기고 일부 생략임을 표시한다', () => {
        const files = Array.from({ length: 200 }, (_, i) => `file-${i}.txt`);
        const note = withWorkspaceJudgeNote('ctx', files);
        expect(note).toContain('WORKSPACE_FILES (200;');
        expect(note).toContain('일부 생략');
        expect(note).not.toContain('file-199.txt');
    });
});

describe('judgeGoalAchieved', () => {
    it('응답이 {"achieved": true} 면 true(달성) 를 반환한다', async () => {
        const chat = jest.fn().mockResolvedValue({ content: '{"achieved": true, "reason": "완료"}' });
        await expect(judgeGoalAchieved(makeClient(chat), 'goal', 'answer', signal)).resolves.toBe(true);
    });

    it('응답이 {"achieved": false} 면 false(미달성) 를 반환한다 — 호출자가 failed(goal_incomplete) 로 이어감', async () => {
        const chat = jest.fn().mockResolvedValue({ content: '{"achieved": false, "reason": "입력 자료 없음"}' });
        await expect(judgeGoalAchieved(makeClient(chat), 'goal', 'answer', signal)).resolves.toBe(false);
    });

    it('공백이 섞인 "achieved" : true 도 파싱한다', async () => {
        const chat = jest.fn().mockResolvedValue({ content: '{ "achieved"  :   true }' });
        await expect(judgeGoalAchieved(makeClient(chat), 'goal', 'answer', signal)).resolves.toBe(true);
    });

    // ---- fail-open 안전속성 (핵심 계약: 판정이 본 작업을 죽이지 않는다) ----

    it('fail-open — client.chat 이 throw 하면 null 을 반환한다(예외 전파 금지)', async () => {
        const chat = jest.fn().mockRejectedValue(new Error('upstream 500'));
        await expect(judgeGoalAchieved(makeClient(chat), 'goal', 'answer', signal)).resolves.toBeNull();
    });

    it('fail-open — abort/타임아웃으로 reject 돼도 null 을 반환한다', async () => {
        const abortErr = Object.assign(new Error('aborted'), { name: 'AbortError' });
        const chat = jest.fn().mockRejectedValue(abortErr);
        await expect(judgeGoalAchieved(makeClient(chat), 'goal', 'answer', signal)).resolves.toBeNull();
    });

    it('fail-open — 응답에 achieved 키가 없어 파싱 불가면 null 을 반환한다', async () => {
        const chat = jest.fn().mockResolvedValue({ content: '판정하기 어렵습니다.' });
        await expect(judgeGoalAchieved(makeClient(chat), 'goal', 'answer', signal)).resolves.toBeNull();
    });

    it('fail-open — content 가 null/undefined 여도 throw 없이 null 을 반환한다', async () => {
        const chatNull = jest.fn().mockResolvedValue({ content: null });
        await expect(judgeGoalAchieved(makeClient(chatNull), 'goal', 'answer', signal)).resolves.toBeNull();
        const chatUndef = jest.fn().mockResolvedValue({});
        await expect(judgeGoalAchieved(makeClient(chatUndef), 'goal', 'answer', signal)).resolves.toBeNull();
    });

    // ---- 호출 규약: think:false·signal 전달, answer 길이 캡, executionContext 주입 ----

    it('판정 호출은 think:false 와 caller signal 을 그대로 전달한다', async () => {
        const chat = jest.fn().mockResolvedValue({ content: '{"achieved": true}' });
        await judgeGoalAchieved(makeClient(chat), 'goal', 'answer', signal);
        const advanced = chat.mock.calls[0][3];
        expect(advanced).toMatchObject({ think: false, signal });
    });

    it('answer 는 GOAL_JUDGE_MAX_ANSWER_CHARS 로 잘려 프롬프트에 들어간다(초과분 유실)', async () => {
        const chat = jest.fn().mockResolvedValue({ content: '{"achieved": true}' });
        const max = AGENT_TASK_LIMITS.GOAL_JUDGE_MAX_ANSWER_CHARS;
        const answer = 'A'.repeat(max) + 'B'.repeat(50); // 초과 50자는 'B'
        await judgeGoalAchieved(makeClient(chat), 'goal', answer, signal);
        const userPrompt: string = chat.mock.calls[0][0][1].content;
        expect(userPrompt).toContain('A'.repeat(10));
        expect(userPrompt).not.toContain('B'); // 캡 초과분은 프롬프트에 없어야 함
    });

    it('executionContext 를 넘기면 판정 프롬프트에 실행 기록으로 포함된다', async () => {
        const chat = jest.fn().mockResolvedValue({ content: '{"achieved": true}' });
        await judgeGoalAchieved(makeClient(chat), 'goal', 'answer', signal, '사용 도구: web_search\n턴 수: 3');
        const userPrompt: string = chat.mock.calls[0][0][1].content;
        expect(userPrompt).toContain('web_search');
        expect(userPrompt).toContain('턴 수: 3');
    });

    it('goal 과 answer 는 판정 프롬프트에 원문으로 실린다', async () => {
        const chat = jest.fn().mockResolvedValue({ content: '{"achieved": true}' });
        await judgeGoalAchieved(makeClient(chat), 'CSV 매출 합계 산출', '합계는 450 입니다', signal);
        const userPrompt: string = chat.mock.calls[0][0][1].content;
        expect(userPrompt).toContain('CSV 매출 합계 산출');
        expect(userPrompt).toContain('합계는 450 입니다');
    });
});

describe('buildJudgeExecutionContext', () => {
    it('사용 도구·턴수·계획 완료 상태를 렌더한다', () => {
        const ctx = buildJudgeExecutionContext(
            new Set(['web_search', 'python_execute']),
            3,
            [{ status: 'completed' }, { status: 'completed' }, { status: 'pending' }],
        );
        expect(ctx).toContain('사용 도구: web_search, python_execute');
        expect(ctx).toContain('턴 수: 3');
        // 부분 완료(2/3)는 싣지 않는다 — 모델이 마킹을 ~60% 생략해 "1/7" 이 미달성의 거짓 근거로 작동했다
        expect(ctx).not.toContain('계획:');
    });

    it('계획이 전부 완료일 때만 계획 줄을 싣는다 (긍정 증거 전용)', () => {
        const ctx = buildJudgeExecutionContext(new Set(['bash']), 2, [{ status: 'completed' }, { status: 'completed' }]);
        expect(ctx).toContain('계획: 2/2 단계 완료');
    });

    it('도구 미사용이면 "(없음 — 도구 미사용)" 로 표기한다', () => {
        const ctx = buildJudgeExecutionContext(new Set(), 1, []);
        expect(ctx).toContain('사용 도구: (없음 — 도구 미사용)');
        expect(ctx).toContain('턴 수: 1');
    });

    it('계획 스텝이 없으면 계획 줄을 생략한다', () => {
        const ctx = buildJudgeExecutionContext(new Set(['bash']), 2, []);
        expect(ctx).not.toContain('계획:');
    });

    // 회귀 고정(2026-08-15 실측 false negative): 모델이 완료 마킹을 생략하면 "0/N 완료"가
    // 미달성의 거짓 근거로 작동했다 — 완료 0이면 계획 줄 자체를 싣지 않는다.
    it('계획 완료가 0 이면 계획 줄을 싣지 않는다(마킹 누락이 미달성 근거로 오용되지 않게)', () => {
        const ctx = buildJudgeExecutionContext(
            new Set(['file_read', 'file_write']), 3,
            [{ status: 'in_progress' }, { status: 'not_started' }, { status: 'not_started' }],
        );
        expect(ctx).not.toContain('계획:');
        expect(ctx).toContain('file_write');
    });

    it('toolEvidence 를 넘기면 "최근 도구 실행 결과" 블록으로 포함된다', () => {
        const ctx = buildJudgeExecutionContext(new Set(['bash']), 2, [], '- bash: 기록됨: summary.txt');
        expect(ctx).toContain('최근 도구 실행 결과:');
        expect(ctx).toContain('기록됨: summary.txt');
    });
});

describe('buildJudgeToolEvidence', () => {
    it('같은 내용이라도 어떤 파일을 읽었는지 판정에 전달한다', () => {
        const evidence = buildJudgeToolEvidence([
            { role: 'assistant', content: '', tool_calls: [{ id: 'read', type: 'function', function: { name: 'str_replace_editor', arguments: { command: 'view', path: 'continuity.txt' } } }] },
            { role: 'tool', tool_call_id: 'read', tool_name: 'str_replace_editor', content: 'FIRST\nSECOND' },
        ]);
        expect(evidence).toContain('view continuity.txt');
        expect(evidence).toContain('FIRST SECOND');
    });

    it('이전 세그먼트의 결정적 도구 기록은 남기고 모델의 다음 단계 주장은 증거에서 뺀다', () => {
        const conv: ChatMessage[] = [
            { role: 'system', content: 'system' }, { role: 'user', content: 'create chain-one.txt' },
            { role: 'assistant', content: '', tool_calls: [{ id: 'write', type: 'function', function: { name: 'str_replace_editor', arguments: { command: 'create', path: 'chain-one.txt', file_text: 'FIRST' } } }] },
            { role: 'tool', tool_call_id: 'write', tool_name: 'str_replace_editor', content: '생성 완료: chain-one.txt' },
        ];
        const evidence = buildJudgeToolEvidence([{ role: 'user', content: buildContinuationSummary(conv, 'goal', { facts: '- unverified-fact-claim', nextSteps: 'unverified-next-step-claim' }) }]);
        expect(evidence).toContain('create chain-one.txt');
        expect(evidence).not.toContain('unverified-next-step-claim');
        expect(evidence).not.toContain('unverified-fact-claim'); // 모델이 쓴 "확인된 사실" 도 수행 증거가 아니다
    });
    it('tool 메시지만 골라 최근 N개를 도구명과 함께 한 줄씩 렌더한다', () => {
        const evidence = buildJudgeToolEvidence([
            { role: 'user', content: '목표' },
            { role: 'tool', content: 'e2e test folder', tool_name: 'file_read' },
            { role: 'assistant', content: '읽었습니다' },
            { role: 'tool', content: '기록됨:\nsummary.txt', tool_name: 'file_write' },
        ]);
        expect(evidence).toContain('- file_read: e2e test folder');
        // 개행은 공백으로 접혀 한 줄 항목이 된다
        expect(evidence).toContain('- file_write: 기록됨: summary.txt');
        expect(evidence).not.toContain('읽었습니다');
    });

    it('항목 수는 GOAL_JUDGE_EVIDENCE_MAX_ITEMS 로 캡되고 최근 것이 남는다', () => {
        const many = Array.from({ length: AGENT_TASK_LIMITS.GOAL_JUDGE_EVIDENCE_MAX_ITEMS + 3 }, (_, i) => (
            { role: 'tool', content: `result-${i}`, tool_name: 'bash' }
        ));
        const evidence = buildJudgeToolEvidence(many);
        expect(evidence.split('\n')).toHaveLength(AGENT_TASK_LIMITS.GOAL_JUDGE_EVIDENCE_MAX_ITEMS);
        expect(evidence).toContain(`result-${many.length - 1}`); // 마지막(최근) 포함
        expect(evidence).not.toContain('result-0'); // 가장 오래된 것 탈락
    });

    it('항목당 내용은 GOAL_JUDGE_EVIDENCE_ITEM_CHARS 로 잘린다', () => {
        const long = 'X'.repeat(AGENT_TASK_LIMITS.GOAL_JUDGE_EVIDENCE_ITEM_CHARS + 50);
        const evidence = buildJudgeToolEvidence([{ role: 'tool', content: long, tool_name: 'bash' }]);
        const line = evidence.split('\n')[0];
        expect(line.length).toBeLessThanOrEqual('- bash: '.length + AGENT_TASK_LIMITS.GOAL_JUDGE_EVIDENCE_ITEM_CHARS);
    });

    it('tool 메시지가 없으면 빈 문자열을 반환한다(EXECUTION 블록 미첨부)', () => {
        expect(buildJudgeToolEvidence([{ role: 'user', content: 'x' }])).toBe('');
    });
});

describe('judgeGoal — 사유 동반 판정', () => {
    const mk = (content: string | null) => ({ chat: jest.fn().mockResolvedValue({ content }) }) as never;
    it('achieved 와 reason 을 함께 돌려준다', async () => {
        const r = await judgeGoal(mk('{"achieved": false, "reason": "필요한 파일이 \\"없음\\""}'), 'g', 'a', new AbortController().signal);
        expect(r.achieved).toBe(false);
        expect(r.reason).toBe('필요한 파일이 "없음"');
    });
    it('파싱 불가면 achieved=null 이고 raw 에 응답 앞부분이 남는다', async () => {
        const r = await judgeGoal(mk('판정하기 어렵습니다.'), 'g', 'a', new AbortController().signal);
        expect(r.achieved).toBeNull();
        expect(r.raw).toContain('판정하기');
    });
    it('호출 실패도 throw 없이 null + error raw', async () => {
        const c = { chat: jest.fn().mockRejectedValue(new Error('boom')) } as never;
        const r = await judgeGoal(c, 'g', 'a', new AbortController().signal);
        expect(r.achieved).toBeNull();
        expect(r.raw).toContain('boom');
    });
});

describe('buildJudgeToolEvidence — terminate/plan 결과는 증거 창에서 제외', () => {
    it('terminate·plan_update 가 마지막 N개를 차지해도 실제 수행 증거가 남는다 (81b954b7 / 4185ca15 오판 재현)', () => {
        const conv = [
            { role: 'tool', tool_name: 'python_execute', content: 'render ok — 치환 56개·미치환 0개·경고 없음' },
            { role: 'tool', tool_name: 'file_ops', content: 'data.json report.html' },
            ...Array.from({ length: AGENT_TASK_LIMITS.GOAL_JUDGE_EVIDENCE_MAX_ITEMS }, () => ({ role: 'tool', tool_name: 'plan_update', content: '## 계획 (1/7 완료)' })),
            { role: 'tool', tool_name: 'terminate', content: '__TASK_TERMINATE__ success: 리포트 생성 완료' },
        ];
        const ev = buildJudgeToolEvidence(conv);
        expect(ev).toContain('render ok');
        expect(ev).toContain('data.json report.html');
        expect(ev).not.toContain('계획 (1/7');
        expect(ev).not.toContain('__TASK_TERMINATE__');
    });
});

describe('buildJudgeArtifactSummary — ANSWER 에서 떨어져 나간 산출물을 되돌려준다', () => {
    const art = (over = {}) => ({ kind: 'code', title: '변환 함수', lang: 'python', content: 'def f():\n    return 1', ...over });

    it('종류·제목·본문 앞부분을 싣는다', () => {
        const out = buildJudgeArtifactSummary([art()]);
        expect(out).toContain('[code/python]');
        expect(out).toContain('변환 함수');
        expect(out).toContain('def f()');
    });

    it('lang 이 없으면 kind 만 표기하고, 제목이 비면 표식으로 대체', () => {
        const out = buildJudgeArtifactSummary([art({ kind: 'markdown', lang: null, title: '' })]);
        expect(out).toContain('[markdown]');
        expect(out).toContain('(제목 없음)');
    });

    it('본문은 항목당 캡으로 자른다', () => {
        const out = buildJudgeArtifactSummary([art({ content: 'x'.repeat(5000) })]);
        expect(out.length).toBeLessThan(AGENT_TASK_LIMITS.GOAL_JUDGE_ARTIFACT_ITEM_CHARS + 200);
    });

    it('개수 상한을 넘는 산출물은 앞에서부터만 싣는다', () => {
        const many = Array.from({ length: AGENT_TASK_LIMITS.GOAL_JUDGE_ARTIFACT_MAX_ITEMS + 3 },
            (_, i) => art({ title: `t${i}` }));
        const out = buildJudgeArtifactSummary(many);
        expect(out).toContain('t0');
        expect(out).not.toContain(`t${AGENT_TASK_LIMITS.GOAL_JUDGE_ARTIFACT_MAX_ITEMS}`);
    });

    it('산출물이 없으면 빈 문자열 (프롬프트에 ARTIFACTS 섹션이 붙지 않는다)', () => {
        expect(buildJudgeArtifactSummary([])).toBe('');
    });
});

describe('withUserRejectionsJudgeNote', () => {
    it('거절 0건이면 수행 맥락을 그대로 돌려준다', () => {
        expect(withUserRejectionsJudgeNote('ctx', [])).toBe('ctx');
    });

    it('인자가 없거나 사유가 비면 표시를 채우고, 긴 사유는 자른다', () => {
        const out = withUserRejectionsJudgeNote('ctx', [
            { tool_name: 'bash', args: null, answer_text: null },
            { tool_name: 'write_file', args: { path: 'a.txt' }, answer_text: '가'.repeat(1000) },
        ]);
        expect(out.startsWith('ctx\n')).toBe(true);
        expect(out).toContain('- bash {} — 거절 사유: (사유 없음)');
        expect(out).toContain('- write_file {"path":"a.txt"} — 거절 사유: ');
        expect(out).not.toContain('가'.repeat(AGENT_TASK_LIMITS.GOAL_JUDGE_REJECTION_REASON_CHARS + 1));
    });
});
