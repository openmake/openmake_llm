/**
 * 증거 수집기 — 에이전트 작업·채팅 신호를 정해진 어휘로 옮기고, 본문은 옮기지 않는지. 실행 경로의 연결도 여기서 본다.
 */
const query = jest.fn();
/** DB 의 시계를 묻는 문장에만 답한다 */
const nowRow = (sql: string) => (/^SELECT NOW\(\)/.test(sql) ? [{ now: new Date() }] : []);
jest.mock('../../data/models/unified-database', () => ({ getPool: () => ({ query }) }));
const executeTool = jest.fn();
jest.mock('../../runtime-ports/tool-runtime', () => ({ getToolRuntime: () => ({ executeTool }) }));

import type { Pool } from 'pg';
import { applySettingsOverlay } from '../../config/env';
import { EVAL_CHAT_USER_IDS, EVAL_TASK_KEY_PREFIX } from '../../config/evaluation-run';
import { normalizeClientRequestId } from '../../chat/request-idempotency';
import { RSI_EVIDENCE } from '../../config/rsi';
import type { TerminalTaskRow, ToolSignalRow } from '../../data/repositories/rsi-evidence-repository';
import { recordChatRequestFireAndForget } from '../../services/chat-service/chat-request-recorder';
import { executeExternalTool } from '../../services/chat-service/external-tool-exec';
import { agentTaskEvents, sweepAgentTaskEvidence } from '../agent-task-evidence';
import { chatTurnEvents, recordChatFeedbackEvidence, recordChatToolEvidence, recordChatTurnEvidence } from '../chat-evidence';
import { runWithRequestContext } from '../../utils/request-context';
import { PENDING_STATUSES } from '../candidate-types';
import { createEvidenceTick } from '../evidence-scheduler';
import { guidanceNote } from '../guidance-note';

const at = new Date('2026-12-25T01:00:00Z');
const task = (over: Partial<TerminalTaskRow> = {}): TerminalTaskRow => ({
    id: 't1', user_id: '7', status: 'completed', model: 'm1', error: null, failure_class: null, completion_path: 'final_answer',
    judge_verdict: 'achieved', verification_status: 'passed', executor: 'sandbox', unattended_origin: null,
    completed_at: at, end_key: 'agent_task:t1:1', ...over,
});
const step = (over: Partial<ToolSignalRow>): ToolSignalRow => ({ task_id: 't1', step_type: 'tool_result', tool_name: 'bash', denial: null, error_head: 'Error: boom', created_at: at, ...over });
/** 채팅은 요청 안에서 돈다 — 밖이면 언제 시작했는지 몰라 남기지 않는다 */
const inRequest = <T>(run: () => T): T => runWithRequestContext({ requestId: 'r1' }, run);
const settle = async () => { for (let i = 0; i < 5; i++) await new Promise((r) => setImmediate(r)); };
/** rsi_evidence 에 넣으려 한 행 */
const written = () => query.mock.calls.filter(([sql]) => String(sql).includes('INSERT INTO rsi_evidence')).flatMap(([, params]) => JSON.parse(params[0]));

beforeEach(() => { jest.clearAllMocks(); query.mockReset(); query.mockImplementation(async (sql: string) => ({ rows: nowRow(sql), rowCount: 0 })); });
afterEach(() => applySettingsOverlay({}));

describe('에이전트 작업 → 증거', () => {
    it.each([
        [{ status: 'completed' }, 'success'],
        [{ status: 'cancelled' }, 'cancelled'],
        [{ status: 'failed', failure_class: 'goal_incomplete' }, 'failure'],
        [{ status: 'failed', failure_class: 'timeout' }, 'timeout'],
        [{ status: 'failed', failure_class: 'interrupted' }, 'unknown'],
        [{ status: 'failed', failure_class: null }, 'failure'],
    ] as const)('%j → %s', (over, outcome) => {
        expect(agentTaskEvents(task(over), [])[0]).toMatchObject({ signalType: 'task_outcome', outcome, taskRef: 't1', dedupeKey: 'agent_task:t1:1' });
    });

    it('지침을 넣은 작업이면 그 id 를 결과에 적고, 지침 스텝을 도구 신호로 세지 않는다', () => {
        const events = agentTaskEvents(task(), [step({ step_type: 'rsi_guidance', tool_name: null, error_head: guidanceNote(['3', '5']) })]);
        expect(events).toHaveLength(1);
        expect(events[0].payload).toMatchObject({ guidance_ids: ['3', '5'] });
        expect(events[0].payload).not.toHaveProperty('guidance_dropped_ids');
        const over = agentTaskEvents(task(), [step({ step_type: 'rsi_guidance', tool_name: null, error_head: guidanceNote(['3'], ['8', '9']) })]);
        expect(over[0].payload).toMatchObject({ guidance_ids: ['3'], guidance_dropped_ids: ['8', '9'] });
        expect(agentTaskEvents(task(), [])[0].payload).not.toHaveProperty('guidance_ids');
    });

    it('판정 결과를 싣고, 정해진 실패 코드가 아닌 오류 글은 싣지 않는다', () => {
        const [known] = agentTaskEvents(task({ status: 'failed', failure_class: 'goal_incomplete', error: 'verification_failed', judge_verdict: 'not_achieved' }), []);
        expect(known.payload).toEqual({
            failure_class: 'goal_incomplete', failure_code: 'verification_failed', completion_path: 'final_answer',
            judge_verdict: 'not_achieved', verification_status: 'passed',
        });
        const [free] = agentTaskEvents(task({ status: 'failed', failure_class: 'llm_error', error: '500 고객 명단.xlsx 처리 중 오류' }), []);
        expect(JSON.stringify(free)).not.toContain('고객 명단');
    });

    it('도구 오류·승인 거부·정책 거절을 나누고, 같은 것은 묶어 센다', () => {
        const events = agentTaskEvents(task(), [
            step({ error_head: 'Error: request timed out after 30s' }), step({ error_head: 'Error: request timed out after 30s' }),
            step({ tool_name: 'write_file', denial: { deniedReason: 'user' }, error_head: null }),
            step({ tool_name: 'write_file', denial: { deniedReason: 'timeout' }, error_head: null }),
            step({ tool_name: 'fetch', denial: { deniedPolicy: 'ssrf' }, error_head: null }),
            step({ tool_name: 'fetch', denial: { deniedPolicy: 'circuit' }, error_head: null }),
        ]).slice(1).map((e) => [e.signalType, e.outcome, e.payload]);
        expect(events).toEqual([
            ['tool_error', 'timeout', { tool: 'bash', error_kind: 'timeout', count: 2 }],
            ['approval_denied', 'denied', { tool: 'write_file', reason: 'user', count: 1 }],
            ['approval_denied', 'timeout', { tool: 'write_file', reason: 'timeout', count: 1 }],
            ['tool_error', 'denied', { tool: 'fetch', policy: 'ssrf', count: 1 }],
            ['tool_error', 'failure', { tool: 'fetch', policy: 'circuit', count: 1 }],
        ]);
    });

    it('도구 신호 묶음은 상한까지만 남긴다 — 많이 난 것부터', () => {
        const steps = Array.from({ length: 40 }, (_, i) => step({ tool_name: `tool${i}` }));
        const events = agentTaskEvents(task(), [...steps, step({ tool_name: 'tool39' })]);
        expect(events).toHaveLength(1 + RSI_EVIDENCE.MAX_TOOL_GROUPS);
        expect(events[1].payload).toMatchObject({ tool: 'tool39', count: 2 });
    });

    it('범위는 실행 방식이다', () => {
        expect(agentTaskEvents(task(), [])[0].scope).toEqual({ type: 'task_type', id: 'sandbox:interactive' });
        expect(agentTaskEvents(task({ unattended_origin: 'schedule' }), [])[0].scope).toEqual({ type: 'task_type', id: 'sandbox:schedule' });
    });

    it('꺼져 있으면 끝난 작업을 읽지도 않는다', async () => {
        expect(await sweepAgentTaskEvidence({ query } as unknown as Pool)).toBe(0);
        expect(query).not.toHaveBeenCalled();
    });
});

describe('채팅 → 증거', () => {
    const turn = { requestId: 'r1', userId: '7', agentId: 'writer', model: 'm1' };
    it.each([
        [{ status: 'aborted', errorCode: 'CLIENT_ABORTED' }, 'turn_interrupted', 'cancelled'],
        [{ status: 'error', errorCode: 'EMPTY_ANSWER', reasoningOnly: true }, 'reasoning_only', 'failure'],
        [{ status: 'error', errorCode: 'EMPTY_ANSWER', reasoningOnly: false }, 'task_outcome', 'failure'],
        [{ status: 'error', errorCode: 'UPSTREAM_ERROR' }, 'task_outcome', 'failure'],
    ] as const)('%j → %s/%s', (end, signalType, outcome) => {
        expect(chatTurnEvents({ ...turn, ...end })).toEqual([expect.objectContaining({
            surface: 'chat', signalType, outcome, scope: { type: 'agent', id: 'writer' }, taskRef: 'r1', payload: { error_code: end.errorCode },
        })]);
    });
    it('정상으로 끝난 턴은 남기지 않는다', () => {
        expect(chatTurnEvents({ ...turn, status: 'ok' })).toEqual([]);
        expect(chatTurnEvents({ ...turn, status: 'ok', guidanceIds: [] })).toEqual([]);
    });
    it('지침을 넣은 턴은 성공해도 남기고, 어떤 지침이었는지 적는다', () => {
        expect(chatTurnEvents({ ...turn, status: 'ok', guidanceIds: ['3', '5'] })).toEqual([expect.objectContaining({
            signalType: 'task_outcome', outcome: 'success', payload: { guidance_ids: ['3', '5'] },
        })]);
        expect(chatTurnEvents({ ...turn, status: 'aborted', guidanceIds: ['3'] })[0]).toMatchObject({ outcome: 'cancelled', payload: { guidance_ids: ['3'] } });
    });
});

describe('반응 → 증거', () => {
    const press = async (answer: object[]) => {
        query.mockImplementation(async (sql: string) => ({ rows: sql.includes('FROM conversation_messages') ? answer : nowRow(sql), rowCount: 0 }));
        applySettingsOverlay({ RSI_ENABLED: 'true' });
        recordChatFeedbackEvidence({ clientMessageId: 'm1', userId: '7', signal: 'thumbs_down' });
        await settle();
        return written();
    };
    it('그 답의 턴이 시작한 때를 시작한 때로 싣는다', async () => {
        expect(await press([{ agent_id: 'writer', turn_started_at: at }])).toEqual([expect.objectContaining({ signal_type: 'user_feedback', scope_id: 'writer', started_at: at.toISOString() })]);
    });
    it('제 대화의 답이 아니거나 턴이 언제 시작했는지 모르면 남기지 않는다 — 고지를 보기 전의 답인지 알 수 없다', async () => {
        expect(await press([])).toEqual([]);
        expect(await press([{ agent_id: 'writer', turn_started_at: null }])).toEqual([]);
    });
});

describe('실행 경로 연결', () => {
    const deps = { currentUserContext: { userId: 7, role: 'user' }, allowedTools: [] } as unknown as Parameters<typeof executeExternalTool>[0];
    const endTurn = (status: 'ok' | 'error' | 'aborted', guidance?: { block: string; ids: string[]; dropped?: string[] }) => inRequest(() => recordChatRequestFireAndForget({
        provenance: { requestId: 'r1', promptBlocks: [], toolManifestHash: 'h', toolNames: [], toolManifestJson: '[]' },
        req: { userId: '7', message: '비밀 질문' } as never, resolved: { fullId: 'local/m1', providerId: 'local' } as never,
        ctx: { agentId: 'writer', ...(guidance ? { guidance } : {}) }, status, errorCode: status === 'ok' ? null : 'CLIENT_ABORTED', inputTokens: 1, outputTokens: 0,
    }));
    const failTool = (signal?: AbortSignal) => {
        executeTool.mockResolvedValue({ isError: true, content: [{ type: 'text', text: 'request timed out: 고객 명단 검색' }] });
        return inRequest(() => executeExternalTool(deps, 'web_search', { query: '고객 명단' }, undefined, signal));
    };

    it('꺼져 있으면 채팅 턴·도구 실패가 증거를 남기지 않고 결과도 같다', async () => {
        endTurn('aborted');
        const off = await failTool();
        await settle();
        expect(written()).toEqual([]);
        applySettingsOverlay({ RSI_ENABLED: 'true' });
        expect(await failTool()).toBe(off);
    });

    it('지침을 넣은 턴은 성공해도 지침의 id 를 남긴다 — 글은 싣지 않는다', async () => {
        applySettingsOverlay({ RSI_ENABLED: 'true' });
        endTurn('ok', { block: '지침 글', ids: ['3'], dropped: ['8'] });
        await settle();
        expect(written()).toEqual([expect.objectContaining({ outcome: 'success', masked_payload: { guidance_ids: ['3'], guidance_dropped_ids: ['8'] } })]);
        expect(JSON.stringify(written())).not.toContain('지침 글');
    });

    it('켜져 있으면 중단된 턴을 남긴다 — 질문은 싣지 않는다', async () => {
        applySettingsOverlay({ RSI_ENABLED: 'true' });
        endTurn('aborted');
        endTurn('ok');
        await settle();
        expect(written()).toEqual([expect.objectContaining({ signal_type: 'turn_interrupted', outcome: 'cancelled', user_id: '7', scope_id: 'writer', task_ref: 'r1' })]);
        expect(JSON.stringify(written())).not.toContain('비밀 질문');
    });

    it('켜져 있으면 도구 실패를 종류로만 남긴다 — 도구가 던져도 같다', async () => {
        applySettingsOverlay({ RSI_ENABLED: 'true' });
        await failTool();
        executeTool.mockRejectedValue(new Error('connect ECONNREFUSED 고객 명단'));
        await inRequest(() => executeExternalTool(deps, 'web_search', {}));
        await settle();
        expect(written().map((r) => [r.signal_type, r.outcome, r.masked_payload])).toEqual([
            ['tool_error', 'timeout', { tool: 'web_search', error_kind: 'timeout' }],
            ['tool_error', 'failure', { tool: 'web_search', error_kind: 'provider' }],
        ]);
        expect(JSON.stringify(written())).not.toContain('고객 명단');
    });

    it('요청 밖에서 돈 턴과 도구는 남기지 않는다 — 언제 시작했는지 모른다', async () => {
        applySettingsOverlay({ RSI_ENABLED: 'true' });
        recordChatTurnEvidence({ requestId: 'r1', userId: '7', model: 'm1', status: 'error' });
        recordChatToolEvidence({ userId: '7', toolName: 'web_search', message: 'request timed out' });
        await settle();
        expect(written()).toEqual([]);
    });

    it('정책이 막은 호출은 거절로 남긴다', async () => {
        applySettingsOverlay({ RSI_ENABLED: 'true' });
        executeTool.mockResolvedValue({ isError: true, content: [{ type: 'text', text: 'blocked' }], denial: { kind: 'egress' } });
        await inRequest(() => executeExternalTool(deps, 'web_search', {}));
        await settle();
        expect(written()).toEqual([expect.objectContaining({ outcome: 'denied', masked_payload: { tool: 'web_search', policy: 'egress' } })]);
    });

    it('사용자가 멈춘 도구 호출은 도구 오류로 세지 않는다', async () => {
        applySettingsOverlay({ RSI_ENABLED: 'true' });
        const stop = new AbortController();
        executeTool.mockImplementation(async () => { stop.abort(); throw new Error('aborted'); });
        await inRequest(() => executeExternalTool(deps, 'web_search', {}, undefined, stop.signal));
        await settle();
        expect(written()).toEqual([]);
    });
});

describe('평가 실행은 증거가 되지 않는다', () => {
    beforeEach(() => applySettingsOverlay({ RSI_ENABLED: 'true' }));
    const endAs = (userId: string) => inRequest(() => recordChatRequestFireAndForget({
        provenance: { requestId: 'r1', promptBlocks: [], toolManifestHash: 'h', toolNames: [], toolManifestJson: '[]' },
        req: { userId, message: '봉인 질문' } as never, resolved: { fullId: 'local/m1', providerId: 'local' } as never,
        ctx: {}, status: 'error', errorCode: 'EMPTY_ANSWER', inputTokens: 1, outputTokens: 0,
    }));
    const failToolAs = (userId: string) => {
        executeTool.mockResolvedValue({ isError: true, content: [{ type: 'text', text: 'request timed out' }] });
        return inRequest(() => executeExternalTool({ currentUserContext: { userId, role: 'user' }, allowedTools: [] } as unknown as Parameters<typeof executeExternalTool>[0], 'web_search', {}));
    };

    it.each(Object.values(EVAL_CHAT_USER_IDS))('채팅 평가 계정 %s 의 턴과 도구 실패를 남기지 않는다', async (userId) => {
        endAs(userId);
        await failToolAs(userId);
        await settle();
        expect(written()).toEqual([]);
        // 같은 호출이 사용자의 것이면 남는다
        endAs('7');
        await failToolAs('7');
        await settle();
        expect(written()).toHaveLength(2);
    });

    it('끝난 작업을 읽을 때 평가의 키 앞머리를 뺀다 — 클라이언트가 보내는 키는 이 앞머리를 가질 수 없다', async () => {
        await sweepAgentTaskEvidence({ query } as unknown as Pool);
        const [sql, params] = query.mock.calls.find(([text]) => /FROM agent_tasks/.test(text))!;
        expect(sql).toMatch(/COALESCE\(t\.create_idempotency_key, ''\) NOT LIKE \$3/);
        expect(params[2]).toBe(`${EVAL_TASK_KEY_PREFIX}%`);
        expect(EVAL_TASK_KEY_PREFIX).not.toMatch(/[%_\\]/); // LIKE 의 특수문자가 들어오면 다른 키까지 걸린다
        expect(normalizeClientRequestId(`${EVAL_TASK_KEY_PREFIX}0123456789`)).toBeUndefined();
    });
});

describe('주기 작업', () => {
    const pool = { query } as unknown as Pool;
    const purges = () => query.mock.calls.filter(([sql]) => /DELETE FROM/.test(sql)).map(([sql, params]) => [/DELETE FROM (\w+)/.exec(sql)?.[1], params]);
    /** 루브릭 정리는 지운 수와, 함께 사라진 승격을 한 줄로 돌려준다 */
    const rowsFor = (sql: string, storedValue: boolean) => (sql.includes('AS stored') ? [{ stored: storedValue }] : nowRow(sql));

    const stored = (value: boolean) => query.mockImplementation(async (sql: string) => ({ rows: rowsFor(sql, value), rowCount: 0 }));
    const hour = RSI_EVIDENCE.PURGE_MS;
    /** 근거를 잃은 지침을 찾는 조회 */
    const UNSUPPORTED = /p\.stage <> 'demoted' AND NOT \(EXISTS \(SELECT 1 FROM rsi_rubric_evidence/;
    afterEach(() => jest.useRealTimers());

    it('켠 적 없는 설치에서는 남은 것이 있는지 정리 주기마다 한 번만 확인하고, 그 밖에는 DB 를 건드리지 않는다', async () => {
        jest.useFakeTimers();
        stored(false);
        const tick = createEvidenceTick(() => pool);
        for (let i = 0; i < 12; i++) { await tick(); jest.advanceTimersByTime(RSI_EVIDENCE.SWEEP_MS); }
        expect(query.mock.calls.map(([sql]) => sql)).toEqual([expect.stringContaining('AS stored')]);
        jest.advanceTimersByTime(hour);
        await tick();
        expect(query).toHaveBeenCalledTimes(2);
        expect(purges()).toEqual([]);
    });

    it('꺼진 채로 쉬다가 관리자가 쓴 후보가 생기면, 켜지 않아도 다음 정리 주기부터 정리한다', async () => {
        jest.useFakeTimers();
        stored(false);
        const tick = createEvidenceTick(() => pool);
        await tick();
        stored(true);
        await tick();
        expect(purges()).toEqual([]);
        jest.advanceTimersByTime(hour);
        await tick();
        expect(purges().map(([table]) => table)).toContain('rsi_rubrics');
    });

    it('켰다가 끈 설치에 남은 증거는 주기마다 한 번 정리한다 — 루브릭 초안과 증거의 보존 일수는 따로다', async () => {
        jest.useFakeTimers();
        process.env.RSI_RUBRIC_DRAFT_RETENTION_DAYS = '30';
        try {
            applySettingsOverlay({});
            stored(true);
            const tick = createEvidenceTick(() => pool);
            await tick();
            await tick();
            expect(purges()).toEqual([['rsi_evidence', [null]], ['agent_feedback', [90]], ['rsi_candidates', [90]], ['rsi_evidence', [90]], ['rsi_rubrics', [30, PENDING_STATUSES]], ['rsi_candidates', [PENDING_STATUSES]], ['rsi_manual_critiques', [7]], ['rsi_manual_checks', [24]], ['rsi_suggestions', [90]]]);
            jest.advanceTimersByTime(hour);
            await tick();
            expect(purges()).toHaveLength(18);
        } finally { delete process.env.RSI_RUBRIC_DRAFT_RETENTION_DAYS; }
    });

    it('정리하다 실패한 단계가 있으면 한 시간을 기다리지 않고 다음 회차에 다시 한다. 근거를 잃은 지침을 내리는 것은 하루에 한 번이다', async () => {
        jest.useFakeTimers();
        applySettingsOverlay({ RSI_ENABLED: 'true' });
        let broken = true;
        query.mockImplementation(async (sql: string) => { if (broken && /DELETE FROM rsi_suggestions/.test(sql)) throw new Error('db'); return { rows: rowsFor(sql, true), rowCount: 0 }; });
        const count = (re: RegExp) => query.mock.calls.filter(([sql]) => re.test(sql)).length;
        const seen = () => [count(/DELETE FROM rsi_evidence e WHERE/), count(UNSUPPORTED)];
        const tick = createEvidenceTick(() => pool);
        await tick();
        expect(seen()).toEqual([1, 1]);
        jest.advanceTimersByTime(RSI_EVIDENCE.SWEEP_MS);
        broken = false;
        await tick();
        expect(seen()).toEqual([2, 2]);
        jest.advanceTimersByTime(RSI_EVIDENCE.SWEEP_MS);
        await tick();
        expect(seen()).toEqual([2, 2]);
        // 끈 사용자의 것을 지우는 정리는 한 시간 안에 다시 돌지만, 내렸다는 기록은 하루치를 모은다
        jest.advanceTimersByTime(hour);
        await tick();
        expect(seen()).toEqual([3, 2]);
        expect(hour + RSI_EVIDENCE.SWEEP_MS).toBeLessThan(60 * 60_000);
        jest.advanceTimersByTime(RSI_EVIDENCE.WITHDRAW_MS);
        await tick();
        expect(seen()).toEqual([4, 3]);
    });

    it('쉬고 있다가도 켜면 다시 수집하고 정리한다', async () => {
        jest.useFakeTimers();
        stored(false);
        const tick = createEvidenceTick(() => pool);
        await tick();
        applySettingsOverlay({ RSI_ENABLED: 'true' });
        jest.advanceTimersByTime(hour);
        await tick();
        expect(query.mock.calls.some(([sql]) => String(sql).includes('FROM agent_tasks'))).toBe(true);
        expect(purges()).toHaveLength(9);
    });

    it('수집이 실패해도 정리는 하고, 밖으로 던지지 않는다', async () => {
        applySettingsOverlay({ RSI_ENABLED: 'true' });
        query.mockImplementation(async (sql: string) => { if (sql.includes('FROM agent_tasks')) throw new Error('syntax'); return { rows: rowsFor(sql, true), rowCount: 0 }; });
        await expect(createEvidenceTick(() => pool)()).resolves.toBeUndefined();
        expect(purges()).toHaveLength(9);
    });
});
