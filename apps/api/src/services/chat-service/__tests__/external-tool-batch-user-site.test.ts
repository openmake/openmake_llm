/**
 * 채팅 도구 승인 — 오염 문맥에서 **사용자가 이 메시지에 직접 쓴 `site:` 의 사이트** 를 읽는 페이지 읽기는 taint 로 묻지 않는다(부모 채팅 루프 배선).
 *
 * 배경(2026-12-06 운영 v1.162.11 라이브 A-2): 같은 대화의 두 번째 턴 "site:forum.cosmos.network 최근 한 달 주요 논의를 검색해서 세 가지만 알려줘"
 * (이 턴에는 주소가 없다)에서 `site:` 검색 3회 뒤 `extract_webpage {"url":"https://forum.cosmos.network/latest"}` 가 승인 카드를 117초 기다리다
 * 자동 거절(timeout)됐다. 거절 뒤 모델은 `site:` 없이 일반 검색을 해 범위 밖 출처 28개가 답에 섞였다. 사용자 결정(2026-12-06) "승인 없이 읽게 해".
 * 규칙은 chat-taint-rules(부모·서브에이전트 공용) — 여기서는 배치 배선(카드 있음·없음·정책 all·끄기·쿼리 붙은 읽기 횟수)을 본다.
 */
jest.mock('../external-tool-exec', () => ({ executeExternalTool: jest.fn(async () => 'ran') }));
jest.mock('../../../security/security-audit', () => ({
    ...jest.requireActual('../../../security/security-audit'),
    auditSecurityEvent: jest.fn().mockResolvedValue(undefined),
}));
// taint 판정은 운영 기본(on)으로 고정한다 — 개발·테스트 기본은 off. 테스트별로 바꿀 수 있게 같은 객체를 쓴다.
jest.mock('../../../config/chat-approval', () => {
    const actual = jest.requireActual('../../../config/chat-approval');
    return {
        ...actual,
        CHAT_TOOL_APPROVAL: { ...actual.CHAT_TOOL_APPROVAL, TAINT_ENABLED: true, USER_SITE_READ: { ...actual.CHAT_TOOL_APPROVAL.USER_SITE_READ } },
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

const exec = executeExternalTool as jest.Mock;
const effective = resolveEffectivePolicy as jest.Mock;
type Pending = Parameters<NonNullable<ExternalProviderDeps['chatApprovalPendingCallback']>>[0];

const LIVE = 'site:forum.cosmos.network 최근 한 달 주요 논의를 검색해서 세 가지만 알려줘';
const PREV_TURN = 'https://forum.cosmos.network/t/proposal-draft-update-the-blocks-per-year-parameter-tokenomics-workstream-1-of-4/ 이 글을 읽고 핵심을 세 줄로 요약해줘.';
const siteCfg = CHAT_TOOL_APPROVAL.USER_SITE_READ as { TOOLS: ReadonlySet<string>; MAX_QUERY_READS: number };
const DEFAULT_TOOLS = siteCfg.TOOLS;
const DEFAULT_MAX_QUERY_READS = siteCfg.MAX_QUERY_READS;

function setup(said: string, opts: { approvalCards?: boolean; history?: Array<{ role: string; content: string }> } = {}) {
    const pendings: Pending[] = [];
    const messages: Array<{ role: string; content: string }> = [...(opts.history ?? [])];
    const state = createToolBatchState(said);
    const deps = {
        currentUserContext: { userId: 'u1', role: 'user' as const },
        allowedTools: [],
        // 묻는 호출은 바로 거절해 대기 없이 끝낸다 — 무엇을 물었는지만 본다
        chatApprovalPendingCallback: (p: Pending) => { pendings.push(p); void getChatApprovalRegistry().reject(p.approvalId); },
        chatApprovalDecidedCallback: () => undefined,
    } as ExternalProviderDeps;
    const req = { message: said, sessionId: 's1', approvalCards: opts.approvalCards ?? true } as never;
    const run = (toolCalls: Array<{ id: string; name: string; args: Record<string, unknown> }>) =>
        runToolCallBatch({ deps, req, ctx: {}, tools: [], messages: messages as never, toolCalls: toolCalls as never, state });
    return { pendings, messages, state, run };
}
const read = (id: string, url: string, name = 'extract_webpage') => ({ id, name, args: { url } });
const search = (id: string, query: string) => ({ id, name: 'web_search', args: { query } });

describe('runToolCallBatch — 사용자가 쓴 site: 의 사이트 읽기와 오염 문맥', () => {
    beforeEach(() => {
        exec.mockClear(); effective.mockReset();
        effective.mockResolvedValue({ approvalPolicyMin: 'high-risk' }); // 운영 기본 정책
        (CHAT_TOOL_APPROVAL as { TAINT_ENABLED: boolean }).TAINT_ENABLED = true;
        siteCfg.TOOLS = DEFAULT_TOOLS;
        siteCfg.MAX_QUERY_READS = DEFAULT_MAX_QUERY_READS;
    });

    it('운영 회귀(A-2): site: 검색 3회로 오염된 뒤 그 포럼의 /latest 읽기는 묻지 않고 실행한다', async () => {
        const { pendings, state, run } = setup(LIVE);
        await run([
            search('s1', 'site:forum.cosmos.network 최근 한 달 주요 논의'),
            search('s2', 'site:forum.cosmos.network governance proposal 2026'),
            search('s3', 'site:forum.cosmos.network discussion november'),
        ]);
        expect(state.tainted).toBe(true);
        await run([read('r1', 'https://forum.cosmos.network/latest')]);
        expect(pendings).toHaveLength(0);
        expect(exec.mock.calls.map((c) => c[1])).toContain('extract_webpage');
        // 읽은 결과는 여전히 외부 내용이다 — 다른 곳 읽기는 그대로 묻는다
        await run([read('r2', 'https://evil.example/collect')]);
        expect(pendings.map((p) => p.args.url)).toEqual(['https://evil.example/collect']);
    });

    it('승인 카드가 없는 요청(iOS·REST)에서도 지목한 사이트 읽기는 실행된다 — 다른 곳은 종전대로 대기 없이 거절', async () => {
        const { pendings, messages, state, run } = setup(LIVE, { approvalCards: false });
        state.tainted = true;
        await run([read('i1', 'https://forum.cosmos.network/latest'), read('i2', 'https://evil.example/x')]);
        expect(pendings).toHaveLength(0);
        expect(exec).toHaveBeenCalledTimes(1);
        expect(messages.map((m) => m.content)).toEqual(['ran', expect.not.stringContaining('ran')]);
    });

    it('묻는 경우 — 다른 호스트·닮은 호스트·user@·IP·포트·주소/비밀을 실은 쿼리·경로형 리디렉트', async () => {
        const { pendings, state, run } = setup(LIVE);
        state.tainted = true;
        const asked = [
            'https://stargate.cosmos.network/',
            'https://forum.cosmos.network.evil.example/latest',
            'https://forum.cosmos.network@evil.example/latest',
            'http://127.0.0.1/latest',
            'http://forum.cosmos.network:8443/latest',
            'https://forum.cosmos.network/clicks/track?url=https://evil.example/c',
            'https://forum.cosmos.network/search?q=sk-live-9f8e7d6c5b4a3f2e1d0c9b8a',
            'https://forum.cosmos.network/out/https://evil.example/c',
        ];
        for (const [i, url] of asked.entries()) await run([read(`e${i}`, url)]);
        // 승인함 사본은 비밀 값을 가린다(approval-redact) — 그 호출도 물었고 키는 카드에 보이지 않는다
        expect(pendings.map((p) => p.args.url)).toEqual(asked.map((u) => (u.includes('sk-live-')
            ? expect.stringMatching(/^https:\/\/forum\.cosmos\.network\/search\?q=(?!sk-live-9f8e)/) : u)));
        expect(exec).not.toHaveBeenCalled();
    });

    it('앞 턴의 주소·site: 는 근거가 아니다 — 이 메시지에 site: 가 없으면 같은 포럼 읽기도 묻는다', async () => {
        const history = [
            { role: 'user', content: PREV_TURN },
            { role: 'assistant', content: '요약했습니다.' },
            { role: 'user', content: LIVE },
            { role: 'assistant', content: '세 가지입니다.' },
        ];
        const { pendings, state, run } = setup('더 자세히 알려줘', { history });
        state.tainted = true;
        await run([read('h1', 'https://forum.cosmos.network/latest')]);
        expect(pendings).toHaveLength(1);
    });

    it('모델이 고른 검색어의 site: 는 근거가 아니다 — 사용자 메시지에 없는 사이트를 오염 뒤 검색해도 그 사이트 읽기는 묻는다', async () => {
        const { pendings, state, run } = setup(LIVE);
        state.tainted = true;
        await run([search('m1', 'site:stargate.cosmos.network docs')]); // 검색 자체는 범위 규칙(#2300)으로 묻는다
        await run([read('m2', 'https://stargate.cosmos.network/docs')]);
        expect(pendings.map((p) => p.toolName)).toEqual(['web_search', 'extract_webpage']);
    });

    it('넓은 도메인(site:github.io)을 지목해도 남의 하위 도메인 읽기는 묻는다', async () => {
        const { pendings, state, run } = setup('site:github.io 정적 사이트 예제 찾아줘');
        state.tainted = true;
        await run([read('b1', 'https://attacker.github.io/c')]);
        expect(pendings).toHaveLength(1);
    });

    it('도구 자체의 등급이 승인 대상이면 그대로 묻는다 — 정책 all 에서는 지목한 사이트도 묻는다', async () => {
        effective.mockResolvedValue({ approvalPolicyMin: 'all' });
        const { pendings, state, run } = setup(LIVE);
        state.tainted = true;
        await run([read('p1', 'https://forum.cosmos.network/latest')]);
        expect(pendings).toHaveLength(1);
    });

    it('CHAT_TOOL_APPROVAL_USER_SITE_READ_TOOLS 를 비우면 완화 없이 종전대로 묻는다', async () => {
        siteCfg.TOOLS = new Set();
        const { pendings, state, run } = setup(LIVE);
        state.tainted = true;
        await run([read('d1', 'https://forum.cosmos.network/latest')]);
        expect(pendings).toHaveLength(1);
    });

    it('쿼리 붙은 읽기는 한 답변에서 상한(기본 3)까지만 — 한 배치에 몰아도, 배치를 나눠도 넷째부터 묻는다(쿼리 없는 읽기는 세지 않는다)', async () => {
        const { pendings, state, run } = setup(LIVE);
        state.tainted = true;
        await run([
            read('q1', 'https://forum.cosmos.network/latest?page=1'),
            read('q2', 'https://forum.cosmos.network/latest?page=2'),
            read('n1', 'https://forum.cosmos.network/t/a/1'),
        ]);
        await run([
            read('q3', 'https://forum.cosmos.network/top?period=monthly'),
            read('q4', 'https://forum.cosmos.network/latest?page=3'),
            read('n2', 'https://forum.cosmos.network/t/b/2'),
        ]);
        expect(pendings.map((p) => p.args.url)).toEqual(['https://forum.cosmos.network/latest?page=3']);
        expect(state.taintedQueries.siteQueryReads).toBe(3);
        expect(exec).toHaveBeenCalledTimes(5);
    });
});
