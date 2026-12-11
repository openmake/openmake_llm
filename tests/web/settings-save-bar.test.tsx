/**
 * 설정 화면 저장 막대(2026-12-07 신고: "모델을 바꾼 뒤 저장 버튼이 안 보인다").
 * 종전엔 저장 버튼이 첫 카드 맨 아래(맞춤 지침 밑)에 있어 아래 카드들 사이에 묻혔다. 이제 저장할 변경이 생기면
 * 오른쪽 열 끝의 sticky 막대가 뜨고, 저장 뒤 잠시 "저장됨" 을 보인 다음 카드 안의 저장 시각 표시로 돌아간다.
 * 레이아웃은 jsdom 이 계산하지 않으므로, 막대가 붙을 수 있는 자리(카드 overflow-hidden 밖·열의 마지막 자식)인지를 본다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { NextIntlClientProvider } from 'next-intl';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';

import messages from '../../apps/web/messages/ko.json';
import SettingsPage from '../../apps/web/app/(workspace)/settings/settings-screen';
import { SETTINGS_SAVED_BAR_LINGER_MS } from '../../apps/web/lib/constants/ui-limits';
import { useAppStore } from '../../apps/web/lib/store';

const GEMINI = 'gemini:gemini-2.5-flash';
const local = { modelId: 'local-llm:qwen-test', name: 'qwen-test', provider: 'local-llm' };
const st = messages.settings;
const SAVED_SUFFIX = st.savedAt.replace('{time}', '');

interface Server {
  puts: Array<Record<string, unknown>>;
  failPrefsPut?: boolean;
}

/**
 * 저장 막대가 내려가는 시간은 setTimeout 이라 가짜 시계로 넘긴다. React Query 알림도 setTimeout(0) 이라
 * flush 마다 tick(0) 으로 흘리고, 기다림 자체는 가짜 시계가 건드리지 않는 setImmediate 로 한다.
 */
async function mount(t: TestContext, tab: 'model' | 'privacy', server: Server) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const dom = new JSDOM('<div id="root"></div>', { url: `http://localhost/settings?tab=${tab}` });
  // `self` — 설정 왼쪽의 사용량 링크(next/link)가 읽는다(install-harness 와 같은 전역)
  Object.assign(globalThis, { window: dom.window, self: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname === '/api/models') {
      return Response.json({ success: true, data: {
        defaultModel: local.modelId, models: [local], imageModel: null,
        defaultModelSelection: { saved: GEMINI, effective: GEMINI, status: 'ok' },
      } });
    }
    if (url.pathname === '/api/users/me/preferences' && init?.method === 'PUT') {
      if (server.failPrefsPut) return Response.json({ success: false, error: { message: 'boom' } }, { status: 500 });
      server.puts.push(JSON.parse(String(init.body)) as Record<string, unknown>);
      return Response.json({ success: true, data: { saved: true, preferences: {} } });
    }
    if (url.pathname === '/api/users/me/preferences') {
      return Response.json({ success: true, data: { preferences: { defaultModel: GEMINI, saveHistory: true } } });
    }
    if (url.pathname === '/api/users/me/custom-instructions') return Response.json({ success: true, data: { customInstructions: null } });
    if (url.pathname === '/api/external-keys') return Response.json({ success: true, data: { providers: [] } });
    if (url.pathname === '/api/users/me/model-assignments') return Response.json({ success: true, data: { slots: [], assignments: [], effective: [] } });
    if (url.pathname === '/api/users/me/consent') return Response.json({ success: true, data: { consents: [] } });
    return Response.json({ success: true, data: {} });
  };
  useAppStore.setState({
    selectedModel: GEMINI,
    authResolved: true,
    auth: { currentUser: { id: '7', email: 'a@test', name: 'a', role: 'user' }, isGuestMode: false },
  });
  const router = { push: () => {}, replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRoot(document.getElementById('root')!);
  const flush = async () => {
    for (let i = 0; i < 30; i++) {
      await act(async () => {
        t.mock.timers.tick(0);
        await new Promise((r) => setImmediate(r));
      });
    }
  };
  await act(async () => {
    root.render(
      <AppRouterContext.Provider value={router as never}>
        <SearchParamsContext.Provider value={new URLSearchParams(`tab=${tab}`) as never}>
          <QueryClientProvider client={queryClient}>
            <NextIntlClientProvider locale="ko" messages={messages} timeZone="Asia/Seoul"><SettingsPage /></NextIntlClientProvider>
          </QueryClientProvider>
        </SearchParamsContext.Provider>
      </AppRouterContext.Provider>,
    );
  });
  await flush();
  const saveButtons = () => [...document.querySelectorAll('button')].filter((b) => b.textContent?.includes(st.saveButton));
  return {
    dom, flush,
    bar: () => document.querySelector('[data-testid="settings-save-bar"]') as HTMLElement | null,
    saveButtons,
    providerSelect: () => document.querySelector(`select[aria-label="${st.modelPicker.providerAria}"]`) as HTMLSelectElement,
    choose: async (el: HTMLSelectElement, value: string) => {
      await act(async () => {
        Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, 'value')!.set!.call(el, value);
        el.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      });
    },
    click: async (el: Element) => {
      await act(async () => el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })));
    },
    advance: async (ms: number) => {
      await act(async () => { t.mock.timers.tick(ms); });
    },
    cleanup: async () => {
      await act(async () => root.unmount());
      queryClient.clear();
      globalThis.fetch = originalFetch;
      dom.window.close();
    },
  };
}

test('변경이 없으면 저장 막대가 없고, 모델을 바꾸면 카드 밖·열 끝의 sticky 막대에 저장 버튼이 뜬다', async (t) => {
  const m = await mount(t, 'model', { puts: [] });
  try {
    assert.equal(m.bar(), null, '바꾼 값이 없으면 막대가 없다');
    assert.equal(m.saveButtons().length, 0, '누를 수 없는 저장 버튼을 카드 아래에 묻어 두지 않는다');

    await m.choose(m.providerSelect(), 'local-llm');
    await m.flush();

    const bar = m.bar();
    assert.ok(bar, '저장할 변경이 생기면 막대가 뜬다');
    assert.ok(bar.className.split(/\s+/).includes('sticky'), '스크롤 영역 아래에 붙는다');
    assert.equal(bar.closest('.overflow-hidden'), null, '카드(overflow-hidden) 안이면 sticky 가 카드에 붙어 버린다');
    assert.equal(bar.parentElement?.lastElementChild, bar, '오른쪽 열의 마지막 자식이라 열 전체에서 아래에 붙는다');
    assert.ok(bar.textContent!.includes(st.unsavedChanges));
    const buttons = m.saveButtons();
    assert.equal(buttons.length, 1, '저장 버튼은 막대 하나뿐');
    assert.ok(bar.contains(buttons[0]));
    assert.equal(buttons[0].disabled, false);
  } finally {
    await m.cleanup();
  }
});

test('막대에서 저장하면 막대에 "저장됨" 을 잠시 보이고, 그 뒤 막대가 내려가며 카드 안에 저장 시각이 남는다', async (t) => {
  const server: Server = { puts: [] };
  const m = await mount(t, 'model', server);
  try {
    await m.choose(m.providerSelect(), 'local-llm');
    await m.flush();
    await m.click(m.saveButtons()[0]);
    await m.flush();

    assert.equal(server.puts.filter((b) => 'defaultModel' in b).length, 1, 'PUT preferences 1회');
    const bar = m.bar();
    assert.ok(bar, '저장 직후에도 막대가 남아 결과를 보인다');
    const status = bar.querySelector('[role="status"]');
    assert.ok(status?.textContent?.includes(SAVED_SUFFIX), '막대의 상태 문구가 "저장됨" 으로 바뀐다');
    assert.equal(m.saveButtons()[0].disabled, true, '저장할 것이 없으면 누를 수 없다');

    await m.advance(SETTINGS_SAVED_BAR_LINGER_MS);
    await m.flush();
    assert.equal(m.bar(), null, '잠시 뒤 막대가 내려간다');
    assert.equal(m.saveButtons().length, 0);
    const inline = [...document.querySelectorAll('[role="status"]')].find((el) => el.textContent?.includes(SAVED_SUFFIX));
    assert.ok(inline?.closest('.overflow-hidden'), '카드 안에 마지막 저장 시각이 남는다');
  } finally {
    await m.cleanup();
  }
});

test('저장이 실패하면 막대가 그대로 남아 실패 사유와 다시 누를 수 있는 저장 버튼을 보인다', async (t) => {
  const m = await mount(t, 'model', { puts: [], failPrefsPut: true });
  try {
    await m.choose(m.providerSelect(), 'local-llm');
    await m.flush();
    await m.click(m.saveButtons()[0]);
    await m.flush();
    await m.advance(SETTINGS_SAVED_BAR_LINGER_MS);
    await m.flush();

    const bar = m.bar();
    assert.ok(bar, '저장되지 않았으니 막대가 남는다');
    assert.ok(bar.querySelector('[role="alert"]')?.textContent?.includes(st.saveFailed));
    assert.ok(bar.textContent!.includes(st.unsavedChanges));
    assert.equal(m.saveButtons()[0].disabled, false, '다시 저장할 수 있다');
  } finally {
    await m.cleanup();
  }
});

test('개인정보 탭도 같은 막대로 저장한다', async (t) => {
  const server: Server = { puts: [] };
  const m = await mount(t, 'privacy', server);
  try {
    assert.equal(m.bar(), null);
    // Astryx Switch — input[role=switch] 의 이름은 숨긴 label 이다
    const toggle = [...document.querySelectorAll<HTMLInputElement>('input[role="switch"]')].find((el) => el.labels?.[0]?.textContent === st.saveHistory.title)!;
    assert.ok(toggle, '대화 기록 저장 토글');
    await m.click(toggle);
    await m.flush();

    const bar = m.bar();
    assert.ok(bar);
    assert.equal(bar.closest('.overflow-hidden'), null);
    await m.click(m.saveButtons()[0]);
    await m.flush();
    assert.deepEqual(server.puts, [{ saveHistory: false }]);
  } finally {
    await m.cleanup();
  }
});

test('응답 스타일은 이름 있는 라디오 그룹(Astryx SegmentedControl) — 고르면 같은 막대로 저장한다', async (t) => {
  const server: Server = { puts: [] };
  const m = await mount(t, 'model', server);
  try {
    const group = document.querySelector(`[role="radiogroup"][aria-label="${st.responseStyle.title}"]`)!;
    assert.ok(group, '응답 스타일 그룹');
    const radios = [...group.querySelectorAll('[role="radio"]')];
    assert.deepEqual(radios.map((r) => r.textContent), [st.responseStyles.concise, st.responseStyles.default, st.responseStyles.verbose]);
    assert.equal(group.querySelector('[aria-checked="true"]')?.textContent, st.responseStyles.default);
    await m.click(radios[2]);
    await m.flush();
    assert.equal(group.querySelector('[aria-checked="true"]')?.textContent, st.responseStyles.verbose);
    assert.ok(m.bar(), '바뀌면 저장 막대');
    await m.click(m.saveButtons()[0]);
    await m.flush();
    assert.deepEqual(server.puts.map((p) => p.responseStyle), ['verbose']);
  } finally {
    await m.cleanup();
  }
});
