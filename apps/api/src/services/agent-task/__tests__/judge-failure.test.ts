/**
 * 판정 불가의 원인 구분(하네스 V1) — 판정 모델 403 이 "(파싱 실패)" 로 기록되던 것(12-03 세 건).
 */
import { judgeCallFailure, judgeGoal, shouldRetryJudgeInternally } from '../goal-judge';
import { describeJudgeFailure, judgeReasonLine } from '../task-steps';
import type { LLMClient } from '../../../llm';

const signal = new AbortController().signal;
const clientThat = (chat: () => Promise<unknown>, model = 'judge-model'): LLMClient => ({ chat, model } as unknown as LLMClient);

describe('judgeGoal — 판정 불가 원인', () => {
    it('호출이 HTTP 403 으로 실패하면 call_error·403·모델을 돌려준다', async () => {
        const out = await judgeGoal(clientThat(async () => { throw Object.assign(new Error('Forbidden'), { status: 403 }); }), '목표', '답', signal);
        expect(out.achieved).toBeNull();
        expect(out.failure).toEqual({ kind: 'call_error', status: 403, model: 'judge-model' });
    });

    it('응답을 읽지 못하면 parse_error', async () => {
        const out = await judgeGoal(clientThat(async () => ({ content: '판단하기 어렵습니다' })), '목표', '답', signal);
        expect(out.achieved).toBeNull();
        expect(out.failure?.kind).toBe('parse_error');
    });

    it('정상 판정에는 실패 원인이 없다', async () => {
        const out = await judgeGoal(clientThat(async () => ({ content: '{"achieved": true, "reason": "확인"}' })), '목표', '답', signal);
        expect(out).toMatchObject({ achieved: true, reason: '확인' });
        expect(out.failure).toBeUndefined();
    });
});

describe('judgeCallFailure · shouldRetryJudgeInternally', () => {
    it('provider 마다 다른 상태 필드를 읽는다', () => {
        expect(judgeCallFailure({ statusCode: 401 })).toEqual({ kind: 'call_error', status: 401 });
        expect(judgeCallFailure({ response: { status: 502 } })).toEqual({ kind: 'call_error', status: 502 });
        expect(judgeCallFailure({ code: 'ECONNRESET' })).toEqual({ kind: 'call_error', code: 'ECONNRESET' });
        expect(judgeCallFailure(new Error('x'), 'm')).toEqual({ kind: 'call_error', model: 'm' });
    });

    it.each([
        [{ kind: 'call_error', status: 403 }, true],
        [{ kind: 'call_error', status: 400 }, true],
        [{ kind: 'call_error', status: 503 }, true],
        [{ kind: 'call_error' }, true],
        [{ kind: 'call_error', status: 429 }, false],
        [{ kind: 'parse_error' }, false],
        [undefined, false],
    ] as const)('%j → %s', (f, expected) => {
        expect(shouldRetryJudgeInternally(f as never)).toBe(expected);
    });
});

describe('판정 스텝 사유 줄', () => {
    it('호출 실패는 "판정 호출 실패 — HTTP 403 · 모델" 이고 "파싱 실패" 가 아니다', () => {
        const line = judgeReasonLine('', 'error: Forbidden', { kind: 'call_error', status: 403, model: 'openrouter:judge-x' });
        expect(line).toContain('판정 호출 실패 — HTTP 403 · openrouter:judge-x');
        expect(line).not.toContain('파싱 실패');
    });

    it('응답을 읽지 못했을 때만 "(파싱 실패)" 와 응답 앞부분', () => {
        expect(judgeReasonLine('', '판단하기 어렵', { kind: 'parse_error' })).toBe('사유: (파싱 실패) 판단하기 어렵');
    });

    it('판정은 했는데 사유만 없으면 파싱 실패로 쓰지 않는다', () => {
        expect(judgeReasonLine('', '{"achieved": true}')).toBe('사유: (사유 없음)');
    });

    it('사유가 있으면 그대로', () => {
        expect(judgeReasonLine('파일 확인', '', { kind: 'call_error', status: 403 })).toBe('사유: 파일 확인');
    });

    it('상태가 없는 연결 오류는 코드 또는 "연결 오류"', () => {
        expect(describeJudgeFailure({ kind: 'call_error', code: 'ETIMEDOUT' })).toBe('판정 호출 실패 — ETIMEDOUT');
        expect(describeJudgeFailure({ kind: 'call_error' })).toBe('판정 호출 실패 — 연결 오류');
    });
});

describe('judge provider denial categories', () => {
    it.each([
        [{ violation_code: 'invalid_api_key' }, '키 거부'],
        [{ violation_code: 'concurrency', retry_after_sec: 5 }, '일시 차단'],
        [{ error: 'security_policy_blocked' }, '정책 차단'],
    ] as const)('keeps a safe category for %j', async (body, category) => {
        const { withBlockHeaders } = await import('../../../llm/block-headers');
        const res = await withBlockHeaders(new Response(JSON.stringify(body), {
            status: 403, headers: { 'x-omk-denial': 'untrusted' },
        }));
        const line = describeJudgeFailure(judgeCallFailure({ status: 403, headers: res.headers }, 'judge-model'));
        expect(line).toContain(category);
        expect(line).not.toContain('untrusted');
    });
});
