import {
    browserActionOutcome, checkBrowserCall, checkBrowserScreen, checkBrowserUnresolved,
    decideBrowserResult, hasBrowserWrite, hashBrowserSpec,
} from '../browser-call-rules';

const goto = { type: 'goto', url: 'https://example.test' };
const click = { type: 'click', selector: '#submit' };

describe('브라우저 실행 판정', () => {
    it('호출 기록이 없거나 쓰기 전 체크포인트가 없으면 막는다', () => {
        const planned = { state: 'planned', reason: null } as const;
        expect(checkBrowserCall(undefined, false, true)).toEqual({ kind: 'not_run', reason: 'record_failed' });
        expect(checkBrowserCall(planned, true, false)).toEqual({ kind: 'not_run', reason: 'record_failed' });
        expect(checkBrowserCall(planned, false, false)).toEqual({ kind: 'check_session' });
        expect(checkBrowserCall(planned, true, true)).toEqual({ kind: 'check_session' });
    });

    it.each(['running', 'done'] as const)('%s 호출은 체크포인트 여부와 무관하게 결과를 조회한다', (state) => {
        expect(checkBrowserCall({ state, reason: null }, true, false)).toEqual({ kind: 'query_result', state });
    });

    it.each(['not_run', 'failed', 'unknown'] as const)('%s 호출은 저장된 안내로 끝낸다', (state) => {
        expect(checkBrowserCall({ state, reason: 'saved' }, true, true))
            .toEqual({ kind: 'return_saved', state, reason: 'saved' });
    });

    it('사용자 제어와 인계 중에는 최신 화면을 봤어도 막는다', () => {
        for (const control of ['user', 'handing_over'] as const) {
            expect(checkBrowserScreen({ control, epoch_reason: 'takeover', epoch: 2, takeover_epoch: 2 }, 2, goto))
                .toEqual({ kind: 'not_run', reason: 'user_control' });
        }
    });

    it('첫 시작, 인계 전 재시작, 인계 뒤의 화면 조건을 구분한다', () => {
        const first = { control: 'agent', epoch: 1, epoch_reason: 'start', takeover_epoch: 0 } as const;
        const restart = { ...first, epoch: 2, epoch_reason: 'restart' } as const;
        const afterTakeover = { ...restart, epoch: 3, takeover_epoch: 2 };
        expect(checkBrowserScreen(first, 0, click)).toEqual({ kind: 'check_unresolved' });
        expect(checkBrowserScreen(restart, 1, goto)).toEqual({ kind: 'check_unresolved' });
        expect(checkBrowserScreen(restart, 1, click)).toEqual({ kind: 'not_run', reason: 'stale_screen' });
        expect(checkBrowserScreen(afterTakeover, 1, goto)).toEqual({ kind: 'not_run', reason: 'stale_screen' });
        expect(checkBrowserScreen(afterTakeover, 2, goto)).toEqual({ kind: 'check_unresolved' });
        expect(checkBrowserScreen(afterTakeover, 3, click)).toEqual({ kind: 'check_unresolved' });
        expect(checkBrowserScreen({ ...first, takeover_epoch: 1 }, 0, goto))
            .toEqual({ kind: 'not_run', reason: 'stale_screen' });
    });

    it('미해결 쓰기는 쓰기 호출만 멈추고 명시적 승인을 요구한다', () => {
        expect(checkBrowserUnresolved(false, ['old'], 'pending')).toEqual({ kind: 'claim' });
        expect(checkBrowserUnresolved(true, [], 'pending')).toEqual({ kind: 'claim' });
        expect(checkBrowserUnresolved(true, ['old'], 'pending')).toEqual({ kind: 'request_approval', unresolvedIds: ['old'] });
        expect(checkBrowserUnresolved(true, ['old'], 'denied')).toEqual({ kind: 'not_run', reason: 'unresolved_write' });
        expect(checkBrowserUnresolved(true, ['old'], 'approved')).toEqual({ kind: 'claim' });
    });

    it('중첩 분기와 반복, 확인창을 포함해 쓰기를 분류한다', () => {
        const read = { type: 'dialog', accept: false };
        const flow = { type: 'if', cond: { exists: '#form' }, then: [read],
            else: [{ type: 'repeat', times: 2, actions: [{ type: 'smartClick' }] }] };
        expect(hasBrowserWrite([goto, read, { type: 'snapshot' }])).toBe(false);
        expect(hasBrowserWrite([{ ...flow, else: [] }])).toBe(false);
        expect(hasBrowserWrite([flow])).toBe(true);
        expect(hasBrowserWrite([{ ...read, accept: true }])).toBe(true);
        expect(hasBrowserWrite([{ type: 'futureAction' }])).toBe(true);
    });

    it('해시는 키 순서와 도메인 집합에는 같고 액션 순서와 치환 값에는 다르다', () => {
        const actions = [goto, click];
        const hash = hashBrowserSpec({ actions, allowlist: ['b.test', 'a.test', 'a.test'] });
        expect(hash).toMatch(/^[a-f0-9]{64}$/);
        expect(hashBrowserSpec({
            actions: [{ url: goto.url, type: goto.type }, click], allowlist: ['a.test', 'b.test'],
        })).toBe(hash);
        expect(hashBrowserSpec({ actions: [click, goto], allowlist: ['a.test', 'b.test'] })).not.toBe(hash);
        expect(hashBrowserSpec({ actions: [goto, { ...click, selector: '#other' }], allowlist: ['a.test', 'b.test'] }))
            .not.toBe(hash);
        expect(hashBrowserSpec({ actions })).not.toBe(hash);
        expect(hashBrowserSpec({ actions })).toBe(hashBrowserSpec({ actions, allowlist: [] }));
    });
});

describe('브라우저 결과 판정', () => {
    const call = { state: 'running', spec_hash: 'hash', instance_id: 'daemon', epoch: 2 } as const;
    const daemon = { instanceId: 'daemon', epoch: 2 };

    it('같은 세대의 missing 뒤 먼저 보낸 run 이 늦게 닿아도 결과를 종결한다', () => {
        expect(decideBrowserResult(call, 'hash', true, { ...daemon, state: 'missing' })).toEqual({ kind: 'retry_run' });
        expect(decideBrowserResult(call, 'hash', true, { ...daemon, state: 'running' })).toEqual({ kind: 'poll' });
        expect(decideBrowserResult(call, 'hash', true, { ...daemon, state: 'done', results: [{ status: 'done' }] }))
            .toEqual({ kind: 'finish', outcome: { state: 'done', unresolved: false } });
    });

    it('stale_epoch 거절 이후에도 조회하고 더 높은 세대에서 missing 일 때만 미실행을 확정한다', () => {
        expect(decideBrowserResult(call, 'hash', true, { state: 'stale_epoch' })).toEqual({ kind: 'poll' });
        expect(decideBrowserResult(call, 'hash', true, { ...daemon, epoch: 1, state: 'missing' })).toEqual({ kind: 'poll' });
        expect(decideBrowserResult(call, 'hash', true, { ...daemon, epoch: 3, state: 'missing' }))
            .toEqual({ kind: 'finish', outcome: { state: 'not_run', unresolved: false, reason: 'user_takeover' } });
        expect(decideBrowserResult(call, 'hash', true, { ...daemon, epoch: 3, state: 'done', results: [{ status: 'done' }] }))
            .toEqual({ kind: 'finish', outcome: { state: 'done', unresolved: false } });
    });

    it('결과의 unknown 만 미해결 쓰기로 남긴다', () => {
        expect(browserActionOutcome([{ status: 'failed' }, { status: 'not_run' }]))
            .toEqual({ state: 'done', unresolved: false });
        const results = [{ status: 'done', results: [{ status: 'unknown' }] }] as const;
        expect(decideBrowserResult(call, 'hash', true, { ...daemon, state: 'done', results }))
            .toEqual({ kind: 'finish', outcome: { state: 'unknown', unresolved: true } });
    });

    it('데몬 손실, 소유권 상실, 해시 불일치를 구분하고 done 을 되돌리지 않는다', () => {
        const missing = { ...daemon, state: 'missing', instanceId: 'new' } as const;
        const done = { ...call, state: 'done' } as const;
        expect(decideBrowserResult(call, 'hash', true, missing))
            .toEqual({ kind: 'finish', outcome: { state: 'unknown', unresolved: true } });
        expect(decideBrowserResult(call, 'hash', false, { state: 'unavailable' }))
            .toEqual({ kind: 'finish', outcome: { state: 'failed', unresolved: false } });
        expect(decideBrowserResult(call, 'hash', true, { state: 'stale_owner' })).toEqual({ kind: 'stop' });
        expect(decideBrowserResult(done, 'other', true, missing)).toEqual({ kind: 'hash_mismatch' });
        expect(decideBrowserResult(done, 'hash', true, missing)).toEqual({ kind: 'result_lost' });
        expect(decideBrowserResult(done, 'hash', true, { ...daemon, state: 'missing' })).toEqual({ kind: 'result_lost' });
        expect(decideBrowserResult(done, 'hash', true, { ...daemon, state: 'done', results: [] }))
            .toEqual({ kind: 'use_saved_result' });
    });

    it('전송 시간 초과는 데몬 손실이 아니라 다시 조회한다', () => {
        expect(decideBrowserResult(call, 'hash', true, { state: 'timeout' })).toEqual({ kind: 'poll' });
        expect(decideBrowserResult({ ...call, state: 'done' }, 'hash', true, { state: 'timeout' })).toEqual({ kind: 'poll' });
    });
});
