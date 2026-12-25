/**
 * 역할 모델 전환 질문 카드(role-model-switch 2단계) — 배정한 외부 모델을 못 쓰게 됐을 때 로컬로 바꿀지 묻는다.
 * 작업 상세의 단계 안 승인(StepApprovals)에서: 역할·지금 모델·사유·바꿀 모델을 보이고, 선택지 버튼이 곧 답(선택지 id 를 answer 로 보낸다).
 * 자유 답 입력란·전송·거절 버튼은 없다('작업 중단' 이 거절을 대신한다). 승인함·채팅도 같은 카드(ModelSwitchChoices)를 쓴다.
 * 설정 → 모델 배정 맨 위 한 줄: 고르면 바로 저장, 조직 하한보다 느슨한 값은 고를 수 없다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NextIntlClientProvider } from 'next-intl';

import messages from '../../apps/web/messages/ko.json';
import { StepApprovals } from '../../apps/web/components/agent-tasks/step-approvals';
import { RoleModelFallbackRow } from '../../apps/web/components/settings/role-model-fallback-row';
import { useAppStore } from '../../apps/web/lib/store';

useAppStore.setState({ authResolved: true }); // 로그인 확인이 끝난 뒤에 읽는다(lib/use-viewer-known)

const k = messages.modelSwitch;
type Call = { path: string; method: string; body: unknown };

async function mount(node: React.ReactNode, respond: (c: Call) => Response) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/agent-tasks' });
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  const originalFetch = globalThis.fetch;
  const calls: Call[] = [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    const c = { path: url.pathname, method: init?.method ?? 'GET', body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(c);
    return respond(c);
  };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRoot(document.getElementById('root')!);
  const flush = async () => { for (let i = 0; i < 20; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <NextIntlClientProvider locale="ko" messages={messages} timeZone="Asia/Seoul">{node}</NextIntlClientProvider>
      </QueryClientProvider>,
    );
  });
  await flush();
  return {
    dom, calls, flush,
    buttons: () => [...document.querySelectorAll('button')].map((b) => b.textContent?.trim() ?? ''),
    click: async (label: string) => {
      const b = [...document.querySelectorAll('button')].find((x) => x.textContent?.trim() === label) as HTMLButtonElement;
      assert.ok(b, `버튼 '${label}' 이 있다`);
      await act(async () => { b.click(); });
      await flush();
    },
    cleanup: async () => {
      await act(async () => root.unmount());
      queryClient.clear();
      globalThis.fetch = originalFetch;
      dom.window.close();
    },
  };
}

const question = (choices: string[]) => ({
  approvalId: 'apv1', taskId: 't1', toolName: 'model_switch',
  args: { question: '…', role: 'agent', fromModel: 'openrouter:vendor/model', toModel: 'local-llm:fixture-chat', reason: 'INSUFFICIENT_CREDIT', answerChoices: choices },
});

test('작업 상세 — 역할·지금 모델·사유·바꿀 모델과 네 선택지를 보이고, 입력란·전송·거절은 없다', async () => {
  const m = await mount(<StepApprovals items={[question(['local_once', 'local_always', 'retry', 'abort'])]} onDone={() => {}} />, () => Response.json({ success: true, data: {} }));
  try {
    const text = document.body.textContent ?? '';
    for (const s of [k.title, k.roles.agent, 'openrouter:vendor/model', k.reasons.INSUFFICIENT_CREDIT, 'local-llm:fixture-chat']) assert.ok(text.includes(s), `'${s}' 가 보인다`);
    assert.deepEqual(m.buttons(), [k.choices.local_once, k.choices.local_always, k.choices.retry, k.choices.abort]);
    assert.ok(document.querySelector('input, textarea') === null, '자유 답 입력란이 없다');
    assert.ok(!m.buttons().includes(messages.agentTasks.reject), '거절 버튼이 없다');
    assert.ok(!m.buttons().includes(messages.agentTasks.sendAnswer), '전송 버튼이 없다');
  } finally {
    await m.cleanup();
  }
});

test('작업 상세 — 선택지를 누르면 그 id 를 답으로 보내고 다시 읽는다', async () => {
  let done = 0;
  const m = await mount(<StepApprovals items={[question(['local_once', 'local_always', 'retry', 'abort'])]} onDone={() => { done++; }} />, () => Response.json({ success: true, data: {} }));
  try {
    await m.click(k.choices.local_always);
    const answer = m.calls.find((c) => c.method === 'POST');
    assert.deepEqual(answer, { path: '/api/agent-tasks/approvals/apv1/answer', method: 'POST', body: { text: 'local_always' } });
    assert.equal(done, 1);
  } finally {
    await m.cleanup();
  }
});

test('질문 상한에 닿은 마지막 질문 — 서버가 다시 시도를 빼면 카드에도 없다', async () => {
  const m = await mount(<StepApprovals items={[question(['local_once', 'local_always', 'abort'])]} onDone={() => {}} />, () => Response.json({ success: true, data: {} }));
  try {
    assert.deepEqual(m.buttons(), [k.choices.local_once, k.choices.local_always, k.choices.abort]);
  } finally {
    await m.cleanup();
  }
});

test('설정 — 고르지 않았으면 기본값을 보이고, 조직 하한보다 느슨한 값은 막고, 고르면 바로 저장한다', async () => {
  const m = await mount(<RoleModelFallbackRow />, (c) => (c.path === '/api/users/me/preferences' && c.method === 'GET'
    ? Response.json({ success: true, data: { preferences: {}, roleModelFallback: { default: 'ask', orgMin: 'ask' } } })
    : Response.json({ success: true, data: { saved: true } })));
  try {
    const select = document.querySelector('#role-model-fallback') as HTMLSelectElement;
    assert.equal(select.value, 'ask');
    const auto = [...select.options].find((o) => o.value === 'auto')!;
    assert.equal(auto.disabled, true, '조직 하한(ask)보다 느슨한 auto 는 고를 수 없다');
    const text = document.body.textContent ?? '';
    assert.ok(text.includes(k.setting.default.replace('{mode}', k.setting.ask)));
    assert.ok(text.includes(k.setting.orgMin.replace('{mode}', k.setting.ask)));

    await act(async () => {
      Object.getOwnPropertyDescriptor(m.dom.window.HTMLSelectElement.prototype, 'value')!.set!.call(select, 'never');
      select.dispatchEvent(new m.dom.window.Event('change', { bubbles: true }));
    });
    await m.flush();
    assert.deepEqual(m.calls.find((c) => c.method === 'PUT'), { path: '/api/users/me/preferences', method: 'PUT', body: { roleModelFallback: 'never' } });
    const status = document.querySelector('[role="status"]');
    assert.ok(status?.textContent?.includes(messages.settings.savedAt.replace('{time}', '').trim()), '"저장됨" 을 남긴다');
  } finally {
    await m.cleanup();
  }
});
