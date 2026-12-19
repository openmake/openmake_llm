/**
 * 서킷 차단의 남은 시간(2026-12-19) — "일시 차단 · 반복 실패로 잠시 막음 · 약 5분 뒤 다시".
 * 서버는 "막힌 순간의" 남은 시간(deniedRetryAfterMs)을 보낸다. 화면은 기준 시각부터 흐른 만큼 빼 지금 기준으로 다시 셈한다 —
 * 채팅 도구 카드는 결과를 받은 시각, 작업 스텝은 서버가 스텝을 기록한 시각(created_at), 채팅 작업 카드 줄은 진행 알림 시각(ts, 없으면 받은 시각).
 * 이미 지났으면 시간 부분을 뺀다(종전 문구), 1분 이내면 "1분 이내 다시", 그 밖은 분 단위 올림. 값이 없으면 종전 문구 그대로.
 * 세 화면이 lib/tool-denial-labels 한 곳을 거친다. 시계는 node:test 가짜 시계(Date)로 고정한다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test, { mock } from 'node:test';
import React, { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AgentTaskStepDenial } from '@openmake/shared-types';
import { MessageList } from '../../apps/web/components/chat/message-list';
import { TaskStepper } from '../../apps/web/components/agent-tasks/task-stepper';
import type { ApiTaskStep } from '../../apps/web/components/agent-tasks/task-model';
import { nextRetryTickMs, retryAtOf, retryPhrase, retryRemainingMs } from '../../apps/web/lib/tool-denial-labels';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';
import en from '../../apps/web/messages/en.json';
import ja from '../../apps/web/messages/ja.json';
import zh from '../../apps/web/messages/zh.json';
import de from '../../apps/web/messages/de.json';
import { mount, ok, type Call, type Routes, type View } from './install-harness';
import { history, withComposer, type Harness } from './composer-socket-harness';
import { advance, settle, setup } from './browser-takeover-test-helpers';

type Messages = typeof ko;
const cards = (m: Messages) => m.chat.toolCards as Record<string, string>;
const T = cards(ko);
const BLOCKED = `${T.tempBlocked} · ${T.deniedCircuit}`;
const inMinutes = (n: number) => T.retryInMinutes.replace('{minutes}', String(n));
const T0 = 1_700_000_000_000;
const MIN = 60_000;
const CIRCUIT_TEXT = 'Error: 도구 "srv::search" 은 반복 실패로 일시 비활성화되었습니다.';

/** 시계(Date)만 가짜로 — setTimeout 은 진짜라 하네스의 settle 은 그대로 돈다(남은 시간 타이머는 수 분 뒤라 시험 중 울리지 않는다) */
async function atClock<R>(now: number, fn: () => Promise<R>): Promise<R> {
  mock.timers.enable({ apis: ['Date'], now });
  try { return await fn(); } finally { mock.timers.reset(); }
}

// ── 규칙(PURE) ──
test('남은 시간 — 기준 시각 + 막힌 순간의 값 − 지금, 지났으면 null, 막힌 순간의 값보다 길게 말하지 않는다', () => {
  const mark = { deniedPolicy: 'circuit' as const, deniedRetryAfterMs: 5 * MIN };
  assert.equal(retryAtOf(mark, T0), T0 + 5 * MIN);
  assert.equal(retryRemainingMs(mark, T0, T0), 5 * MIN, '받은 그 순간');
  assert.equal(retryRemainingMs(mark, T0, T0 + 2 * MIN), 3 * MIN, '흐른 만큼 줄어든다');
  assert.equal(retryRemainingMs(mark, T0, T0 + 5 * MIN - 1), 1);
  assert.equal(retryRemainingMs(mark, T0, T0 + 5 * MIN), null, '풀리는 시각이면 시간 부분이 없다');
  assert.equal(retryRemainingMs(mark, T0, T0 + 60 * MIN), null, '한 시간 뒤에 연 화면');
  assert.equal(retryRemainingMs(mark, T0 + 10 * MIN, T0), 5 * MIN, '기준 시각이 미래로 보여도(이 브라우저 시계가 늦다) 막힌 순간의 값까지만');
});

test('남은 시간을 보이지 않는 경우 — 값·기준 시각 없음, 잘못된 값, 서킷 차단이 아닌 거절', () => {
  const ok5 = { deniedPolicy: 'circuit' as const, deniedRetryAfterMs: 5 * MIN };
  assert.equal(retryAtOf({ deniedPolicy: 'circuit' }, T0), null, '옛 서버·옛 스텝');
  assert.equal(retryAtOf(ok5, undefined), null, '기준 시각을 모른다');
  assert.equal(retryAtOf(ok5, Number.NaN), null, 'created_at 을 읽지 못했다');
  for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, '300000' as unknown as number]) {
    assert.equal(retryAtOf({ deniedPolicy: 'circuit', deniedRetryAfterMs: bad }, T0), null, String(bad));
  }
  assert.equal(retryAtOf({ deniedPolicy: 'hook', deniedRetryAfterMs: 5 * MIN }, T0), null, '정책 거절');
  assert.equal(retryAtOf({ deniedReason: 'user', deniedPolicy: 'circuit', deniedRetryAfterMs: 5 * MIN }, T0), null, '승인 거절이 앞선다');
  assert.equal(retryAtOf({ deniedPolicy: 'later', deniedRetryAfterMs: 5 * MIN } as unknown as AgentTaskStepDenial, T0), null, '모르는 종류');
});

test('표시 단위 — 1분 이내면 "1분 이내", 그 밖은 분 단위 올림', () => {
  assert.deepEqual(retryPhrase(1), { key: 'retryWithinMinute' });
  assert.deepEqual(retryPhrase(59_999), { key: 'retryWithinMinute' });
  assert.deepEqual(retryPhrase(MIN), { key: 'retryWithinMinute' });
  assert.deepEqual(retryPhrase(MIN + 1), { key: 'retryInMinutes', minutes: 2 });
  assert.deepEqual(retryPhrase(4 * MIN + 1), { key: 'retryInMinutes', minutes: 5 });
  assert.deepEqual(retryPhrase(5 * MIN), { key: 'retryInMinutes', minutes: 5 });
  assert.deepEqual(retryPhrase(30 * MIN), { key: 'retryInMinutes', minutes: 30 });
});

test('다시 읽을 때 — 문구가 바뀌는 가장 가까운 분 경계 또는 만료, 보일 것이 없으면 null', () => {
  assert.equal(nextRetryTickMs([T0 + 5 * MIN], T0), MIN, '5분 → 4분');
  assert.equal(nextRetryTickMs([T0 + 5 * MIN + 1], T0), 1, '6분(올림) → 5분');
  assert.equal(nextRetryTickMs([T0 + 30_000], T0), 30_000, '1분 이내 → 만료(시간 부분이 빠짐)');
  assert.equal(nextRetryTickMs([T0 + 5 * MIN, T0 + 90_000], T0), 30_000, '가장 가까운 것');
  assert.equal(nextRetryTickMs([T0 - 1, T0], T0), null, '모두 지났다');
  assert.equal(nextRetryTickMs([], T0), null);
});

// ── 채팅 도구 카드 ──
const toolSteps = (doc: Document) => [...doc.querySelector(`ul[aria-label="${T.label}"]`)!.querySelectorAll<HTMLElement>(':scope > li')];
const label = (li: HTMLElement) => li.querySelector<HTMLElement>('span.truncate')!.textContent;

async function withList(fn: (view: View, doc: Document) => Promise<void>) {
  useAppStore.getState().clearChat();
  useAppStore.setState({ isGenerating: false, activeTool: null, turnToolCalls: [], pendingChatApprovals: [], activeAgent: null, activeSkills: [], artifacts: [] });
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  const view = await mount(<QueryClientProvider client={client}><MessageList /></QueryClientProvider>, { 'GET /api/models': () => ok({ models: [] }) });
  try {
    await fn(view, view.window.document);
    assert.deepEqual(view.intlErrors, []);
  } finally {
    await view.cleanup();
    client.clear();
    useAppStore.getState().clearChat();
  }
}

test('채팅 도구 카드 — 서킷 차단 결과에 남은 시간이 오면 "… · 약 N분 뒤 다시", 1분 이내면 "1분 이내 다시", 받은 시각을 남긴다', async () => {
  await atClock(T0, () => withList(async (view, doc) => {
    await act(async () => {
      useAppStore.setState({ chatHistory: [{ role: 'user', content: '질문' }] });
      useAppStore.getState().toolCallStarted('srv::search');
      useAppStore.getState().toolCallStarted('srv::fetch');
    });
    await view.settle();
    await act(async () => {
      useAppStore.getState().toolCallFinished('srv::search', { ok: false, durationMs: 1, denied: true, deniedPolicy: 'circuit', deniedRetryAfterMs: 5 * MIN, preview: CIRCUIT_TEXT });
      useAppStore.getState().toolCallFinished('srv::fetch', { ok: false, durationMs: 1, denied: true, deniedPolicy: 'circuit', deniedRetryAfterMs: 45_000, preview: CIRCUIT_TEXT });
    });
    await view.settle();
    assert.deepEqual(useAppStore.getState().turnToolCalls.map((c) => [c.deniedRetryAfterMs, c.deniedAt]), [[5 * MIN, T0], [45_000, T0]], '받은 시각을 기준으로 남긴다');
    const lis = toolSteps(doc);
    assert.deepEqual(lis.map(label), [`· ${BLOCKED} · ${inMinutes(5)}`, `· ${BLOCKED} · ${T.retryWithinMinute}`]);
    assert.deepEqual(lis.map((li) => li.getAttribute('data-step-status')), ['denied', 'denied'], '상태·색은 종전 그대로');
  }));
});

test('채팅 도구 카드 — 이미 지난 차단·값 없는 차단은 종전 "일시 차단 · 사유", 다른 거절에는 붙지 않는다', async () => {
  await atClock(T0, () => withList(async (view, doc) => {
    await act(async () => useAppStore.setState({
      chatHistory: [
        { role: 'user', content: '질문' },
        {
          role: 'assistant',
          content: '답',
          toolCalls: [
            // 10분 전에 받은 5분 차단 — 지났다
            { toolName: 'srv::search', status: 'denied', deniedPolicy: 'circuit', deniedRetryAfterMs: 5 * MIN, deniedAt: T0 - 10 * MIN },
            { toolName: 'srv::fetch', status: 'denied', deniedPolicy: 'circuit' },
            { toolName: 'srv::run', status: 'denied', deniedPolicy: 'hook', deniedRetryAfterMs: 5 * MIN, deniedAt: T0 },
            // 2분 전에 받은 5분 차단 — 3분 남음
            { toolName: 'srv::list', status: 'denied', deniedPolicy: 'circuit', deniedRetryAfterMs: 5 * MIN, deniedAt: T0 - 2 * MIN },
          ],
        },
      ],
    }));
    await view.settle();
    await view.click(doc.querySelector<HTMLElement>('[data-testid="turn-summary"]')!);
    assert.deepEqual(toolSteps(doc).map(label), [
      `· ${BLOCKED}`,
      `· ${BLOCKED}`,
      `· ${T.denied} · ${T.deniedHook}`,
      `· ${BLOCKED} · ${inMinutes(3)}`,
    ]);
  }));
});

// ── 작업 화면 스텝 배지 ──
const iso = (ms: number) => new Date(ms).toISOString();
const step = (id: string, extra: Partial<ApiTaskStep>): ApiTaskStep =>
  ({ id, turn: 1, step_type: 'tool_result', tool_name: 'srv::search', content: CIRCUIT_TEXT, ...extra });
const circuit = (ms?: number): AgentTaskStepDenial => (ms === undefined ? { deniedPolicy: 'circuit' } : { deniedPolicy: 'circuit', deniedRetryAfterMs: ms });
const badges = (doc: Document) => [...doc.querySelectorAll<HTMLElement>('[data-step-denied]')].map((b) => b.textContent);

test('작업 화면 스텝 배지 — 스텝 기록 시각(created_at) 기준 지금 남은 시간, 나중에 다시 열어 지났으면 시간 부분 없음', async () => {
  const steps = [
    step('s1', { denial: circuit(5 * MIN), created_at: iso(T0 - MIN) }), // 4분 남음
    step('s2', { denial: circuit(5 * MIN), created_at: iso(T0 - 60 * MIN) }), // 한 시간 전 — 지났다
    step('s3', { denial: circuit(5 * MIN), created_at: iso(T0 - 4 * MIN - 30_000) }), // 30초 남음
    step('s4', { denial: circuit(5 * MIN) }), // 기록 시각을 모른다
    step('s5', { denial: circuit(5 * MIN), created_at: iso(T0 + 5 * MIN) }), // 이 브라우저 시계가 늦다 — 막힌 순간의 값까지만
    step('s6', { denial: circuit(), created_at: iso(T0) }), // 옛 서버 — 값 없음
    step('s7', { tool_name: 'browser', content: 'Error: 주소 차단', denial: { deniedPolicy: 'ssrf' }, created_at: iso(T0) }),
  ];
  await atClock(T0, async () => {
    const v = await mount(<div><TaskStepper plan={[]} steps={steps} status="completed" approvals={null} /></div>);
    try {
      assert.deepEqual(badges(v.window.document), [
        `${BLOCKED} · ${inMinutes(4)}`,
        BLOCKED,
        `${BLOCKED} · ${T.retryWithinMinute}`,
        BLOCKED,
        `${BLOCKED} · ${inMinutes(5)}`,
        BLOCKED,
        `${T.denied} · ${T.deniedSsrf}`,
      ]);
      assert.deepEqual(v.intlErrors, []);
    } finally { await v.cleanup(); }
  });
});

test('5개 언어 — 남은 시간 문구가 있고(복수형은 ICU) 화면이 그 언어로 그린다', async () => {
  const expected: Record<string, [string, string]> = {
    ko: ['약 5분 뒤 다시', '1분 이내 다시'],
    en: ['retry in about 5 minutes', 'retry within a minute'],
    ja: ['約5分後に再試行', '1分以内に再試行'],
    zh: ['约 5 分钟后重试', '1 分钟内重试'],
    de: ['erneut in etwa 5 Minuten', 'erneut in unter einer Minute'],
  };
  const steps = [step('a', { denial: circuit(5 * MIN), created_at: iso(T0) }), step('b', { denial: circuit(30_000), created_at: iso(T0) })];
  for (const [locale, m] of [['ko', ko], ['en', en], ['ja', ja], ['zh', zh], ['de', de]] as Array<[string, Messages]>) {
    for (const k of ['retryInMinutes', 'retryWithinMinute']) assert.ok(cards(m)[k]?.trim(), `${locale}: chat.toolCards.${k}`);
    await atClock(T0, async () => {
      const v = await mount(<div><TaskStepper plan={[]} steps={steps} status="completed" approvals={null} /></div>, {}, { locale, messages: m });
      try {
        const head = `${cards(m).tempBlocked} · ${cards(m).deniedCircuit}`;
        assert.deepEqual(badges(v.window.document), [`${head} · ${expected[locale][0]}`, `${head} · ${expected[locale][1]}`], locale);
        assert.deepEqual(v.intlErrors, [], locale);
      } finally { await v.cleanup(); }
    });
  }
});

test('시간이 흐르면 — 문구가 바뀌는 순간(분 경계·만료)에 다시 그린다, 지나면 시간 부분이 빠진다', async () => {
  mock.timers.enable({ apis: ['setTimeout', 'Date'], now: T0 });
  const env = setup(() => ({}));
  try {
    await env.render(<div><TaskStepper plan={[]} steps={[step('t', { denial: circuit(2 * MIN + 5_000), created_at: iso(T0) })]} status="running" approvals={null} /></div>);
    await settle();
    const text = () => badges(document)[0];
    assert.equal(text(), `${BLOCKED} · ${inMinutes(3)}`);
    await advance(5_000);
    assert.equal(text(), `${BLOCKED} · ${inMinutes(2)}`, '분 경계');
    await advance(MIN - 1);
    assert.equal(text(), `${BLOCKED} · ${inMinutes(2)}`, '경계 전에는 그대로');
    await advance(1);
    assert.equal(text(), `${BLOCKED} · ${T.retryWithinMinute}`);
    await advance(MIN);
    assert.equal(text(), BLOCKED, '풀리는 시각이 지나면 종전 문구');
    await advance(10 * MIN);
    assert.equal(text(), BLOCKED);
  } finally {
    await env.cleanup();
    mock.timers.reset();
  }
});

// ── 채팅 안 작업 카드 — "현재 단계" 줄 ──
const TASK_ID = '00000000-0000-4000-8000-0000000000cf';
const ROUTES: Routes = {
  'POST /api/agent-tasks': () => ok({ task: { id: TASK_ID, status: 'pending' } }),
  [`POST /api/agent-tasks/${TASK_ID}/execute`]: () => ok({ taskId: TASK_ID, queued: false }),
  [`GET /api/agent-tasks/${TASK_ID}`]: () => ok({ task: { id: TASK_ID, status: 'running' }, steps: [] }),
  [`GET /api/agent-tasks/${TASK_ID}/files`]: () => ok({ files: [] }),
};
const liveDenied = (h: Harness) => h.view.window.document.querySelector<HTMLElement>('[data-step-denied]');

test('채팅 작업 카드 — 진행 알림 시각(ts) 기준 남은 시간, ts 가 없으면 받은 시각, 값이 없으면 종전 문구', async () => {
  await atClock(T0, () => withComposer(async (h) => {
    await act(async () => h.ws().open());
    useAppStore.setState({ agentTaskMode: true });
    await h.type('검색 서버로 자료를 찾아 줘');
    await h.send();
    await h.view.until(() => !!history().find((m) => m.taskId === TASK_ID && m.agentTask)
      && h.view.calls.some((c: Call) => c.method === 'POST' && c.path === `/api/agent-tasks/${TASK_ID}/execute`), '작업 카드가 붙는다');
    const say = async (progress: number, extra: Record<string, unknown>, denial: AgentTaskStepDenial) => {
      await h.serverSays({ type: 'agent_task_progress', taskId: TASK_ID, status: 'running', progress, currentTurn: 2, ...extra,
        step: { stepType: 'tool_result', toolName: 'srv::search', preview: CIRCUIT_TEXT, denial } });
      await h.view.settle(20);
    };

    // 2분 전에 낸 알림(재연결 재생으로 늦게 받음) — 5분 차단의 3분이 남았다
    await say(40, { seq: 1, ts: T0 - 2 * MIN }, circuit(5 * MIN));
    await h.view.until(() => liveDenied(h)?.textContent === ` · ${BLOCKED} · ${inMinutes(3)}`, '알림 시각 기준');
    // ts 가 없는 알림 — 받은 시각 기준
    await say(50, { seq: 2 }, circuit(45_000));
    await h.view.until(() => liveDenied(h)?.textContent === ` · ${BLOCKED} · ${T.retryWithinMinute}`, '받은 시각 기준');
    // 값이 없는 알림(옛 서버) — 종전 문구
    await say(60, { seq: 3, ts: T0 }, circuit());
    await h.view.until(() => liveDenied(h)?.textContent === ` · ${BLOCKED}`, '종전 문구');
    assert.deepEqual(h.view.intlErrors, []);
  }, ROUTES, { withMessages: true }));
});
