import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import messages from '../../apps/web/messages/ko.json';
import AgentTasksPage from '../../apps/web/app/(workspace)/agent-tasks/page';
import { AgentTaskDetailScreen } from '../../apps/web/components/agent-tasks/task-detail-screen';
import { ConfirmHost } from '../../apps/web/components/confirm-host';
import { connectToastHost, type ToastRequest } from '../../apps/web/lib/toast';
import { answerConfirm } from './confirm-test-helpers';

type Call = { method: string; pathname: string; body?: string };

/** respond 가 Response 를 돌려주면 그대로(실패 응답), 아니면 성공 봉투의 data 로 싼다 */
function setup(url: string, respond: (call: Call) => unknown) {
  const dom = new JSDOM('<div id="root"></div>', { url });
  Object.assign(globalThis, {
    window: dom.window, self: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement,
    Event: dom.window.Event, CustomEvent: dom.window.CustomEvent,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window), IS_REACT_ACT_ENVIRONMENT: true,
  });
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  // 알림은 토스트(notify)로 간다 — 워크스페이스의 ToastHost 대신 받아 둔다
  const toasts: ToastRequest[] = [];
  const disconnectToasts = connectToastHost((r) => { toasts.push(r); });
  const calls: Call[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const { pathname } = new URL(String(input), 'http://localhost');
    const call = { method: init?.method ?? 'GET', pathname, body: typeof init?.body === 'string' ? init.body : undefined };
    calls.push(call);
    const out = respond(call);
    return out instanceof Response ? out : Response.json({ success: true, data: out ?? {} });
  };
  const replaced: string[] = [];
  const pushed: string[] = [];
  const router = {
    push: (href: string) => { pushed.push(href); }, replace: (href: string) => { replaced.push(href); },
    refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {},
  };
  const root = createRoot(document.getElementById('root')!);
  const render = (node: React.ReactNode) => act(async () => {
    root.render(
      <AppRouterContext.Provider value={router}>
        <NextIntlClientProvider locale="ko" messages={messages} timeZone="Asia/Seoul">{node}</NextIntlClientProvider>
      </AppRouterContext.Provider>,
    );
  });
  const flush = () => act(async () => { await new Promise((r) => setTimeout(r, 0)); });
  const cleanup = async () => {
    await act(async () => root.unmount());
    disconnectToasts();
    globalThis.fetch = originalFetch;
    dom.window.close();
  };
  return { dom, toasts, calls, replaced, pushed, render, flush, cleanup };
}

test('an old ?task=<id> link is replaced with the task page address', async () => {
  const env = setup('http://localhost/agent-tasks?task=task-42', () => ({ tasks: [] }));
  try {
    // 라우터가 준 검색어(실제 앱) — 목록을 그리지 않고 새 주소로 바꾼다
    await env.render(
      <SearchParamsContext.Provider value={new URLSearchParams('task=task-42')}>
        <AgentTasksPage />
      </SearchParamsContext.Provider>,
    );
    await env.flush();
    assert.deepEqual(env.replaced, ['/agent-tasks/task-42']);
    assert.equal(env.calls.some((c) => c.pathname === '/api/agent-tasks'), false, 'the list is not loaded while redirecting');
    assert.ok(document.querySelector('[role="status"]'), 'shows a loading status while moving');
  } finally {
    await env.cleanup();
  }
});

test('the ?task= redirect also reads the address bar when there is no router search context', async () => {
  const env = setup('http://localhost/agent-tasks?task=a%2Fb', () => ({ tasks: [] }));
  try {
    await env.render(<AgentTasksPage />);
    await env.flush();
    assert.deepEqual(env.replaced, ['/agent-tasks/a%2Fb'], 'the id is encoded into one path segment');
  } finally {
    await env.cleanup();
  }
});

test('list rows link to the task page instead of opening a modal', async () => {
  const env = setup('http://localhost/agent-tasks', (c) =>
    c.pathname === '/api/agent-tasks' ? { tasks: [{ id: 't1', goal: 'write the weekly report', status: 'completed', created_at: '2026-12-01T00:00:00Z' }] } : {});
  try {
    await env.render(<AgentTasksPage />);
    await env.flush();
    assert.deepEqual(env.replaced, []);
    const links = [...document.querySelectorAll<HTMLAnchorElement>('a')].filter((a) => a.getAttribute('href') === '/agent-tasks/t1');
    assert.ok(links.some((a) => a.textContent?.includes('write the weekly report')), 'the goal links to the task page');
    assert.ok(document.querySelector('[role="dialog"]') === null, 'no detail modal');
  } finally {
    await env.cleanup();
  }
});

const pausedTask = {
  id: 'task-7',
  goal: '주간 보고서 정리\n지난주 회의록으로 주간 보고서를 쓴다',
  status: 'paused',
  progress: 42,
  current_turn: 3,
  max_turns: 8,
  model: 'local-model',
  executor: 'sandbox',
  approval_policy: 'all',
  created_at: '2026-12-01T00:00:00Z',
  plan: [
    { text: '회의록 모으기', status: 'completed', note: '5개 찾음' },
    { text: '보고서 초안 쓰기', status: 'in_progress' },
    { text: '팀 채널용 요약', status: 'not_started' },
  ],
  plan_version: 4,
};
const steps = [
  { id: 's1', turn: 0, step_type: 'tool_result', tool_name: 'list_files', content: 'notes/a.md', plan_step_index: 0 },
  { id: 's2', turn: 1, step_type: 'tool_call', tool_name: 'write_file', content: 'reports/weekly.md', plan_step_index: 1 },
];
const approval = { approvalId: 'ap-1', taskId: 'task-7', toolName: 'write_file', args: { path: 'reports/weekly.md' }, riskClass: 'write' };

function detailResponder(state: { approvalOpen: boolean }) {
  return (c: Call) => {
    if (c.method === 'POST' && c.pathname === '/api/agent-tasks/approvals/ap-1/approve') { state.approvalOpen = false; return {}; }
    if (c.method === 'POST') return {};
    if (c.pathname === '/api/agent-tasks/task-7') return { task: state.approvalOpen ? pausedTask : { ...pausedTask, status: 'running' }, steps };
    if (c.pathname === '/api/agent-tasks/approvals/pending') {
      return { pending: state.approvalOpen ? [approval, { ...approval, approvalId: 'other', taskId: 'someone-else' }] : [] };
    }
    if (c.pathname.endsWith('/subagents')) return { traces: [] };
    if (c.pathname.endsWith('/checkpoints')) return { checkpoints: [] };
    return {};
  };
}

test('the task page shows the plan as a stepper with progress, goal and the approval inside the current step', async () => {
  const state = { approvalOpen: true };
  const env = setup('http://localhost/agent-tasks/task-7', detailResponder(state));
  try {
    await env.render(<AgentTaskDetailScreen taskId="task-7" />);
    await env.flush();
    await env.flush();
    const p = messages.agentTasks.page;
    assert.equal(document.querySelector('h1')?.textContent, '주간 보고서 정리', 'title is the first line of the goal');
    const crumb = document.querySelector<HTMLAnchorElement>(`nav[aria-label="${p.breadcrumb}"] a`);
    assert.equal(crumb?.getAttribute('href'), '/agent-tasks');
    assert.equal(document.querySelector('[role="progressbar"]')?.getAttribute('aria-valuenow'), '42');
    assert.match(document.body.textContent!, /1 \/ 3 완료/);
    assert.match(document.body.textContent!, /턴 3\/8/);
    assert.ok(document.body.textContent!.includes(messages.agentTasks.triggers.policies.all), 'approval policy from the server is shown');
    // 지금 단계(진행 중 노드) 안에 이 작업의 승인만 그린다
    const current = document.querySelector<HTMLElement>('li[aria-current="step"]')!;
    assert.ok(current, 'current step is marked');
    assert.ok(current.textContent!.includes('보고서 초안 쓰기'));
    const cards = current.querySelectorAll('[data-testid="step-approvals"] section');
    assert.equal(cards.length, 1, 'only this task\'s approval');
    assert.ok(cards[0].textContent!.includes(p.approvalTitle));
    assert.ok(cards[0].textContent!.includes('write_file'));
    const approvalsLink = [...cards[0].querySelectorAll('a')].find((a) => a.textContent?.includes(p.approvalMore));
    assert.ok(approvalsLink?.getAttribute('href')?.startsWith('/approvals?'), 'links to the approvals inbox item');
    // 목표 · 방향 지시 자리
    assert.ok(document.querySelector('aside')!.textContent!.includes('지난주 회의록으로 주간 보고서를 쓴다'));
    assert.ok(document.body.textContent!.includes(messages.chat.steering.label), 'steering input for a paused task');
    // 서버가 주지 않는 일시 정지 버튼은 없다
    assert.equal([...document.querySelectorAll('button')].some((b) => /일시 정지/.test(b.textContent ?? '')), false);
  } finally {
    await env.cleanup();
  }
});

test('정책을 지정하지 않고 시작한 작업도 실제 적용 정책(effective_approval_policy)을 보인다 — 시안 v2 AG3', async () => {
  const policies = messages.agentTasks.triggers.policies;
  const task = { ...pausedTask, status: 'running', approval_policy: null, effective_approval_policy: 'high-risk' };
  const env = setup('http://localhost/agent-tasks/task-7', (c: Call) => {
    if (c.pathname === '/api/agent-tasks/task-7') return { task, steps };
    if (c.pathname === '/api/agent-tasks/approvals/pending') return { pending: [] };
    if (c.pathname.endsWith('/subagents')) return { traces: [] };
    if (c.pathname.endsWith('/checkpoints')) return { checkpoints: [] };
    return {};
  });
  try {
    await env.render(<AgentTaskDetailScreen taskId="task-7" />);
    await env.flush();
    await env.flush();
    const text = document.body.textContent!;
    assert.ok(text.includes(policies['high-risk']), 'effective policy is shown');
    assert.equal(text.includes(policies.all), false, 'no guessed default');
  } finally {
    await env.cleanup();
  }
});

test('approving inside the step calls the approvals API and reloads the task', async () => {
  const state = { approvalOpen: true };
  const env = setup('http://localhost/agent-tasks/task-7', detailResponder(state));
  try {
    await env.render(<AgentTaskDetailScreen taskId="task-7" />);
    await env.flush();
    await env.flush();
    const detailLoads = () => env.calls.filter((c) => c.method === 'GET' && c.pathname === '/api/agent-tasks/task-7').length;
    const before = detailLoads();
    const approve = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="step-approvals"] button')]
      .find((b) => b.textContent?.trim() === messages.agentTasks.approve)!;
    assert.ok(approve, 'approve button inside the step');
    await act(async () => approve.dispatchEvent(new env.dom.window.MouseEvent('click', { bubbles: true })));
    await env.flush();
    await env.flush();
    assert.deepEqual(env.toasts.filter((t) => t.tone === 'error'), []);
    assert.ok(env.calls.some((c) => c.method === 'POST' && c.pathname === '/api/agent-tasks/approvals/ap-1/approve'), 'approve API called');
    assert.ok(detailLoads() > before, 'task re-read after the decision');
    assert.ok(document.querySelector('[data-testid="step-approvals"]') === null, 'the decided approval leaves the step');
  } finally {
    await env.cleanup();
  }
});

test('rejecting inside the step calls the reject API', async () => {
  const state = { approvalOpen: true };
  const env = setup('http://localhost/agent-tasks/task-7', detailResponder(state));
  try {
    await env.render(<AgentTaskDetailScreen taskId="task-7" />);
    await env.flush();
    await env.flush();
    const reject = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="step-approvals"] button')]
      .find((b) => b.textContent?.trim() === messages.agentTasks.reject)!;
    await act(async () => reject.dispatchEvent(new env.dom.window.MouseEvent('click', { bubbles: true })));
    await env.flush();
    assert.ok(env.calls.some((c) => c.method === 'POST' && c.pathname === '/api/agent-tasks/approvals/ap-1/reject'));
  } finally {
    await env.cleanup();
  }
});

/* ── 실패 알림 — 브라우저 알림창(window.alert) 대신 오류 토스트(시안 v2) ── */

const failJson = (status: number, code: string, message: string) =>
  Response.json({ success: false, error: { code, message } }, { status });

test('a failed decision inside the step raises an error toast with the cause and still re-reads the task', async () => {
  const state = { approvalOpen: true };
  const base = detailResponder(state);
  const env = setup('http://localhost/agent-tasks/task-7', (c) =>
    c.method === 'POST' && c.pathname === '/api/agent-tasks/approvals/ap-1/approve' ? failJson(409, 'CONFLICT', '이미 처리된 승인입니다') : base(c));
  const browserAlerts: unknown[] = [];
  const originalAlert = (globalThis as { alert?: unknown }).alert;
  Object.assign(globalThis, { alert: (m: unknown) => { browserAlerts.push(m); } });
  try {
    await env.render(<AgentTaskDetailScreen taskId="task-7" />);
    await env.flush();
    await env.flush();
    const detailLoads = () => env.calls.filter((c) => c.method === 'GET' && c.pathname === '/api/agent-tasks/task-7').length;
    const before = detailLoads();
    const approve = [...document.querySelectorAll<HTMLButtonElement>('[data-testid="step-approvals"] button')]
      .find((b) => b.textContent?.trim() === messages.agentTasks.approve)!;
    await act(async () => approve.dispatchEvent(new env.dom.window.MouseEvent('click', { bubbles: true })));
    await env.flush();
    await env.flush();
    assert.deepEqual(env.toasts, [{ tone: 'error', message: messages.approvals.tasks.actionFailed.replace('{error}', '이미 처리된 승인입니다') }]);
    assert.deepEqual(browserAlerts, [], 'no browser alert');
    assert.ok(detailLoads() > before, 'task re-read after the failed decision');
    assert.ok(document.querySelector('[data-testid="step-approvals"]'), 'the approval stays to try again');
  } finally {
    Object.assign(globalThis, { alert: originalAlert });
    await env.cleanup();
  }
});

test('a failed delete raises an error toast and stays on the task page', async () => {
  const state = { approvalOpen: false };
  const base = detailResponder(state);
  const env = setup('http://localhost/agent-tasks/task-7', (c) =>
    c.method === 'DELETE' && c.pathname === '/api/agent-tasks/task-7' ? failJson(500, 'INTERNAL_ERROR', '저장소 오류') : base(c));
  try {
    await env.render(<><AgentTaskDetailScreen taskId="task-7" /><ConfirmHost /></>);
    await env.flush();
    await env.flush();
    const del = document.querySelector<HTMLButtonElement>(`button[aria-label="${messages.agentTasks.deleteTitle}"]`)!;
    assert.ok(del, 'delete button');
    await act(async () => del.dispatchEvent(new env.dom.window.MouseEvent('click', { bubbles: true })));
    await answerConfirm(env.dom.window, true);
    await env.flush();
    await env.flush();
    assert.ok(env.calls.some((c) => c.method === 'DELETE' && c.pathname === '/api/agent-tasks/task-7'), 'delete API called');
    assert.deepEqual(env.toasts, [{ tone: 'error', message: messages.agentTasks.deleteFailed.replace('{message}', '저장소 오류') }]);
    assert.deepEqual(env.pushed, [], 'stays on the page');
  } finally {
    await env.cleanup();
  }
});
