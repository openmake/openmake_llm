import { detectOutputRepetition, cutRepeatedOutput, retryRepeatedAnswer, goalRequestsRepetition } from './output-repetition';
import { OUTPUT_REPETITION_CUT_MARKER, getOutputRepetitionRetryNudge } from '../../prompts/agent-task-turn-loop';
import { getAgentTaskSteeringInjection } from '../../prompts/agent-task-prompt';
import { buildTaskTurnContext } from '../../prompts/agent-task-turn-context';
import type { ChatMessage } from '../../llm/types';
import { AGENT_TASK_TURN_LOOP } from '../../config/agent-task-turn-loop';

const unit = '다음 단계로 설정 파일을 다시 확인하고 테스트를 실행한 뒤 결과를 정리해서 보고하겠습니다. 잠시만 기다려 주세요. ';

describe('detectOutputRepetition — 응답 본문의 짧은 구간 반복', () => {
    it('같은 구간이 임계 횟수 이상 되풀이되면 횟수와 표본을 돌려준다', () => {
        expect(unit.length).toBeGreaterThanOrEqual(AGENT_TASK_TURN_LOOP.OUTPUT_REPETITION_WINDOW_CHARS);
        const r = detectOutputRepetition(`서론입니다.\n${unit.repeat(7)}`);
        expect(r).not.toBeNull();
        expect(r!.repeats).toBeGreaterThanOrEqual(AGENT_TASK_TURN_LOOP.OUTPUT_REPETITION_MIN_REPEATS);
        expect(unit.repeat(2)).toContain(r!.sample);
    });

    it('임계 미만의 반복과 보통 글은 잡지 않는다', () => {
        expect(detectOutputRepetition(unit.repeat(AGENT_TASK_TURN_LOOP.OUTPUT_REPETITION_MIN_REPEATS - 1))).toBeNull();
        const prose = Array.from({ length: 80 }, (_, i) => `${i}번째 항목은 값이 ${i * 37}이고 상태는 ${i % 3 === 0 ? '정상' : '확인 필요'}입니다.`).join('\n');
        expect(detectOutputRepetition(prose)).toBeNull();
        expect(detectOutputRepetition('')).toBeNull();
        expect(detectOutputRepetition(null)).toBeNull();
    });

    it('구분선·공백처럼 글자 종류가 적은 구간은 반복으로 보지 않는다', () => {
        expect(detectOutputRepetition(`제목\n${'-'.repeat(600)}\n본문`)).toBeNull();
        expect(detectOutputRepetition(`${'| --- '.repeat(120)}|`)).toBeNull();
    });

    it('겹쳐 있는 구간은 한 번으로 센다', () => {
        // 60자보다 조금 긴 문장 하나는 창을 한 글자씩 밀어도 반복이 아니다.
        expect(detectOutputRepetition(unit)).toBeNull();
    });
});

describe('detectOutputRepetition — 반복이 시작된 지점', () => {
    it('cutAt 은 되풀이되는 단위가 한 번 끝난 자리다(앞의 글과 첫 단위는 남는다)', () => {
        const intro = '분석 결과를 정리합니다.\n';
        const text = `${intro}${unit.repeat(7)}`;
        const r = detectOutputRepetition(text)!;
        expect(text.slice(0, r.cutAt)).toBe(`${intro}${unit}`);
        expect(cutRepeatedOutput(text, r.cutAt)).toBe(`${intro}${unit.trimEnd()}${OUTPUT_REPETITION_CUT_MARKER}`);
    });

    it('반례 — 같은 머리글 행을 가진 표가 여럿이어도 걸리지 않는다', () => {
        const header = '| 지역 이름 | 2026년 3분기 매출(백만 원) | 전년 동기 대비 증감률 | 담당 부서와 비고 사항 |\n| --- | --- | --- | --- |\n';
        expect(header.length).toBeGreaterThanOrEqual(AGENT_TASK_TURN_LOOP.OUTPUT_REPETITION_WINDOW_CHARS);
        const tables = Array.from({ length: 7 }, (_, t) =>
            `### ${t + 1}월 실적\n${header}${Array.from({ length: 3 }, (_, i) => `| 지역${t}-${i} | ${(t + 1) * (i + 3) * 17} | ${t - i}% | 영업 ${i}팀 |`).join('\n')}\n`).join('\n');
        expect(detectOutputRepetition(tables)).toBeNull();
    });

    it('반례 — 같은 접두로 시작하는 목록 항목은 걸리지 않는다', () => {
        const prefix = '- 2026년 3분기 서울 지역 영업 본부 매출 실적 보고서의 요약 항목(단위: 백만 원, 부가세 별도) — ';
        expect(prefix.length).toBeGreaterThanOrEqual(AGENT_TASK_TURN_LOOP.OUTPUT_REPETITION_WINDOW_CHARS);
        const list = Array.from({ length: 12 }, (_, i) => `${prefix}${i + 1}번 지점: ${(i + 2) * 131}`).join('\n');
        expect(detectOutputRepetition(list)).toBeNull();
    });
});

describe('retryRepeatedAnswer — 반복으로 잘린 최종 답변은 한 번 다시 요청한다', () => {
    const cut = (content: string, extra: Record<string, unknown> = {}) => ({ result: { role: 'assistant' as const, content, metrics: { prompt_tokens: 100, completion_tokens: 40 }, ...extra }, repetitionCut: true });
    const conv = (): ChatMessage[] => [{ role: 'system', content: 's' }, { role: 'user', content: 'g' }];

    it('도구 호출이 없는(최종 답이 될) 응답이면 잘린 본문과 안내를 대화에 넣고 다시 부른다 — 토큰은 합친다', async () => {
        const conversation = conv();
        const onNote = jest.fn();
        const recall = jest.fn(async () => ({ result: { role: 'assistant' as const, content: '정리된 답', metrics: { prompt_tokens: 150, completion_tokens: 10 } } }));
        const out = await retryRepeatedAnswer({ conversation, onNote }, cut('잘린 답'), recall);
        expect(recall).toHaveBeenCalledTimes(1);
        expect(out.result.content).toBe('정리된 답');
        expect(out.result.metrics).toEqual(expect.objectContaining({ prompt_tokens: 250, completion_tokens: 50 }));
        expect(conversation.slice(-2)).toEqual([{ role: 'assistant', content: '잘린 답' }, { role: 'user', content: getOutputRepetitionRetryNudge() }]);
        expect(onNote).toHaveBeenCalledWith('retry', expect.stringContaining('1/1'));
    });

    it('캐시 적중 토큰도 합친다 — 두 호출 모두 값이 없으면 없는 채로 둔다', async () => {
        type Metrics = { prompt_tokens: number; completion_tokens: number; cached_prompt_tokens?: number };
        const first = cut('잘린 답');
        (first.result.metrics as Metrics).cached_prompt_tokens = 60;
        const again: Metrics = { prompt_tokens: 150, completion_tokens: 10, cached_prompt_tokens: 140 };
        const recall = jest.fn(async () => ({ result: { role: 'assistant' as const, content: '정리된 답', metrics: again }, repetitionCut: false }));
        const out = await retryRepeatedAnswer({ conversation: conv() }, first, recall);
        expect(out.result.metrics).toEqual(expect.objectContaining({ prompt_tokens: 250, cached_prompt_tokens: 200 }));

        const plainRecall = jest.fn(async () => ({ result: { role: 'assistant' as const, content: '정리된 답', metrics: { prompt_tokens: 150, completion_tokens: 10 } } }));
        const none = await retryRepeatedAnswer({ conversation: conv() }, cut('잘린 답'), plainRecall);
        expect(none.result.metrics).not.toHaveProperty('cached_prompt_tokens');
    });

    it('이미 한 번 다시 요청했으면 더 요청하지 않는다(최대 1회)', async () => {
        const conversation = [...conv(), { role: 'assistant' as const, content: 'x' }, { role: 'user' as const, content: getOutputRepetitionRetryNudge() }];
        const recall = jest.fn();
        const first = cut('또 잘린 답');
        expect(await retryRepeatedAnswer({ conversation }, first, recall)).toBe(first);
        expect(recall).not.toHaveBeenCalled();
        expect(conversation).toHaveLength(4);
    });

    it('도구 호출이 함께 온 응답과 잘리지 않은 응답은 다시 요청하지 않는다', async () => {
        const recall = jest.fn();
        const withTools = cut('잘린 본문', { tool_calls: [{ id: 'c1', type: 'function', function: { name: 'bash', arguments: {} } }] });
        expect(await retryRepeatedAnswer({ conversation: conv() }, withTools, recall)).toBe(withTools);
        const plain = { result: { role: 'assistant' as const, content: '보통 답' } };
        expect(await retryRepeatedAnswer({ conversation: conv() }, plain, recall)).toBe(plain);
        expect(recall).not.toHaveBeenCalled();
    });
});

describe('goalRequestsRepetition — 사용자가 일부러 반복 출력을 시켰는가', () => {
    const goal = (content: string): ChatMessage[] => [{ role: 'system', content: 's' }, { role: 'user', content }];

    it('횟수를 붙여 반복·출력을 시킨 목표는 요청으로 본다', () => {
        for (const g of [
            "'안녕하세요'를 100번 써 줘",
            '이 문장을 20회 반복해서 출력해',
            '같은 줄을 열 번 되풀이해 줘',
            '반복해서 50번 적어 줘',
            'Repeat the sentence 30 times',
            'print "hello" 12 times',
        ]) expect(goalRequestsRepetition(goal(g))).toBe(true);
    });

    it('반복 임계보다 적은 횟수와, 번호를 가리키는 말은 요청으로 보지 않는다', () => {
        for (const g of [
            '3번 파일을 읽고 요약을 써 줘',
            '테스트를 2번 돌려서 결과를 출력해',
            '보고서를 써 줘',
            '실패하면 반복하지 말고 알려 줘',
        ]) expect(goalRequestsRepetition(goal(g))).toBe(false);
    });

    it('작업 도중 사용자가 보낸 지시(steering)도 본다', () => {
        const conv = goal('보고서를 써 줘');
        conv.push({ role: 'assistant', content: '진행 중' }, { role: 'user', content: getAgentTaskSteeringInjection("마지막에 '감사합니다'를 30번 써 줘") });
        expect(goalRequestsRepetition(conv)).toBe(true);
    });

    it('목표와 사용자 지시만 본다 — 시스템이 주입한 안내 문구는 보지 않는다', () => {
        const conv = goal('보고서를 써 줘');
        conv.push({ role: 'user', content: '같은 호출을 10번 반복했습니다. 다른 방법을 쓰세요.' });
        expect(goalRequestsRepetition(conv)).toBe(false);
        expect(goalRequestsRepetition([])).toBe(false);
    });

    it('목표 뒤에 붙은 대화 자료의 "N번 반복"은 사용자의 요청이 아니다', () => {
        const document = buildTaskTurnContext({ evidence: '시험 절차: 같은 줄을 30번 반복해서 출력한다', instructions: '', userLang: 'ko' });
        expect(goalRequestsRepetition(goal(`보고서를 써 줘\n\n${document}`))).toBe(false);
        expect(goalRequestsRepetition(goal(`같은 줄을 30번 써 줘\n\n${document}`))).toBe(true);
    });
});
