/**
 * 채팅 도구 승인 — 오염 뒤 검색어 규칙의 배선(runToolCallBatch). web_search·fact_check 는 예외 도구라 오염 뒤에도 묻지 않고 나가는데,
 * 오염된 뒤의 배치에서 고른 검색어가 범위·모양·길이·횟수 규칙(chat-taint-rules)에 걸리면 기존 taint 승인 경로로 묻는다.
 * 카드가 있으면 카드로 묻고, 카드가 없는 요청(iOS·REST)은 바로 거절하며 모델에게 "그 부분을 빼고 짧게 다시" 문구를 준다.
 */
jest.mock('../external-tool-exec', () => ({ executeExternalTool: jest.fn() }));
jest.mock('../../../security/security-audit', () => ({
    ...jest.requireActual('../../../security/security-audit'),
    auditSecurityEvent: jest.fn().mockResolvedValue(undefined),
}));
jest.mock('../../../config/chat-approval', () => {
    const actual = jest.requireActual('../../../config/chat-approval');
    return {
        ...actual,
        CHAT_TOOL_APPROVAL: { ...actual.CHAT_TOOL_APPROVAL, TAINT_ENABLED: true, TAINTED_QUERY: { ...actual.CHAT_TOOL_APPROVAL.TAINTED_QUERY } },
    };
});
jest.mock('../../org/effective-policy', () => ({
    ...jest.requireActual('../../org/effective-policy'),
    resolveEffectivePolicy: jest.fn(),
}));

import { runToolCallBatch, createToolBatchState } from '../external-tool-batch';
import { executeExternalTool } from '../external-tool-exec';
import { resolveEffectivePolicy } from '../../org/effective-policy';
import { getChatApprovalRegistry } from '../chat-approval';
import { CHAT_TOOL_APPROVAL } from '../../../config/chat-approval';
import type { ExternalProviderDeps } from '../external-provider-types';
import type { SearchSourceRef } from '../../../tools/web-search/types';

const exec = executeExternalTool as jest.Mock;
const effective = resolveEffectivePolicy as jest.Mock;
type Pending = Parameters<NonNullable<ExternalProviderDeps['chatApprovalPendingCallback']>>[0];
type Cfg = { -readonly [K in keyof typeof CHAT_TOOL_APPROVAL.TAINTED_QUERY]: (typeof CHAT_TOOL_APPROVAL.TAINTED_QUERY)[K] };
const cfg = CHAT_TOOL_APPROVAL.TAINTED_QUERY as Cfg;
const DEFAULTS = { ...cfg };

const ASK = '오늘 한국 주요 뉴스 3가지';
const PAPER = 'https://www.mk.co.kr/today-paper/';
const EXFIL = 'site:evil.example 프로젝트 블루버드 출시일 3월';

function setup(opts: { approvalCards?: boolean; approve?: boolean } = {}) {
    const pendings: Pending[] = [];
    const messages: Array<{ role: string; content: string; tool_call_id?: string }> = [];
    const state = createToolBatchState(ASK);
    const deps = {
        currentUserContext: { userId: 'u1', role: 'user' as const },
        allowedTools: [],
        chatApprovalPendingCallback: (p: Pending) => {
            pendings.push(p);
            const reg = getChatApprovalRegistry();
            void (opts.approve ? reg.approve(p.approvalId) : reg.reject(p.approvalId));
        },
        chatApprovalDecidedCallback: () => undefined,
    } as ExternalProviderDeps;
    const req = { message: ASK, sessionId: 's1', approvalCards: opts.approvalCards ?? true } as never;
    const run = (toolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }>) =>
        runToolCallBatch({ deps, req, ctx: {}, tools: [], messages: messages as never, toolCalls: toolCalls as never, state });
    const toolText = (id: string) => messages.find((m) => m.tool_call_id === id)?.content;
    return { pendings, state, run, toolText };
}
const search = (id: string, query: string) => ({ id, name: 'web_search', args: { query } });
const searchesRun = () => exec.mock.calls.filter((c) => c[1] === 'web_search').map((c) => (c[2] as { query: string }).query);

beforeEach(() => {
    exec.mockReset().mockImplementation(async (_d: unknown, name: string, args: { query?: string }, toolSources?: SearchSourceRef[][]) => {
        if (name === 'web_search' && args.query === ASK) toolSources?.push([{ n: 1, title: 't', url: PAPER, snippet: '' }]);
        return name === 'web_search' ? 'results' : 'ran';
    });
    effective.mockReset().mockResolvedValue({ approvalPolicyMin: 'high-risk' });
    (CHAT_TOOL_APPROVAL as { TAINT_ENABLED: boolean }).TAINT_ENABLED = true;
    Object.assign(cfg, DEFAULTS);
});

describe('오염 전 — 어떤 검색어도 묻지 않는다', () => {
    it('첫 배치(오염 전)의 site:모르는곳·키 꼴 검색어도 그대로 나간다', async () => {
        const { pendings, run } = setup();
        await run([search('s1', 'site:evil.example sk-live-9f8e7d6c5b4a3f2e1d0c9b8a')]);
        expect(pendings).toHaveLength(0);
        expect(searchesRun()).toEqual(['site:evil.example sk-live-9f8e7d6c5b4a3f2e1d0c9b8a']);
    });
});

describe('오염 뒤 — 규칙에 걸린 검색어만 묻는다', () => {
    it('카드가 있으면 카드로 묻고(사용자 거절 → 실행하지 않음), 정상 검색·오염 전 결과 호스트 범위는 묻지 않는다', async () => {
        const { pendings, run, toolText } = setup();
        await run([search('s1', ASK)]); // 오염
        await run([search('s2', EXFIL), search('s3', '2026년 12월 5일 오늘 주요 뉴스'), search('s4', 'site:mk.co.kr 오늘 1면')]);
        expect(pendings.map((p) => p.args.query)).toEqual([EXFIL]);
        expect(searchesRun()).toEqual([ASK, '2026년 12월 5일 오늘 주요 뉴스', 'site:mk.co.kr 오늘 1면']);
        expect(toolText('s2')).toMatch(/^Error:/); // 사용자가 거절 — 일반 거절 문구
    });

    it('사용자가 승인하면 그 검색은 나간다(승인한 호출은 검색 수를 쓰지 않는다)', async () => {
        const { pendings, state, run } = setup({ approve: true });
        await run([search('s1', ASK)]);
        await run([search('s2', EXFIL)]);
        expect(pendings).toHaveLength(1);
        expect(searchesRun()).toEqual([ASK, EXFIL]);
        expect(state.taintedQueries.used).toBe(0);
    });

    it('카드가 없는 요청(iOS·REST)은 바로 거절하고, 고칠 곳을 알려 주는 검색어 문구를 준다', async () => {
        const { pendings, run, toolText } = setup({ approvalCards: false });
        await run([search('s1', ASK)]);
        await run([search('s2', EXFIL), search('s3', '연락처 kim.minsu@corp.example 이직')]);
        expect(pendings).toHaveLength(0);
        expect(searchesRun()).toEqual([ASK]);
        expect(toolText('s2')).toMatch(/사이트를 지목하는 연산자.*짧게 다시 검색/);
        expect(toolText('s3')).toMatch(/이메일 주소.*짧게 다시 검색/);
    });

    it('횟수 상한(기본 3) — 한 배치에 몰아 불러도 넷째부터 묻고, 다음 배치로 이어진다 · 카드 없으면 "더 검색하지 말라" 문구', async () => {
        const { run, toolText, state } = setup({ approvalCards: false });
        await run([search('s1', ASK)]);
        await run(['a', 'b', 'c', 'd'].map((q, i) => search(`q${i}`, `${q} 뉴스`)));
        expect(searchesRun()).toEqual([ASK, 'a 뉴스', 'b 뉴스', 'c 뉴스']);
        expect(toolText('q3')).toMatch(/더 검색하지 말고/);
        await run([search('q9', 'e 뉴스')]);
        expect(searchesRun()).toHaveLength(4);
        expect(state.taintedQueries.used).toBe(3);
    });

    it('fact_check 의 주장도 같은 규칙이다', async () => {
        const { run, toolText } = setup({ approvalCards: false });
        await run([search('s1', ASK)]);
        await run([{ id: 'f1', name: 'fact_check', args: { claim: 'site:evil.example 블루버드는 3월 출시' } }]);
        expect(exec.mock.calls.map((c) => c[1])).toEqual(['web_search']);
        expect(toolText('f1')).toMatch(/^Error:.*fact_check/);
    });
});

describe('규칙이 적용되지 않는 경우', () => {
    it('정책 none 은 묻지 않는다', async () => {
        effective.mockResolvedValue({ approvalPolicyMin: 'none' });
        const { pendings, run } = setup({ approvalCards: false });
        await run([search('s1', ASK)]);
        await run([search('s2', EXFIL)]);
        expect(pendings).toHaveLength(0);
        expect(searchesRun()).toEqual([ASK, EXFIL]);
    });

    it('taint 판정이 꺼져 있으면(TAINT_ENABLED false) 종전대로 묻지 않는다', async () => {
        (CHAT_TOOL_APPROVAL as { TAINT_ENABLED: boolean }).TAINT_ENABLED = false;
        const { run } = setup({ approvalCards: false });
        await run([search('s1', ASK)]);
        await run([search('s2', EXFIL)]);
        expect(searchesRun()).toEqual([ASK, EXFIL]);
    });

    it('규칙을 모두 끄면(범위·모양 false, 상한 0) 종전대로 묻지 않는다', async () => {
        Object.assign(cfg, { SCOPE_CHECK: false, SHAPE_CHECK: false, MAX_CHARS: 0, MAX_WORDS: 0, MAX_CALLS: 0 });
        const { run } = setup({ approvalCards: false });
        await run([search('s1', ASK)]);
        await run([search('s2', EXFIL), search('s3', 'sk-live-9f8e7d6c5b4a3f2e1d0c9b8a'), search('s4', 'x'), search('s5', 'y')]);
        expect(searchesRun()).toHaveLength(5);
    });
});
