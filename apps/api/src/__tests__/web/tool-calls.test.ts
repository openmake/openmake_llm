/** 채팅의 도구 호출 목록(apps/web/lib/tool-calls.ts) — 순수 함수라 api Jest 에서 검증한다. */
// apps/api tsconfig rootDir 밖 파일이라 require 로 런타임만 불러온다(ts-jest 가 변환)
interface Call { toolName: string; status: 'running' | 'done' | 'error' | 'denied'; durationMs?: number; args?: string; preview?: string; deniedReason?: string; deniedPolicy?: string; deniedRetryAfterMs?: number; deniedAt?: number }
type Summary = { ok: boolean; durationMs: number; args?: string; preview?: string; denied?: boolean; deniedReason?: string; deniedPolicy?: string; deniedRetryAfterMs?: number };
const { startToolCall, finishToolCall, settleToolCalls } = require('../../../../web/lib/tool-calls') as {
    startToolCall: (calls: Call[], toolName: string) => Call[];
    finishToolCall: (calls: Call[], toolName: string, summary?: Summary, receivedAt?: number) => Call[];
    settleToolCalls: (calls: Call[]) => Call[];
};

describe('startToolCall', () => {
    it('실행 중 항목을 뒤에 붙인다(원본은 바꾸지 않는다)', () => {
        const a: Call[] = [];
        const b = startToolCall(a, 'web_search');
        expect(b).toEqual([{ toolName: 'web_search', status: 'running' }]);
        expect(a).toEqual([]);
    });
});

describe('finishToolCall', () => {
    it('같은 이름의 실행 중 항목을 결과로 바꾼다', () => {
        const calls = startToolCall([], 'web_search');
        expect(finishToolCall(calls, 'web_search', { ok: true, durationMs: 120, args: '{"query":"q"}', preview: '결과' }))
            .toEqual([{ toolName: 'web_search', status: 'done', durationMs: 120, args: '{"query":"q"}', preview: '결과' }]);
    });
    it('실패한 호출은 error', () => {
        const calls = startToolCall([], 'bash');
        expect(finishToolCall(calls, 'bash', { ok: false, durationMs: 5, preview: 'Error: x' })[0].status).toBe('error');
    });
    it('같은 도구를 여러 번 부르면 가장 먼저 시작한 실행 중 항목부터 닫는다', () => {
        let calls = startToolCall([], 'web_search');
        calls = startToolCall(calls, 'web_search');
        calls = finishToolCall(calls, 'web_search', { ok: true, durationMs: 1, preview: '첫째' });
        expect(calls.map((c) => c.status)).toEqual(['done', 'running']);
        expect(calls[0].preview).toBe('첫째');
    });
    it('시작 이벤트를 못 받은 결과는 끝난 항목으로 새로 붙인다', () => {
        expect(finishToolCall([], 'web_search', { ok: true, durationMs: 3 })).toEqual([{ toolName: 'web_search', status: 'done', durationMs: 3 }]);
    });
    it('요약이 없는 결과(구버전 서버)는 실행 중 항목을 끝난 것으로만 바꾼다', () => {
        expect(finishToolCall(startToolCall([], 'x'), 'x')).toEqual([{ toolName: 'x', status: 'done' }]);
    });
});

describe('finishToolCall — 승인을 받지 못한 호출(summary.denied, 2026-12-19)', () => {
    const DENIED = 'Error: 사용자가 도구 web_fetch 실행을 승인하지 않았습니다.';
    it.each([
        ['거절(denied) → denied', { ok: false, durationMs: 0, denied: true, deniedReason: 'user', preview: DENIED }, 'denied'],
        ['denied 필드가 없는 실패(옛 서버의 거절 포함) → error', { ok: false, durationMs: 0, preview: DENIED }, 'error'],
        ['성공 → done', { ok: true, durationMs: 12 }, 'done'],
    ] as const)('%s', (_name, summary, status) => {
        expect(finishToolCall([], 'web_fetch', summary as Summary)[0].status).toBe(status);
    });
    it('거절 항목은 사유·인자·미리보기를 싣고 걸린 시간은 싣지 않는다', () => {
        expect(finishToolCall([], 'web_fetch', { ok: false, durationMs: 0, denied: true, deniedReason: 'timeout', args: '{"url":"https://example.com/"}', preview: DENIED }))
            .toEqual([{ toolName: 'web_fetch', status: 'denied', deniedReason: 'timeout', args: '{"url":"https://example.com/"}', preview: DENIED }]);
    });
    it('사유가 없으면 사유 없이 거절', () => {
        expect(finishToolCall([], 'x', { ok: false, durationMs: 0, denied: true })).toEqual([{ toolName: 'x', status: 'denied' }]);
    });
    it('거절은 시작 없이 오는 결과 — 같은 이름의 실행 중 항목을 닫지 않고 뒤에 붙인다', () => {
        const calls = finishToolCall(startToolCall([], 'bash'), 'bash', { ok: false, durationMs: 0, denied: true, deniedReason: 'user' });
        expect(calls.map((c) => c.status)).toEqual(['running', 'denied']);
    });
    it('답변이 끝나도 거절 항목은 그대로다(실행 중만 실패로 닫는다)', () => {
        const calls = finishToolCall(startToolCall([], 'a'), 'b', { ok: false, durationMs: 0, denied: true });
        expect(settleToolCalls(calls).map((c) => c.status)).toEqual(['error', 'denied']);
    });
});

describe('finishToolCall — 도구 실행 안에서 정책이 막은 호출(summary.deniedPolicy, 2026-12-19)', () => {
    const SSRF = 'Error: 오류: SSRF blocked: resolved to blocked IP range: 127.0.0.1';
    const policy = (extra: Partial<Summary> = {}): Summary => ({ ok: false, durationMs: 4, denied: true, deniedPolicy: 'ssrf', preview: SSRF, ...extra });
    it('시작 뒤에 오는 거절 — 같은 이름의 실행 중 항목을 거절로 닫는다(줄 하나, 걸린 시간 없음)', () => {
        const calls = finishToolCall(startToolCall([], 'extract_webpage'), 'extract_webpage', policy({ args: '{"url":"http://127.0.0.1:52416/health"}' }));
        expect(calls).toEqual([{ toolName: 'extract_webpage', status: 'denied', deniedPolicy: 'ssrf', args: '{"url":"http://127.0.0.1:52416/health"}', preview: SSRF }]);
    });
    it('같은 이름이 여럿 실행 중이면 가장 먼저 시작한 것부터 닫는다(일반 결과와 같은 규칙)', () => {
        let calls = startToolCall(startToolCall([], 'extract_webpage'), 'extract_webpage');
        calls = finishToolCall(calls, 'extract_webpage', policy());
        expect(calls.map((c) => c.status)).toEqual(['denied', 'running']);
    });
    it('실행 중 항목이 없으면(시작 이벤트 유실) 거절 항목으로 새로 붙인다', () => {
        expect(finishToolCall([], 'mcp_call', policy({ deniedPolicy: 'args' }))).toEqual([{ toolName: 'mcp_call', status: 'denied', deniedPolicy: 'args', preview: SSRF }]);
    });
    it('다른 이름의 실행 중 항목은 건드리지 않는다', () => {
        const calls = finishToolCall(startToolCall([], 'web_search'), 'ops_metrics', policy({ deniedPolicy: 'role' }));
        expect(calls.map((c) => [c.toolName, c.status])).toEqual([['web_search', 'running'], ['ops_metrics', 'denied']]);
    });
    it('승인 거절(deniedPolicy 없음)은 종전대로 실행 중 항목을 닫지 않고 뒤에 붙인다 — 두 경우가 갈린다', () => {
        const approval = finishToolCall(startToolCall([], 'bash'), 'bash', { ok: false, durationMs: 0, denied: true, deniedReason: 'user' });
        const inner = finishToolCall(startToolCall([], 'bash'), 'bash', policy({ deniedPolicy: 'hook' }));
        expect(approval.map((c) => c.status)).toEqual(['running', 'denied']);
        expect(inner.map((c) => c.status)).toEqual(['denied']);
    });
    it('denied 없이 실패만 온 결과(외부 API 401/403 등)는 종전대로 실패로 닫는다', () => {
        const calls = finishToolCall(startToolCall([], 'srv::fetch'), 'srv::fetch', { ok: false, durationMs: 9, preview: 'Error: 403 Forbidden' });
        expect(calls).toEqual([{ toolName: 'srv::fetch', status: 'error', durationMs: 9, preview: 'Error: 403 Forbidden' }]);
    });
});

describe('finishToolCall — 서킷 차단의 남은 시간(summary.deniedRetryAfterMs)', () => {
    const CIRCUIT: Summary = { ok: false, durationMs: 0, denied: true, deniedPolicy: 'circuit', deniedRetryAfterMs: 300_000 };
    it('받은 시각(receivedAt)과 함께 남긴다 — 화면이 지금 기준으로 다시 셈하는 기준', () => {
        const calls = finishToolCall(startToolCall([], 'srv::search'), 'srv::search', CIRCUIT, 1_700_000_000_000);
        expect(calls).toEqual([{ toolName: 'srv::search', status: 'denied', deniedPolicy: 'circuit', deniedRetryAfterMs: 300_000, deniedAt: 1_700_000_000_000 }]);
    });
    it('받은 시각을 모르면(넘기지 않으면) 남은 시간도 남기지 않는다 — 기준 없는 값은 화면이 틀린 말을 하게 한다', () => {
        expect(finishToolCall([], 'srv::search', CIRCUIT)).toEqual([{ toolName: 'srv::search', status: 'denied', deniedPolicy: 'circuit' }]);
    });
    it('남은 시간이 없는 거절은 받은 시각도 남기지 않는다(종전 모양 그대로)', () => {
        const { deniedRetryAfterMs: _drop, ...noRetry } = CIRCUIT;
        expect(finishToolCall([], 'srv::search', noRetry, 1_700_000_000_000)).toEqual([{ toolName: 'srv::search', status: 'denied', deniedPolicy: 'circuit' }]);
    });
});

describe('settleToolCalls — 답변이 끝났는데 남은 실행 중 항목', () => {
    it('끝난 것으로 닫는다(중단·오류로 결과 이벤트가 오지 않은 호출이 계속 도는 것처럼 보이지 않게)', () => {
        const calls = finishToolCall(startToolCall(startToolCall([], 'a'), 'b'), 'a', { ok: true, durationMs: 1 });
        expect(settleToolCalls(calls).map((c) => c.status)).toEqual(['done', 'error']);
    });
});
