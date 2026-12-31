/**
 * tool-call-notice — 채팅 도구 호출 한 번의 알림 짝(시작 → 실행 → 결과 요약). 시작을 알린 호출은 결과도 정확히 한 번 알린다.
 * 웹 도구 카드가 결과를 못 받은 호출을 실패로 닫기 때문이다(apps/web lib/tool-calls settleToolCalls).
 */
import {
    runToolCallWithNotice, isToolErrorResult, summarizeToolCall, summarizeDeniedToolCall, notifyToolCallDenied, abortedToolResult,
    summarizePolicyDeniedToolCall, type ToolCallNoticeDeps, type ToolCallSummary,
} from '../tool-call-notice';
import type { ToolPolicyDenial } from '../../../tool-contract/types';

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

describe('notifyToolCallDenied — 승인을 받지 못한 호출(2026-12-19)', () => {
    const DENIED = 'Error: 사용자가 도구 tool_a 실행을 승인하지 않았습니다.';

    it('시작 없이 결과 한 번 — ok=false·denied·사유, 시간 0(흐른 시간과 무관), 인자 가림·앞부분은 다른 카드와 같다', () => {
        const { deps, events } = makeDeps();
        clock += 90_000;
        notifyToolCallDenied(deps, 'tool_a', { q: '날씨', token: 'tok-placeholder' }, DENIED, 'user');
        expect(events.map((e) => e.kind)).toEqual(['result']);
        const base = summarizeToolCall({ q: '날씨', token: 'tok-placeholder' }, DENIED, 0);
        expect(events[0]).toEqual({ kind: 'result', toolName: 'tool_a', resources: [], summary: { ...base, ok: false, denied: true, deniedReason: 'user' } });
        expect(events[0].summary!.args).not.toContain('tok-placeholder');
    });

    it.each(['timeout', 'parked', 'unattended', 'policy_floor'] as const)('사유 %s 도 그대로 싣는다', (reason) => {
        const { deps, events } = makeDeps();
        notifyToolCallDenied(deps, 'tool_a', {}, DENIED, reason);
        expect(events[0].summary).toMatchObject({ ok: false, durationMs: 0, denied: true, deniedReason: reason });
    });

    it('사유를 모르면 deniedReason 없이 denied 만', () => {
        expect(summarizeDeniedToolCall({}, DENIED, undefined)).toEqual({ ok: false, durationMs: 0, denied: true, preview: DENIED });
    });

    it('거절 글이 Error: 로 시작하지 않아도 ok=false', () => {
        expect(summarizeDeniedToolCall({}, '승인되지 않음', 'user')).toMatchObject({ ok: false, denied: true });
    });

    it('묻지 못한 것(server_unread·server_ambiguous·unsaved)은 거절이 아니라 실패로 싣는다', () => {
        for (const r of ['server_unread', 'server_ambiguous', 'unsaved'] as const) expect(summarizeDeniedToolCall({}, DENIED, r)).toEqual({ ok: false, durationMs: 0, preview: DENIED });
    });

    it('중단(abort)은 거절이 아니다 — 알리지 않는다', () => {
        const { deps, events } = makeDeps();
        notifyToolCallDenied(deps, 'tool_a', {}, DENIED, 'abort');
        expect(events).toEqual([]);
    });

    it('콜백이 던져도 삼키고, 콜백이 없어도 그냥 지나간다', () => {
        const { deps, events } = makeDeps({ throwing: true });
        expect(() => notifyToolCallDenied(deps, 'tool_a', {}, DENIED, 'user')).not.toThrow();
        expect(events.map((e) => e.kind)).toEqual(['result']);
        expect(() => notifyToolCallDenied({}, 'tool_a', {}, DENIED, 'user')).not.toThrow();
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

describe('summarizePolicyDeniedToolCall — 서킷 차단의 남은 시간(deniedRetryAfterMs)', () => {
    const ERR = 'Error: 잠시 막힘';
    it.each([
        [{ kind: 'circuit', retryAfterMs: 240_000 }, { deniedPolicy: 'circuit', deniedRetryAfterMs: 240_000 }],
        [{ kind: 'circuit', retryAfterMs: 0 }, { deniedPolicy: 'circuit', deniedRetryAfterMs: 0 }],
        [{ kind: 'circuit' }, { deniedPolicy: 'circuit' }],
        [{ kind: 'circuit', retryAfterMs: -5 }, { deniedPolicy: 'circuit' }],
        [{ kind: 'hook', retryAfterMs: 240_000 }, { deniedPolicy: 'hook' }], // 정책 거절에는 남은 시간이 없다
    ] as Array<[ToolPolicyDenial, Partial<ToolCallSummary>]>)('%j', (denial, expected) => {
        const s = summarizePolicyDeniedToolCall({}, ERR, 3, denial);
        expect(s).toEqual({ ...summarizeToolCall({}, ERR, 3), denied: true, ...expected });
    });

    it('성공 글이면 표지가 있어도 종전 요약 그대로 — 남은 시간도 없다', () => {
        expect(summarizePolicyDeniedToolCall({}, '결과 3건', 3, { kind: 'circuit', retryAfterMs: 60_000 })).toEqual(summarizeToolCall({}, '결과 3건', 3));
    });
});
