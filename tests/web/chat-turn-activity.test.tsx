/**
 * 답의 활동 표시(시안 02) — 생성 중엔 활동 한 줄 + 경과 초, 끝나면 요약 알약 하나로 접히고 펼치면 도구 카드·생각이 그대로,
 * 모델·시간은 답 아래 메타 한 곳, 중단·오류는 답 자리에 안내 + 다시 시도(기존 재생성 경로).
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MessageList } from '../../apps/web/components/chat/message-list';
import { useAppStore } from '../../apps/web/lib/store';
import { openChatSession } from '../../apps/web/lib/open-chat-session';
import { artifactFileName } from '../../apps/web/lib/artifact-download';
import ko from '../../apps/web/messages/ko.json';
import { history, withComposer, type Harness } from './composer-socket-harness';
import { mount, ok, type View } from './install-harness';

type ChatHistory = ReturnType<typeof useAppStore.getState>['chatHistory'];
const A = ko.chat.activity;
const fill = (s: string, vars: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k]));
const streamId = '9d1c2b3a-4e5f-4a6b-8c7d-0e1f2a3b4c5d';

async function withList(fn: (view: View, doc: Document) => Promise<void>, routes: Parameters<typeof mount>[1] = {}) {
  const store = useAppStore.getState();
  store.clearChat();
  useAppStore.setState({ isGenerating: false, activeTool: null, turnToolCalls: [], pendingChatApprovals: [], activeAgent: null, activeSkills: [], artifacts: [] });
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  const view = await mount(
    <QueryClientProvider client={client}><MessageList /></QueryClientProvider>,
    { 'GET /api/models': () => ok({ models: [] }), ...routes },
  );
  try {
    await fn(view, view.window.document);
    assert.deepEqual(view.intlErrors, []);
  } finally {
    await view.cleanup();
    client.clear();
    useAppStore.getState().clearChat();
    useAppStore.setState({ isGenerating: false });
  }
}

async function set(view: View, patch: Partial<ReturnType<typeof useAppStore.getState>>) {
  await act(async () => useAppStore.setState(patch));
  await view.settle();
}

const source = (n: number) => ({ n, title: `출처 ${n}`, url: `https://example.com/${n}`, snippet: '' });
const q = (doc: Document, testId: string) => doc.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const toolList = (doc: Document) => doc.querySelector(`ul[aria-label="${ko.chat.toolCards.label}"]`);

test('끝난 답은 요약 알약 하나로 접히고, 펼치면 도구 카드와 생각이 그대로 나온다 — 모델·시간은 답 아래 메타', async () => {
  await withList(async (view, doc) => {
    const finished: ChatHistory = [
      { role: 'user', content: '질문' },
      {
        role: 'assistant',
        content: '답',
        toolCalls: [
          { toolName: 'web_search', status: 'done', durationMs: 1_200 },
          { toolName: 'web_scrape', status: 'done' },
          { toolName: 'notion::query', status: 'error' },
        ],
        sources: [source(1)],
        reasoning: '표로 정리하기로 했다.',
        reasoningSummary: '정리 방법',
        servedModel: 'qwen-test',
        elapsedMs: 9_240,
      },
    ];
    await set(view, { chatHistory: finished });

    const pill = q(doc, 'turn-summary')!;
    assert.equal(pill.tagName, 'BUTTON');
    const expected = [
      fill(A.summary.searches, { count: 1 }),
      fill(A.summary.pages, { count: 2 }),
      fill(A.summary.tools, { count: 1 }),
      fill(A.summary.seconds, { count: 9 }),
    ].join(' · ');
    assert.equal(q(doc, 'turn-summary-text')!.textContent, expected);
    assert.equal(pill.getAttribute('aria-expanded'), 'false');
    assert.ok(toolList(doc) === null, '접힌 동안엔 도구 카드가 없다');
    assert.ok(!view.text().includes('표로 정리하기로 했다.'), '접힌 동안엔 생각도 없다');
    assert.ok(doc.querySelector('[data-shimmer]') === null, '끝난 답에는 흐르는 빛이 없다');

    await view.click(pill);
    assert.equal(pill.getAttribute('aria-expanded'), 'true');
    const region = doc.getElementById(pill.getAttribute('aria-controls')!);
    assert.ok(region, '펼친 영역을 가리킨다');
    assert.equal(toolList(doc)?.querySelectorAll('li').length, 3, '지금의 도구 카드 그대로');
    assert.ok(region.textContent!.includes('표로 정리하기로 했다.'), '생각은 펼치자마자 보인다');

    await view.click(pill);
    assert.equal(pill.getAttribute('aria-expanded'), 'false');
    assert.ok(toolList(doc) === null);

    const meta = q(doc, 'answer-meta')!;
    assert.ok(meta.textContent!.includes('qwen-test'));
    assert.equal(q(doc, 'answer-elapsed')!.textContent, fill(A.elapsed, { seconds: '9.2' }));
    assert.ok(!view.text().includes('OpenMake'), '답 머리에 "OpenMake" 글자를 두지 않는다(로고 대체 텍스트로 알린다)');
    assert.ok(doc.querySelector('svg[role="img"][aria-label="OpenMake"]'), '답 머리 캐릭터가 이미지 이름으로 누가 답했는지 알린다');

    const bubble = q(doc, 'user-bubble')!;
    // 시안 .x-u .bub — surface-2(다크 surface-3) · 답 본문과 같은 15.5px · 행간 1.65 · 오른쪽 아래 꼬리 모서리(20 20 6 20)
    const bubbleClasses = bubble.className.split(/\s+/);
    for (const c of ['bg-surface-2', 'rounded-[20px_20px_6px_20px]', 'text-[length:var(--text-prose-size)]', 'leading-[1.65]', 'tracking-[-0.003em]']) {
      assert.ok(bubbleClasses.includes(c), `사용자 말풍선에 ${c} 없음: ${bubble.className}`);
    }
    assert.equal(bubbleClasses.includes('text-sm'), false, '말풍선 글자는 14px(text-sm)이 아니라 답 본문 크기');
    assert.equal(bubbleClasses.includes('rounded-tr-sm'), false, '꼬리는 오른쪽 위가 아니라 오른쪽 아래');
    // 최대 폭 — 시안 min(78%, 560px), 모바일 틀 86%(하단 탭이 나오는 lg 아래와 같은 기준). 말풍선과 첨부 이미지를 함께 감싼 열에 건다
    const column = bubble.parentElement!.className.split(/\s+/);
    for (const c of ['max-w-[min(78%,560px)]', 'max-lg:max-w-[86%]']) assert.ok(column.includes(c), `말풍선 열에 ${c} 없음: ${column.join(' ')}`);
    assert.equal(column.includes('max-w-[80%]'), false);
  });
});

test('펼친 단계는 사람이 읽는 줄 — "웹 검색 · “검색어”" · "페이지 N곳 읽음 · 도메인", 인자 · 결과는 줄을 눌러 본다(시안 v2 .x-steps, L9)', async () => {
  await withList(async (view, doc) => {
    await set(view, {
      chatHistory: [
        { role: 'user', content: '질문' },
        {
          role: 'assistant',
          content: '답',
          toolCalls: [
            { toolName: 'web_search', status: 'done', args: '{"query":"vLLM 처리량"}', preview: '결과 3건' },
            { toolName: 'web_scrape', status: 'done', args: '{"url":"https://www.docs.example.org/guide"}' },
            { toolName: 'web_scrape', status: 'done', args: '{"url":"https://arxiv.example.net/abs/1"}' },
            { toolName: 'notion::query', status: 'error', durationMs: 1_500 },
          ],
          sources: [{ ...source(1), url: 'https://blog.example.com/post', source: 'blog.example.com' }],
        },
      ],
    });
    await view.click(q(doc, 'turn-summary')!);
    const steps = [...toolList(doc)!.querySelectorAll<HTMLElement>(':scope > li')];
    const text = (li: HTMLElement) => (li.querySelector('summary') ?? li).textContent!.replace(/\s+/g, ' ').trim();
    assert.deepEqual(
      steps.map((li) => li.getAttribute('data-step-kind')),
      ['search', 'pages', 'tool'],
      '읽기 호출 둘과 출처는 한 줄로 모인다',
    );
    assert.equal(text(steps[0]), fill(ko.chat.toolCards.searchFor, { query: 'vLLM 처리량' }));
    assert.equal(
      text(steps[1]),
      [fill(ko.chat.toolCards.pagesRead, { count: 3 }), 'blog.example.com', 'docs.example.org', 'arxiv.example.net'].join(' · '),
      '읽은 곳 수는 요약 알약과 같고(읽기 2 + 출처 1) 도메인이 이어진다',
    );
    assert.ok(text(steps[2]).startsWith('notion::query'));
    assert.ok(text(steps[2]).includes(ko.chat.toolCards.failed));
    assert.equal(steps[2].getAttribute('data-step-status'), 'error');

    // 인자 · 결과는 줄 안의 접힘(details)에 그대로 남는다
    const searchDetails = steps[0].querySelector('details')!;
    assert.ok(searchDetails, '인자가 있는 줄은 펼칠 수 있다');
    assert.ok(searchDetails.textContent!.includes('{"query":"vLLM 처리량"}'));
    assert.ok(searchDetails.textContent!.includes('결과 3건'));
    assert.ok(steps[2].querySelector('details') === null, '보일 인자 · 결과가 없으면 접힘도 없다');
  });
});

test('기록에서 연 답은 시간 없이 센 것만 — 펼칠 것이 없으면 단추가 아니다', async () => {
  await withList(async (view, doc) => {
    await set(view, {
      chatHistory: [
        { role: 'user', content: '질문' },
        { role: 'assistant', content: '답', sources: [source(1), source(2), source(3)], servedModel: 'qwen-test', dbId: '7' },
        { role: 'user', content: '다음' },
        { role: 'assistant', content: '생각한 답', reasoning: '짧은 생각' },
      ],
    });
    const [sourced, thought] = [...doc.querySelectorAll<HTMLElement>('[data-testid="turn-summary"]')];
    assert.equal(sourced.tagName, 'SPAN');
    assert.equal(sourced.textContent, fill(A.summary.pages, { count: 3 }));
    assert.equal(thought.tagName, 'BUTTON', '생각이 있으면 펼칠 수 있다');
    assert.equal(thought.textContent, A.summary.thought);
    assert.ok(q(doc, 'answer-elapsed') === null, '서버에 시간이 없어 표시하지 않는다');
    assert.ok(q(doc, 'answer-meta')!.textContent!.includes('qwen-test'));
  });
});

test('다시 연 대화 — 서버가 저장한 소요 시간(responseTimeMs)이 오면 답 아래 메타 · 알약에 시간, 없으면 종전대로(D11)', async () => {
  await withList(async (view, doc) => {
    await act(async () => { assert.equal(await openChatSession('timed'), 'opened'); });
    await view.settle();
    const [timed, untimed] = [...doc.querySelectorAll<HTMLElement>('[data-testid="answer-elapsed"]')];
    assert.equal(timed?.textContent, fill(A.elapsed, { seconds: '9.2' }), '저장된 9200ms');
    assert.ok(untimed === undefined, '시간이 없는 답은 시간 없이');
    const pills = [...doc.querySelectorAll<HTMLElement>('[data-testid="turn-summary"]')];
    assert.ok(pills[0].textContent!.includes('9'), `알약에도 초: ${pills[0].textContent}`);
  }, {
    'GET /api/chat/sessions/timed/messages': () => ok({ messages: [
      { id: 1, role: 'user', content: '질문' },
      { id: 2, role: 'assistant', content: '답', model: 'qwen-test', responseTimeMs: 9200, sources: [source(1)] },
      { id: 3, role: 'user', content: '다음' },
      { id: 4, role: 'assistant', content: '시간 없는 답', model: 'qwen-test' },
    ] }),
  });
});

test('기록에서 연 답 — 도구 호출 기록이 없어도 출처로 "페이지 N곳 읽음 · 도메인" 줄을 그린다(L9)', async () => {
  await withList(async (view, doc) => {
    await set(view, {
      chatHistory: [
        { role: 'user', content: '질문' },
        {
          role: 'assistant', content: '답', reasoning: '짧은 생각',
          sources: [{ ...source(1), url: 'https://docs.example.org/a', source: 'docs.example.org' }, { ...source(2), url: 'https://blog.example.com/b' }],
        },
      ],
    });
    await view.click(doc.querySelector<HTMLElement>('[data-testid="turn-summary"]')!);
    const steps = [...doc.querySelectorAll<HTMLElement>('[data-turn-steps] li')];
    assert.deepEqual(steps.map((li) => li.getAttribute('data-step-kind')), ['pages']);
    assert.equal(
      steps[0].textContent!.replace(/\s+/g, ' ').trim(),
      [fill(ko.chat.toolCards.pagesRead, { count: 2 }), 'docs.example.org', 'blog.example.com'].join(' · '),
    );
  });
});

test('생성 중엔 활동 한 줄 + 경과 초(흐르는 빛), 도구·승인에 따라 문구가 바뀌고 본문이 흐르면 알약으로 접힌다', async () => {
  await withList(async (view, doc) => {
    await set(view, { chatHistory: [{ role: 'user', content: '질문' }], isGenerating: true, turnStartedAt: Date.now() - 4_200 });
    assert.ok(q(doc, 'answer-pending'));
    assert.equal(q(doc, 'activity-label')!.textContent, ko.chat.thinking.analyzing);
    assert.equal(q(doc, 'activity-label')!.getAttribute('data-shimmer'), 'on');
    assert.equal(q(doc, 'activity-elapsed')!.textContent, fill(A.elapsed, { seconds: 4 }));
    await view.settle(1_100);
    assert.equal(q(doc, 'activity-elapsed')!.textContent, fill(A.elapsed, { seconds: 5 }), '1초마다 다시 센다');
    assert.equal(doc.querySelectorAll('.animate-bounce').length, 0, '점 3개는 없어졌다');

    await set(view, { activeTool: 'web_search', turnToolCalls: [{ toolName: 'web_search', status: 'running' }] });
    assert.equal(q(doc, 'activity-label')!.textContent, A.searching);
    const line = q(doc, 'activity-line')!;
    assert.equal(line.tagName, 'BUTTON');
    // 생성 중에는 단계가 펼쳐져 보인다(시안 v2, S5) — 활동 줄을 누르면 접고, 다시 누르면 편다
    assert.equal(line.getAttribute('aria-expanded'), 'true', '생성 중에는 펼쳐 둔다');
    assert.ok(toolList(doc));
    await view.click(line);
    assert.equal(line.getAttribute('aria-expanded'), 'false');
    assert.ok(toolList(doc) === null, '누르면 접힌다');
    await view.click(line);
    assert.equal(line.getAttribute('aria-expanded'), 'true');
    assert.ok(toolList(doc));

    await set(view, {
      pendingChatApprovals: [{ approvalId: 'apv_chat:1', toolName: 'run_command', args: {}, riskClass: 'exec', expiresAt: Date.now() + 60_000 }],
    });
    assert.equal(q(doc, 'activity-label')!.textContent, A.awaitingApproval);
    assert.equal(q(doc, 'activity-label')!.getAttribute('data-shimmer'), null, '승인을 기다리는 동안엔 빛을 흘리지 않는다');
    assert.ok(q(doc, 'activity-elapsed') === null);
    assert.ok(view.byText('button', ko.chatApproval.approve), '승인 카드는 그대로');

    await set(view, {
      pendingChatApprovals: [],
      activeTool: null,
      chatHistory: [{ role: 'user', content: '질문' }, { role: 'assistant', content: '부분 답', streaming: true }],
    });
    assert.ok(q(doc, 'answer-pending') === null);
    assert.ok(q(doc, 'activity-line') === null, '본문이 흐르면 활동 줄은 알약으로 접힌다');
    // 흐르는 중에도 알약이 초를 센다(시안 "검색 1회 · 3곳 읽음 · 6초") — 시작 시각부터 지금까지, 1초마다
    const liveText = () => q(doc, 'turn-summary-text')!.textContent!;
    const [searches, secs] = liveText().split(' · ');
    assert.equal(searches, fill(A.summary.searches, { count: 1 }));
    const n = Number(secs?.match(/\d+/)?.[0]);
    assert.equal(secs, fill(A.summary.seconds, { count: n }));
    assert.ok(n >= 4 && n <= 7, `흐르는 중 알약 초: ${liveText()}`);
    await view.settle(1_100);
    assert.ok(Number(liveText().match(/(\d+)\D*$/)![1]) > n, `1초 뒤 다시 센다: ${liveText()}`);

    await set(view, { activeTool: 'notion::query' });
    assert.equal(q(doc, 'activity-label')!.textContent, fill(ko.chat.tool.running, { tool: 'notion::query' }), '본문 도중 도구가 돌면 활동 줄로 돌아간다');
  });
});

test('계획 단계(작업 목록 전) 오케스트레이터 배너는 그리지 않는다 — 활동 줄 "생각하는 중" 하나만(시안 v2), 작업이 오면 배너', async () => {
  await withList(async (view, doc) => {
    const phase = ko.chat.orchestrator.phase;
    await set(view, {
      chatHistory: [{ role: 'user', content: '질문' }],
      isGenerating: true,
      turnStartedAt: Date.now(),
      activeAgent: { name: '범용 AI 어시스턴트' },
      orchestratorProgress: { phase: 'planning', tasks: [] },
    });
    assert.equal(q(doc, 'activity-label')!.textContent, A.thinking);
    assert.ok(!doc.body.textContent!.includes(phase.planning), '"질문 분석 중" 배너가 활동 줄과 겹쳐 나오지 않는다');

    await set(view, { orchestratorProgress: { phase: 'executing', tasks: [{ id: 't1', capability: 'web_search', status: 'running' }] } });
    assert.ok(doc.body.textContent!.includes(phase.executing), '작업이 생기면 배너를 그린다');
    await set(view, { orchestratorProgress: null });
  });
});

test('시안 v2 결정분 — 활동 줄에 에이전트 이름을 넣지 않고(L1), 아티팩트를 받는 동안 파일 이름을(AR6), 끝나면 단계를 접는다(S5)', async () => {
  await withList(async (view, doc) => {
    // L1 — 에이전트가 붙은 턴도 "생각하는 중"(이름은 입력창 위 칩이 보인다)
    await set(view, {
      chatHistory: [{ role: 'user', content: '질문' }],
      isGenerating: true,
      turnStartedAt: Date.now(),
      activeAgent: { name: '리서처' },
    });
    assert.equal(q(doc, 'activity-label')!.textContent, A.thinking);
    assert.ok(!q(doc, 'answer-pending')!.textContent!.includes('리서처'), '활동 줄에 에이전트 이름이 없다');

    // AR6 — 아티팩트를 받는 동안은 본문이 흘러도 활동 줄이 "아티팩트 만드는 중 · 파일 이름"
    await set(view, {
      activeAgent: null,
      turnToolCalls: [{ toolName: 'web_search', status: 'done', args: '{"query":"매출"}' }],
      artifacts: [{ id: 'a1', kind: 'code', lang: 'html', title: 'dashboard', content: '<div>', streaming: true }],
      chatHistory: [{ role: 'user', content: '질문' }, { role: 'assistant', content: '만들어 볼게요', streaming: true, artifactIds: ['a1'] }],
    });
    const file = artifactFileName({ title: 'dashboard', kind: 'code', lang: 'html' });
    assert.equal(q(doc, 'activity-label')!.textContent, fill(A.makingArtifact, { file }));
    // S5 — 생성 중에는 단계가 펼쳐져 있다
    assert.equal(q(doc, 'activity-line')!.getAttribute('aria-expanded'), 'true');
    assert.ok(toolList(doc), '생성 중 단계가 보인다');

    await set(view, { artifacts: [{ id: 'a1', kind: 'code', lang: 'html', title: 'dashboard', content: '<div>', streaming: false }] });
    assert.ok(q(doc, 'activity-line') === null, '다 받으면 알약으로 돌아간다');
    assert.equal(q(doc, 'turn-summary')!.getAttribute('aria-expanded'), 'true', '흐르는 동안은 여전히 펼쳐 둔다');

    // S5 — 답이 끝나면 접힌다
    await set(view, {
      isGenerating: false,
      chatHistory: [
        { role: 'user', content: '질문' },
        { role: 'assistant', content: '만들어 볼게요', artifactIds: ['a1'], toolCalls: [{ toolName: 'web_search', status: 'done', args: '{"query":"매출"}' }] },
      ],
      turnToolCalls: [],
    });
    assert.equal(q(doc, 'turn-summary')!.getAttribute('aria-expanded'), 'false', '끝나면 알약으로 접힌다');
    assert.ok(toolList(doc) === null);
  });
});

test('보낸 턴의 시간을 재어 답 아래 메타에 둔다 — 대화를 지우면 시작 시각도 비운다', async () => {
  await withComposer(async (h) => {
    await act(async () => h.ws().open());
    await h.type('질문');
    await h.send();
    assert.ok(useAppStore.getState().turnStartedAt, '보낼 때 시작 시각을 적는다');
    await act(async () => useAppStore.setState({ turnStartedAt: Date.now() - 3_000 }));
    await h.serverSays({ type: 'served_model', streamId, seq: 1, model: 'qwen-test' });
    await h.serverSays({ type: 'token', streamId, seq: 2, token: '답' });
    await h.serverSays({ type: 'done', streamId, seq: 3 });

    const answer = history().find((m) => m.role === 'assistant')!;
    assert.ok(answer.elapsedMs! >= 3_000 && answer.elapsedMs! < 60_000, String(answer.elapsedMs));
    const doc = h.view.window.document;
    assert.match(q(doc, 'answer-elapsed')!.textContent!, /^3\.\d초$/);
    assert.ok(q(doc, 'answer-meta')!.textContent!.includes('qwen-test'));

    await act(async () => useAppStore.getState().clearChat());
    assert.equal(useAppStore.getState().turnStartedAt, null);
  }, {}, { withMessages: true });
});

async function sendAndStream(h: Harness) {
  await act(async () => h.ws().open());
  await h.type('질문');
  await h.send();
  await h.serverSays({ type: 'token', streamId, seq: 1, token: '부분 답변' });
}

test('멈춘 답 — 받은 데까지 두고 답 자리에 "멈춤" 안내 + 다시 생성(기존 재생성 경로)', async () => {
  await withComposer(async (h) => {
    await sendAndStream(h);
    await h.serverSays({ type: 'aborted', streamId, seq: 2 });

    const notice = history().filter((m) => m.notice);
    assert.deepEqual(notice.map((m) => [m.noticeKind, m.content]), [['stopped', ko.chatSocket.streamStopped]]);
    const doc = h.view.window.document;
    const stopped = q(doc, 'answer-stopped')!;
    assert.ok(stopped.closest('[data-testid="assistant-message"]'), '답 블록 안에 둔다');
    assert.ok(stopped.textContent!.includes(ko.chatSocket.streamStopped));
    assert.ok(h.view.text().includes('부분 답변'), '받은 본문은 남는다');
    assert.equal(doc.querySelectorAll(`button[aria-label="${ko.chat.regenerate}"]`).length, 0, '재생성 아이콘은 안내의 단추와 겹치지 않게 뺀다');
    assert.ok(q(doc, 'answer-elapsed') === null, '끊긴 답은 시간을 메타에 두지 않는다');

    await h.view.click(h.view.button(ko.chat.regenerate));
    assert.deepEqual(h.ws().chats().map((c) => c.message), ['질문', '질문'], '같은 질문을 다시 보낸다');
    assert.equal(history().filter((m) => m.notice).length, 0, '안내와 이전 답은 걷힌다');
    assert.equal(useAppStore.getState().isGenerating, true);
    assert.deepEqual(h.view.intlErrors, []);
  }, {}, { withMessages: true });
});

test('답이 시작되기 전 오류 — 가운데 알약 대신 답 자리에 안내 + 다시 시도', async () => {
  await withComposer(async (h) => {
    await act(async () => h.ws().open());
    await h.type('질문');
    await h.send();
    await h.serverSays({ type: 'error', streamId, seq: 1, message: '모델 응답 없음' });

    const doc = h.view.window.document;
    const error = q(doc, 'answer-error')!;
    const cause = fill(ko.chatSocket.error, { message: '모델 응답 없음' });
    assert.ok(error.textContent!.includes(A.errorTitle));
    // 서버가 준 원인은 "자세히"로 접혀 있다가 펼치면 그대로 보인다(시안 v2 오류 안내, L13)
    assert.ok(!error.textContent!.includes(cause), '원인 문구는 접혀 있다');
    const details = error.querySelector<HTMLButtonElement>('button[data-error-details]')!;
    assert.equal(details.textContent, A.details);
    assert.equal(details.getAttribute('aria-expanded'), 'false');
    await h.view.click(details);
    assert.equal(details.getAttribute('aria-expanded'), 'true');
    const causeEl = doc.getElementById(details.getAttribute('aria-controls')!)!;
    assert.equal(causeEl.textContent, cause, '펼치면 서버 원인 그대로');
    await h.view.click(details);
    assert.equal(details.getAttribute('aria-expanded'), 'false');
    assert.ok(!error.textContent!.includes(cause), '다시 누르면 접힌다');
    assert.ok(!error.textContent!.includes(A.keptPartial), '받은 본문이 없으면 "남겨 두었다" 고 하지 않는다');
    assert.ok(doc.querySelector('div.flex.justify-center > .bg-danger-soft') === null, '가운데 빨간 알약은 없다');

    await h.view.click(h.view.button(A.retry));
    assert.deepEqual(h.ws().chats().map((c) => c.message), ['질문', '질문']);
    assert.deepEqual(h.view.intlErrors, []);
  }, {}, { withMessages: true });
});

test('도중 오류는 받은 본문 아래에 — 마지막 턴이 아니거나 첨부가 있던 질문이면 다시 시도를 두지 않는다', async () => {
  await withList(async (view, doc) => {
    const errorNotice = { role: 'system' as const, notice: true, noticeKind: 'error' as const, content: '오류: 끊김' };
    await set(view, {
      chatHistory: [
        { role: 'user', content: '첫 질문' },
        { role: 'assistant', content: '부분' },
        errorNotice,
        { role: 'user', content: '파일 질문', hasAttachments: true },
        errorNotice,
      ],
    });
    const notes = [...doc.querySelectorAll<HTMLElement>('[data-testid="answer-error"]')];
    assert.equal(notes.length, 2);
    assert.ok(notes[0].closest('[data-testid="assistant-message"]'), '앞 답 블록 안');
    assert.ok(notes[0].textContent!.includes(A.keptPartial));
    assert.ok(view.byText('button', A.retry) === undefined, '지난 턴 · 첨부 질문은 다시 시도가 없다');

    await set(view, {
      chatHistory: [{ role: 'user', content: '질문' }, { role: 'system', notice: true, content: ko.chatSocket.streamSuperseded }],
    });
    assert.ok(view.text().includes(ko.chatSocket.streamSuperseded), '대체 안내는 종전 안내 그대로');
    assert.ok(q(doc, 'answer-stopped') === null);
  });
});

test('보이는 글 없이 만드는 동안 활동 줄이 무엇을 만드는 중인지 말하고, 글·생각·도구·아티팩트가 오거나 끝나면 사라진다', async () => {
  await withComposer(async (h) => {
    await sendAndStream(h);
    const doc = h.view.window.document;
    const label = () => q(doc, 'activity-label')?.textContent ?? null;
    let seq = 1;
    const says = (event: Record<string, unknown>) => h.serverSays({ streamId, seq: (seq += 1), ...event });
    const making = (m: string) => says({ type: 'system_event', payload: { type: 'generation_progress', message: '', metadata: { making: m } } });

    assert.equal(label(), null, '본문이 흐르는 동안은 알약이다');
    await making('answer');
    assert.equal(label(), A.preparingAnswer);
    await making('tool');
    assert.equal(label(), A.preparingTool);

    for (const [name, event] of [
      ['글', { type: 'token', token: '이어서' }],
      ['생각', { type: 'thinking', token: '생각' }],
      ['도구 끝', { type: 'mcp_tool_result', toolName: 'web_search', result: '' }],
      ['아티팩트 끝', { type: 'artifact_end', id: 'a1' }],
    ] as const) {
      if (name === '아티팩트 끝') {
        await says({ type: 'artifact_start', artifact: { id: 'a1', kind: 'code', lang: 'html', title: 'dashboard' } });
        assert.equal(useAppStore.getState().preparing, null, '아티팩트가 시작되면 비운다');
        await making('tool');
        await says({ type: 'artifact_chunk', id: 'a1', delta: '<div>' });
      }
      await says(event);
      assert.equal(useAppStore.getState().preparing, null, name);
      await making('tool');
      assert.equal(label(), A.preparingTool, `${name} 뒤에도 다시 보인다`);
    }

    await says({ type: 'done' });
    assert.equal(useAppStore.getState().preparing, null, '끝난 턴에 남지 않는다');
    for (const streaming of [false, true]) {
      await act(async () => { useAppStore.getState().setPreparing('tool'); useAppStore.getState().setStreaming(streaming); });
      assert.equal(useAppStore.getState().preparing, null, '턴이 시작되거나 끝나면 비운다');
    }
    await act(async () => useAppStore.getState().setStreaming(false));
    assert.equal(label(), null);
  }, {}, { withMessages: true });
});
