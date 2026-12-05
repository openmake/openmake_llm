/**
 * 채팅 도구 승인 — 오염 문맥에서 **사용자가 이 메시지에 적은 주소(그 아래 페이지)** 를 읽는 페이지 읽기는 taint 로 묻지 않는다.
 *
 * 배경(2026-12-05 운영 v1.162.9, 오케스트라가 운영 로그로 확인): "https://forum.cosmos.network 과 https://x.com/cosmoshub 를 조사해서 …"
 * 에서 첫 `extract_webpage` 는 바로 실행됐고(오염 전), 그 결과로 대화가 오염된 뒤의 다음 `extract_webpage`(같은 포럼의 "월간 인기" 페이지)가
 * 승인 카드를 2분 기다리다 만료(timeout)됐다. 그 뒤 읽기는 모두 "앞선 승인이 무응답으로 끝나 대기 없이 거절" — 모델은 "도구 승인 시간 초과로
 * 재시도 실패" 라고 썼고 답변은 5분을 넘겼다. `extract_webpage` 는 등급표 밖(external)이라 taint 뒤 승인 대상이고, 이것은 의도된
 * 보안 장치다(읽은 내용에 심긴 지시가 **새로 고르게 한** 주소로 대화를 내보내는 경로). 사용자가 직접 준 곳은 새로 고른 곳이 아니다 —
 * 설치 준비의 "적은 주소는 새 곳이 아니다"(#2138)와 같은 규칙만 더하고, 다른 곳을 읽는 호출·도구 등급·정책은 그대로다.
 */
jest.mock('../external-tool-exec', () => ({ executeExternalTool: jest.fn(async () => 'ran') }));
jest.mock('../../../security/security-audit', () => ({
    ...jest.requireActual('../../../security/security-audit'),
    auditSecurityEvent: jest.fn().mockResolvedValue(undefined),
}));
// taint 판정은 운영 기본(on)으로 고정한다 — 개발·테스트 기본은 off. 테스트별로 바꿀 수 있게 같은 객체를 쓴다.
jest.mock('../../../config/chat-approval', () => {
    const actual = jest.requireActual('../../../config/chat-approval');
    return { ...actual, CHAT_TOOL_APPROVAL: { ...actual.CHAT_TOOL_APPROVAL, TAINT_ENABLED: true } };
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

const ASK_B = 'https://forum.cosmos.network 과 https://x.com/cosmoshub 를 조사해서 최근 1개월 동안 가장 많이 이야기 되는 주제를 찾아서 요약 정리해서 보고해.';
const POST = 'https://forum.cosmos.network/t/proposal-draft-update-the-blocks-per-year-parameter-tokenomics-workstream-1-of-4/';
const ASK_A = `${POST} 이 글을 읽고 핵심을 세 줄로 요약해줘.`;
const DEFAULT_TOOLS = CHAT_TOOL_APPROVAL.USER_URL_READ_TOOLS;

function setup(said: string, opts: { approvalCards?: boolean } = {}) {
    const pendings: Pending[] = [];
    const messages: Array<{ role: string; content: string }> = [];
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

describe('runToolCallBatch — 사용자가 준 주소를 읽는 페이지 읽기와 오염 문맥', () => {
    beforeEach(() => {
        exec.mockClear(); effective.mockReset();
        effective.mockResolvedValue({ approvalPolicyMin: 'high-risk' }); // 운영 기본 정책
        (CHAT_TOOL_APPROVAL as { TAINT_ENABLED: boolean }).TAINT_ENABLED = true;
        (CHAT_TOOL_APPROVAL as { USER_URL_READ_TOOLS: ReadonlySet<string> }).USER_URL_READ_TOOLS = DEFAULT_TOOLS;
    });

    it('운영 회귀(질문 B): 첫 읽기로 오염된 뒤에도 사용자가 준 포럼의 다른 페이지·준 X 계정 아래 페이지는 묻지 않고 읽는다', async () => {
        const { pendings, state, run } = setup(ASK_B);
        await run([read('r1', 'https://forum.cosmos.network/latest')]);
        expect(state.tainted).toBe(true); // 읽은 페이지는 여전히 외부 내용이다

        await run([
            read('r2', 'https://forum.cosmos.network/top?period=monthly'),
            read('r3', 'https://x.com/cosmoshub'),
            read('r4', 'https://www.x.com/CosmosHub/status/123'),
            read('r5', 'https://forum.cosmos.network/t/some-topic/17700', 'web_scrape'),
        ]);
        expect(pendings).toHaveLength(0);
        expect(exec).toHaveBeenCalledTimes(5);
    });

    it('사용자가 준 곳이 아닌 주소는 오염 문맥에서 그대로 묻는다 — 하위·형제 도메인, 같은 호스트의 다른 계정, 닮은 호스트, 다른 포트', async () => {
        const { pendings, state, run } = setup(ASK_B);
        state.tainted = true;
        const elsewhere = [
            'https://help.x.com/ko/using-x/x-supported-browsers',
            'https://x.com/attacker?d=secret',
            'https://x.com/cosmoshubfake',
            'https://stargate.cosmos.network/',
            'https://forum.cosmos.network.evil.example/collect',
            'https://forum.cosmos.network@evil.example/collect',
            'http://forum.cosmos.network:8443/admin',
            'https://evil.example/?q=forum.cosmos.network',
        ];
        for (const [i, url] of elsewhere.entries()) await run([read(`e${i}`, url)]);
        expect(pendings.map((p) => p.args.url)).toEqual(elsewhere);
        expect(exec).not.toHaveBeenCalled();
    });

    it('글 주소를 줬으면(질문 A) 그 글과 그 아래 주소만이다 — 같은 포럼의 다른 화면은 묻는다', async () => {
        const { pendings, state, run } = setup(ASK_A);
        state.tainted = true;
        await run([read('a1', `${POST}17664`), read('a2', POST.slice(0, -1))]);
        expect(pendings).toHaveLength(0);
        await run([read('a3', 'https://forum.cosmos.network/latest')]);
        expect(pendings.map((p) => p.args.url)).toEqual(['https://forum.cosmos.network/latest']);
    });

    it('도구 자체의 등급이 승인 대상이면 그대로 묻는다 — 정책 all 에서는 사용자가 준 주소도 묻는다', async () => {
        effective.mockResolvedValue({ approvalPolicyMin: 'all' });
        const { pendings, state, run } = setup(ASK_B);
        state.tainted = true;
        await run([read('p1', 'https://forum.cosmos.network/top')]);
        expect(pendings).toHaveLength(1);
    });

    it('완화는 지정한 페이지 읽기 도구에만 — 목록 밖 도구(web_crawl)는 사용자가 준 주소여도 묻는다', async () => {
        const { pendings, state, run } = setup(ASK_B);
        state.tainted = true;
        await run([read('c1', 'https://forum.cosmos.network/', 'web_crawl')]);
        expect(pendings.map((p) => p.toolName)).toEqual(['web_crawl']);
    });

    it('CHAT_TOOL_APPROVAL_USER_URL_READ_TOOLS 를 비우면 완화 없이 종전대로 묻는다', async () => {
        (CHAT_TOOL_APPROVAL as { USER_URL_READ_TOOLS: ReadonlySet<string> }).USER_URL_READ_TOOLS = new Set();
        const { pendings, state, run } = setup(ASK_B);
        state.tainted = true;
        await run([read('d1', 'https://forum.cosmos.network/top')]);
        expect(pendings).toHaveLength(1);
    });

    it('주소를 적지 않은 메시지에서는 오염 문맥의 읽기를 모두 묻는다(종전 그대로)', async () => {
        const { pendings, state, run } = setup('코스모스 포럼에서 요즘 화제를 알려줘');
        state.tainted = true;
        await run([read('n1', 'https://forum.cosmos.network/top')]);
        expect(pendings).toHaveLength(1);
    });

    it('승인 카드가 없는 요청(iOS·REST)에서도 사용자가 준 주소 읽기는 거절되지 않는다 — 다른 곳은 종전대로 대기 없이 거절', async () => {
        const { pendings, messages, state, run } = setup(ASK_B, { approvalCards: false });
        state.tainted = true;
        await run([read('i1', 'https://forum.cosmos.network/top'), read('i2', 'https://evil.example/x')]);
        expect(pendings).toHaveLength(0);
        expect(exec).toHaveBeenCalledTimes(1);
        expect(messages.map((m) => m.content)).toEqual(['ran', expect.not.stringContaining('ran')]);
    });
});
