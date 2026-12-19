/**
 * 서킷 차단의 "일시 차단 · 사유"(2026-12-19) — 같은 도구가 반복 실패해 서버가 부르지도 않고 막은 호출(deniedPolicy circuit).
 * 정책 거절이 아니라 잠시 뒤 풀리는 공급자 상태라 머리말이 "거절됨"이 아니라 "일시 차단"이다. 색은 거절과 같은 warn(실패 빨강 아님),
 * data-step-status 는 denied 그대로, 요약 알약의 "도구 N회"는 종전 거절과 같이 센다. 채팅 도구 카드·작업 화면 스텝 배지·
 * 채팅 작업 카드 줄이 lib/tool-denial-labels 한 곳을 거쳐 같은 문구를 쓴다. 다른 종류는 종전 "거절됨 · 사유" 그대로다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { AgentTaskStepDenial } from '@openmake/shared-types';
import { MessageList } from '../../apps/web/components/chat/message-list';
import { TaskStepper } from '../../apps/web/components/agent-tasks/task-stepper';
import type { ApiTaskStep } from '../../apps/web/components/agent-tasks/task-model';
import { DENIED_POLICY_KEYS, deniedHeadKey, deniedReasonKey } from '../../apps/web/lib/tool-denial-labels';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';
import en from '../../apps/web/messages/en.json';
import ja from '../../apps/web/messages/ja.json';
import zh from '../../apps/web/messages/zh.json';
import de from '../../apps/web/messages/de.json';
import { mount, ok, type Call, type Routes, type View } from './install-harness';
import { history, withComposer, type Harness } from './composer-socket-harness';

type Messages = typeof ko;
const LOCALES: Array<[string, Messages]> = [['ko', ko], ['en', en as Messages], ['ja', ja as Messages], ['zh', zh as Messages], ['de', de as Messages]];
const cards = (m: Messages) => m.chat.toolCards as Record<string, string>;
const T = cards(ko);
const blocked = (m: Messages = ko) => `${cards(m).tempBlocked} · ${cards(m).deniedCircuit}`;
const fill = (s: string, vars: Record<string, string | number>) => s.replace(/\{(\w+)\}/g, (_, k: string) => String(vars[k]));
const q = (doc: Document, testId: string) => doc.querySelector<HTMLElement>(`[data-testid="${testId}"]`);
const classes = (el: Element) => el.className.split(/\s+/);
const toolSteps = (doc: Document) => [...doc.querySelector(`ul[aria-label="${T.label}"]`)!.querySelectorAll<HTMLElement>(':scope > li')];
const label = (li: HTMLElement) => li.querySelector<HTMLElement>('span.truncate')!;
const CIRCUIT_TEXT = 'Error: 도구 "srv::search" 은 반복 실패로 일시 비활성화되었습니다. 잠시 후 자동으로 재시도되며, 지금은 다른 도구나 방법을 사용하세요.';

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

// ── 머리말 규칙(PURE) ──
test('머리말 — 서킷 차단만 "일시 차단", 승인 거절·정책 거절·모르는 값·표지 없음은 "거절됨"', () => {
  assert.equal(deniedHeadKey({ deniedPolicy: 'circuit' }), 'tempBlocked');
  for (const kind of ['role', 'hook', 'egress', 'args', 'ssrf'] as const) assert.equal(deniedHeadKey({ deniedPolicy: kind }), 'denied', kind);
  for (const reason of ['user', 'timeout', 'parked', 'unattended', 'policy_floor', 'abort'] as const) {
    assert.equal(deniedHeadKey({ deniedReason: reason }), 'denied', reason);
  }
  assert.equal(deniedHeadKey({ deniedPolicy: 'later' } as unknown as AgentTaskStepDenial), 'denied', '모르는 종류는 "거절됨"');
  assert.equal(deniedHeadKey({}), 'denied');
  // 승인 거절 사유가 함께 오면(서버는 싣지 않는다) 사유 키와 같이 승인 거절이 앞선다
  assert.equal(deniedHeadKey({ deniedReason: 'user', deniedPolicy: 'circuit' }), 'denied');
  assert.equal(deniedReasonKey({ deniedPolicy: 'circuit' }), 'deniedCircuit');
  assert.equal(DENIED_POLICY_KEYS.circuit, 'deniedCircuit');
});

// ── 채팅 도구 카드 ──
test('채팅 도구 카드 — 생성 중 서킷 차단 결과가 오면 "실행 중" 카드가 "이름 · 일시 차단 · 사유"(warn)로 닫힌다, 시간 없음', async () => {
  await withList(async (view, doc) => {
    await act(async () => {
      useAppStore.setState({ chatHistory: [{ role: 'user', content: '질문' }] });
      useAppStore.getState().toolCallStarted('srv::search');
    });
    await view.settle();
    assert.deepEqual(toolSteps(doc).map((li) => li.getAttribute('data-step-status')), ['running']);

    await act(async () => {
      useAppStore.getState().toolCallFinished('srv::search', { ok: false, durationMs: 1, denied: true, deniedPolicy: 'circuit', args: '{"query":"q"}', preview: CIRCUIT_TEXT });
    });
    await view.settle();
    assert.deepEqual(useAppStore.getState().turnToolCalls.map((c) => [c.toolName, c.status, c.deniedPolicy]), [['srv::search', 'denied', 'circuit']],
      '실행 중 항목을 닫는다(새 줄을 더하지 않는다)');
    const lis = toolSteps(doc);
    assert.deepEqual(lis.map((li) => li.getAttribute('data-step-status')), ['denied'], 'data-step-status 는 denied 그대로');
    assert.equal(label(lis[0]).textContent, `· ${blocked()}`);
    assert.ok(!label(lis[0]).textContent!.includes(T.denied), '"거절됨"이 아니다');
    assert.ok(classes(lis[0]).includes('before:bg-warn'), '점은 warn');
    assert.ok(classes(label(lis[0])).includes('text-warn'), '글은 warn');
    assert.ok(!classes(label(lis[0])).includes('text-danger'), '실패 빨강이 아니다');
  });
});

test('채팅 도구 카드 — 서킷 차단만 "일시 차단", 다른 거절은 종전 "거절됨 · 사유", 실패는 "실패", 요약 알약은 모두 "도구 N회"', async () => {
  await withList(async (view, doc) => {
    await act(async () => useAppStore.setState({
      chatHistory: [
        { role: 'user', content: '질문' },
        {
          role: 'assistant',
          content: '답',
          toolCalls: [
            { toolName: 'srv::search', status: 'denied', deniedPolicy: 'circuit', preview: CIRCUIT_TEXT },
            { toolName: 'ops_metrics', status: 'denied', deniedPolicy: 'role' },
            { toolName: 'srv::create_item', status: 'denied', deniedReason: 'user' },
            { toolName: 'srv::fetch', status: 'error', durationMs: 900, preview: 'Error: upstream unavailable (503)' },
          ],
        },
      ],
    }));
    await view.settle();
    assert.equal(q(doc, 'turn-summary-text')!.textContent, fill(ko.chat.activity.summary.tools, { count: 4 }), '일시 차단도 종전 거절처럼 센다');
    await view.click(q(doc, 'turn-summary')!);
    const lis = toolSteps(doc);
    assert.deepEqual(lis.map((li) => li.getAttribute('data-step-status')), ['denied', 'denied', 'denied', 'error']);
    assert.deepEqual(lis.slice(0, 3).map((li) => label(li).textContent), [
      `· ${blocked()}`,
      `· ${T.denied} · ${T.deniedRole}`,
      `· ${T.denied} · ${T.deniedUser}`,
    ]);
    assert.ok(label(lis[3]).textContent!.includes(T.failed));
    assert.ok(classes(lis[3]).includes('before:bg-danger'));
  });
});

// ── 작업 화면 스텝 배지 ──
const step = (id: string, extra: Partial<ApiTaskStep>): ApiTaskStep =>
  ({ id, turn: 1, step_type: 'tool_result', tool_name: 'srv::search', content: CIRCUIT_TEXT, ...extra });
const badges = (doc: Document) => [...doc.querySelectorAll<HTMLElement>('[data-step-denied]')];

test('작업 화면 스텝 배지 — 서킷 차단은 "일시 차단 · 사유"(warn), 정책 거절은 종전 "거절됨 · 사유", 5개 언어', async () => {
  const steps = [
    step('s1', { denial: { deniedPolicy: 'circuit' } }),
    step('s2', { tool_name: 'browser', content: 'Error: 주소 차단', denial: { deniedPolicy: 'ssrf' } }),
    step('s3', { content: 'Error: upstream unavailable (503)' }),
  ];
  for (const [locale, m] of LOCALES) {
    for (const k of ['tempBlocked', 'deniedCircuit'] as const) assert.ok(cards(m)[k]?.trim(), `${locale}: chat.toolCards.${k}`);
    const v = await mount(<div><TaskStepper plan={[]} steps={steps} status="completed" approvals={null} /></div>, {}, { locale, messages: m });
    try {
      const b = badges(v.window.document);
      assert.deepEqual(b.map((x) => x.textContent), [blocked(m), `${cards(m).denied} · ${cards(m).deniedSsrf}`], locale);
      assert.match(b[0].className, /\btext-warn\b/, `${locale}: warn 색`);
      assert.doesNotMatch(b[0].className, /danger/, `${locale}: 실패 색이 아니다`);
      assert.deepEqual(v.intlErrors, [], locale);
    } finally { await v.cleanup(); }
  }
});

// ── 채팅 안 작업 카드 — "현재 단계" 줄 ──
const TASK_ID = '00000000-0000-4000-8000-0000000000ce';
const ROUTES: Routes = {
  'POST /api/agent-tasks': () => ok({ task: { id: TASK_ID, status: 'pending' } }),
  [`POST /api/agent-tasks/${TASK_ID}/execute`]: () => ok({ taskId: TASK_ID, queued: false }),
  [`GET /api/agent-tasks/${TASK_ID}`]: () => ok({ task: { id: TASK_ID, status: 'running' }, steps: [] }),
  [`GET /api/agent-tasks/${TASK_ID}/files`]: () => ok({ files: [] }),
};
const liveDenied = (h: Harness) => h.view.window.document.querySelector<HTMLElement>('[data-step-denied]');

test('채팅 작업 카드 — 서킷 차단 스텝이면 "현재 단계" 줄에 "일시 차단 · 사유"(warn), 다음 정책 거절은 "거절됨 · 사유"', async () => {
  await withComposer(async (h) => {
    await act(async () => h.ws().open());
    useAppStore.setState({ agentTaskMode: true });
    await h.type('검색 서버로 자료를 찾아 줘');
    await h.send();
    await h.view.until(() => !!history().find((m) => m.taskId === TASK_ID && m.agentTask)
      && h.view.calls.some((c: Call) => c.method === 'POST' && c.path === `/api/agent-tasks/${TASK_ID}/execute`), '작업 카드가 붙는다');

    await h.serverSays({ type: 'agent_task_progress', taskId: TASK_ID, status: 'running', progress: 40, currentTurn: 2,
      step: { stepType: 'tool_result', toolName: 'srv::search', preview: CIRCUIT_TEXT, denial: { deniedPolicy: 'circuit' } } });
    await h.view.settle(20);
    await h.view.until(() => !!liveDenied(h), '일시 차단 표시');
    assert.equal(liveDenied(h)!.textContent, ` · ${blocked()}`);
    assert.match(liveDenied(h)!.className, /\btext-warn\b/);

    await h.serverSays({ type: 'agent_task_progress', taskId: TASK_ID, status: 'running', progress: 50, currentTurn: 3,
      step: { stepType: 'tool_result', toolName: 'srv::run', preview: 'Error: 정책 훅', denial: { deniedPolicy: 'hook' } } });
    await h.view.settle(20);
    await h.view.until(() => liveDenied(h)?.textContent === ` · ${T.denied} · ${T.deniedHook}`, '다음 스텝(정책 거절)은 "거절됨 · 사유"');
    assert.deepEqual(h.view.intlErrors, []);
  }, ROUTES, { withMessages: true });
});
