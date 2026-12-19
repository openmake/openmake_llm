/**
 * tool-call-notice — 채팅 도구 호출 한 번의 알림 짝(시작 → 실행 → 결과 요약). 시작을 알린 호출은 결과도 정확히 한 번 알린다.
 * 웹 도구 카드가 결과를 못 받은 호출을 실패로 닫기 때문이다(apps/web lib/tool-calls settleToolCalls).
 */
import { runToolCallWithNotice, isToolErrorResult, summarizeToolCall, abortedToolResult, type ToolCallNoticeDeps, type ToolCallSummary } from '../tool-call-notice';

type Event = { kind: 'start' | 'result'; toolName: string; summary?: ToolCallSummary; resources?: unknown[]; sources?: unknown[]; activatedSkills?: string[] };

let clock = 1_700_000_000_000;

function makeDeps(opts: { throwing?: boolean } = {}) {
    const events: Event[] = [];
    const deps: ToolCallNoticeDeps = {
        mcpToolStartCallback: (e) => { events.push({ kind: 'start', toolName: e.toolName }); if (opts.throwing) throw new Error('ws closed'); },
        mcpToolResultCallback: (e) => { events.push({ kind: 'result', ...e }); if (opts.throwing) throw new Error('ws closed'); },
    };
    return { deps, events };
}

beforeEach(() => {
    clock = 1_700_000_000_000;
    jest.spyOn(Date, 'now').mockImplementation(() => clock);
});
afterEach(() => jest.restoreAllMocks());

describe('runToolCallWithNotice', () => {
    it('시작 → 실행 → 결과 요약을 한 번씩, 이 순서로 알리고 결과 글을 돌려준다', async () => {
        const { deps, events } = makeDeps();
        const order: string[] = [];
        const text = await runToolCallWithNotice(deps, 'tool_a', { q: '날씨' }, async () => {
            order.push(`run(after ${events.length} events)`);
            clock += 420;
            return '맑음';
        });
        expect(text).toBe('맑음');
        expect(order).toEqual(['run(after 1 events)']);
        expect(events.map((e) => e.kind)).toEqual(['start', 'result']);
        expect(events[1]).toMatchObject({ toolName: 'tool_a', resources: [], summary: { ok: true, durationMs: 420, preview: '맑음' } });
        expect(events[1].summary!.args).toContain('날씨');
    });

    it('실패 글(Error: …)이면 ok=false', async () => {
        const { deps, events } = makeDeps();
        await runToolCallWithNotice(deps, 'tool_a', {}, async () => 'Error: 한도에 도달했습니다');
        expect(events[1].summary).toMatchObject({ ok: false, preview: 'Error: 한도에 도달했습니다' });
    });

    it('run 이 throw 하면 실패 결과를 알린 뒤 그대로 다시 던진다', async () => {
        const { deps, events } = makeDeps();
        await expect(runToolCallWithNotice(deps, 'tool_a', {}, async () => { clock += 30; throw new Error('연결 끊김'); })).rejects.toThrow('연결 끊김');
        expect(events.map((e) => e.kind)).toEqual(['start', 'result']);
        expect(events[1].summary).toMatchObject({ ok: false, durationMs: 30, preview: expect.stringContaining('연결 끊김') });
    });

    it('알림 콜백이 throw 해도 결과 글을 돌려준다', async () => {
        const { deps, events } = makeDeps({ throwing: true });
        await expect(runToolCallWithNotice(deps, 'tool_a', {}, async () => 'ok')).resolves.toBe('ok');
        expect(events.map((e) => e.kind)).toEqual(['start', 'result']);
    });

    it('이미 중단된 요청이면 실행·시작 알림 없이 실패 결과만 알린다(#1474)', async () => {
        const { deps, events } = makeDeps();
        const run = jest.fn(async () => 'ok');
        const ac = new AbortController();
        ac.abort();
        const text = await runToolCallWithNotice(deps, 'tool_a', {}, run, { signal: ac.signal });
        expect(run).not.toHaveBeenCalled();
        expect(text).toBe(abortedToolResult('tool_a'));
        expect(events.map((e) => e.kind)).toEqual(['result']);
        expect(events[0].summary).toMatchObject({ ok: false });
    });

    it('run 이 side 에 담은 리소스·출처·스킬을 결과 알림에 싣고, 넘긴 side 로 호출부도 읽는다', async () => {
        const { deps, events } = makeDeps();
        const side = { resources: [] as Array<{ uri: string }> };
        await runToolCallWithNotice(deps, 'tool_a', {}, async (s) => {
            s.resources = [{ uri: 'openmake://x/1' }];
            s.sources = [{ n: 1, title: 't', url: 'https://example.com/', snippet: '' }];
            s.activatedSkills = ['skill-a'];
            s.answer = '조각';
            return 'ok';
        }, { side });
        expect(events[1]).toMatchObject({ resources: [{ uri: 'openmake://x/1' }], sources: [{ url: 'https://example.com/' }], activatedSkills: ['skill-a'] });
        expect(side).toMatchObject({ answer: '조각' });
    });

    it('콜백이 없어도 실행한다', async () => {
        await expect(runToolCallWithNotice({}, 'tool_a', {}, async () => 'ok')).resolves.toBe('ok');
    });
});

describe('isToolErrorResult — 도구 카드·셰도우 계측이 함께 쓰는 판정', () => {
    it.each([
        ['Error: 실패', true],
        [abortedToolResult('x'), true],
        ['{"task_id":"t","status":"started"}', false],
        ['{"task_id":"t","status":"duplicate"}', false],
        ['Errors 없음', false],
        ['', false],
    ])('%s → %s', (text, expected) => {
        expect(isToolErrorResult(text)).toBe(expected);
        expect(summarizeToolCall({}, text, 0).ok).toBe(!expected);
    });
});
