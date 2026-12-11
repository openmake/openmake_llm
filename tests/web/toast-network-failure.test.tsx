/**
 * 서버에 닿지 못한 요청의 실패 토스트 — 브라우저 원문("Failed to fetch"·"Load failed"·Firefox 의 "NetworkError …")
 * 대신 화면 언어의 안내(`toast.networkFailure`)가 보인다(v1.171.0 운영: "공유 변경 실패: Failed to fetch").
 * 알림을 내는 곳마다 고치지 않고 모든 토스트가 지나는 ToastHost 한 곳에서 바꾸므로, Base 화면(커스텀 에이전트)과
 * add-on 화면(MCP 커넥터)이 함께 고쳐진다. 서버가 준 문구와 요청 중단(AbortError)의 원문은 그대로다.
 */
import { mount, ok, type Routes, type View } from './install-harness';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act, useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import de from '../../apps/web/messages/de.json';
import en from '../../apps/web/messages/en.json';
import ja from '../../apps/web/messages/ja.json';
import ko from '../../apps/web/messages/ko.json';
import zh from '../../apps/web/messages/zh.json';
import CustomAgentsPage from '../../apps/web/app/(workspace)/custom-agents/page';
import { ConnectorsSection } from '../../apps/web/addons/mcp-runtime/components/connectors-section';
import { ToastHost } from '../../apps/web/components/toast-host';
import { notify, type ToastRequest } from '../../apps/web/lib/toast';

const LOCALES = { ko, en, ja, zh, de } as const;
/** 브라우저마다 다른 fetch 실패 원문 */
const BROWSER_RAW = ['Failed to fetch', 'Load failed', 'NetworkError when attempting to fetch resource.'] as const;
/** 요청 중단(AbortError)의 원문 — 네트워크 실패가 아니다 */
const ABORT_RAW = ['The user aborted a request.', 'signal is aborted without reason', 'Fetch is aborted'] as const;

/** 떠 있는 토스트 — 첫 줄·둘째 줄 */
function toasts(v: View) {
  return [...v.window.document.querySelectorAll<HTMLElement>('[data-toast-tone]')].map((body) => ({
    tone: body.dataset.toastTone,
    lines: [...body.querySelectorAll('span.block')].map((s) => s.textContent ?? ''),
  }));
}

/** `t("…", { error })` 가 만드는 한 줄 — 원인을 문구 끝에 끼운다 */
const fill = (template: string, value: string) => template.replace('{error}', value);

async function host(locale: keyof typeof LOCALES = 'ko', ui: ReactNode = null, routes: Routes = {}) {
  return mount(<>{ui}<ToastHost /></>, routes, { locale, messages: LOCALES[locale] });
}

/** 토스트 하나를 띄워 보이는 줄을 읽는다 — 한 번에 보이는 토스트 수에 상한이 있어 한 건씩 새 화면에서 */
async function shown(request: ToastRequest, locale: keyof typeof LOCALES = 'ko'): Promise<string[]> {
  const v = await host(locale);
  try {
    await act(async () => notify(request));
    await v.until(() => toasts(v).length === 1, '토스트');
    assert.deepEqual(v.intlErrors, []);
    return toasts(v)[0].lines;
  } finally { await v.cleanup(); }
}

test('세 브라우저의 원문 모두 — 둘째 줄이든 문구 끝이든 글 전체든 화면 언어의 안내로 바뀐다', async () => {
  for (const raw of BROWSER_RAW) {
    assert.deepEqual(await shown({ tone: 'error', message: ko.mcpServers.toggleFailed, detail: raw }), [ko.mcpServers.toggleFailed, ko.toast.networkFailure], raw);
    assert.deepEqual(await shown({ tone: 'error', message: fill(ko.customAgents.shareFailed, raw) }), [fill(ko.customAgents.shareFailed, ko.toast.networkFailure)], raw);
    assert.deepEqual(await shown({ tone: 'error', message: raw }), [ko.toast.networkFailure], raw);
  }
});

test('5개 언어 — 원인을 문구 끝에 붙인 한 줄도 그 언어의 안내로 이어진다', async () => {
  for (const locale of Object.keys(LOCALES) as (keyof typeof LOCALES)[]) {
    const messages = LOCALES[locale];
    const [line] = await shown({ tone: 'error', message: fill(messages.customAgents.shareFailed, 'Failed to fetch') }, locale);
    assert.equal(line, fill(messages.customAgents.shareFailed, messages.toast.networkFailure), locale);
    if (locale !== 'ko') {
      assert.notEqual(messages.toast.networkFailure, ko.toast.networkFailure, `${locale} 번역`);
      assert.ok(!/[가-힣]/.test(line), `${locale}: ${line}`);
    }
  }
});

test('서버가 준 오류 문구는 그대로 — 원문으로 시작하거나 낱말에 붙은 서버 문장도 바꾸지 않는다', async () => {
  for (const text of ['승인한 뒤 사용할 수 있습니다', 'Failed to fetch remote manifest', 'Upstream preloadFailed to fetch']) {
    assert.deepEqual(await shown({ tone: 'error', message: ko.mcpServers.toggleFailed, detail: text }), [ko.mcpServers.toggleFailed, text], text);
    assert.deepEqual(await shown({ tone: 'error', message: fill(ko.customAgents.shareFailed, text) }), [fill(ko.customAgents.shareFailed, text)], text);
  }
});

test('요청 중단(AbortError)의 원문은 종전대로 — 네트워크 실패 안내로 바꾸지 않는다', async () => {
  for (const raw of ABORT_RAW) {
    assert.deepEqual(await shown({ tone: 'error', message: fill(ko.customAgents.shareFailed, raw) }), [fill(ko.customAgents.shareFailed, raw)], raw);
    assert.deepEqual(await shown({ tone: 'error', message: ko.mcpServers.toggleFailed, detail: raw }), [ko.mcpServers.toggleFailed, raw], raw);
  }
});

/* ── 실제 화면의 두 꼴 ────────────────────────────────── */

function Providers({ children, path }: { children: ReactNode; path: string }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } }));
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  const location = new URL(path, 'http://localhost');
  return (
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value={location.pathname}>
        <SearchParamsContext.Provider value={location.searchParams as never}>
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        </SearchParamsContext.Provider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>
  );
}

const offline = (raw: string) => () => { throw new TypeError(raw); };

test('커스텀 에이전트 공유(Base, 문구 끝에 원인을 붙이는 꼴) — "공유 변경 실패: Failed to fetch" 대신 안내', async () => {
  const agent = { id: 'a1', name: '리뷰어', icon: '🤖', description: '', system_prompt: '검토', visibility: 'private', owned: true };
  const v = await host('ko', <Providers path="/custom-agents"><CustomAgentsPage /></Providers>, {
    'GET /api/users/me/agents': () => ok({ agents: [agent] }),
    'PATCH /api/users/me/agents/a1/visibility': offline('Failed to fetch'),
  });
  try {
    const share = () => v.window.document.querySelector<HTMLButtonElement>(`button[aria-label="${ko.customAgents.shareAria}"]`);
    await v.until(() => !!share(), '공유 단추');
    await v.click(share()!);
    await v.until(() => toasts(v).length === 1, '오류 토스트');
    assert.deepEqual(toasts(v), [{ tone: 'error', lines: [fill(ko.customAgents.shareFailed, ko.toast.networkFailure)] }]);
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('MCP 자동 연결(add-on, 둘째 줄에 원인을 두는 꼴) — 영어 화면이면 영어 안내', async () => {
  const row = { id: 's1', name: 'notes', transport_type: 'stdio', connectionStatus: 'disconnected', toolCount: 0, enabled: true,
    auto_spawn: false, visibility: 'user_private', user_id: 'u1' };
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  const v = await host('en', <AppRouterContext.Provider value={router as never}><ConnectorsSection /></AppRouterContext.Provider>, {
    'GET /api/mcp/servers': () => ok({ servers: [row] }),
    'PATCH /api/mcp/servers/s1/auto-spawn': offline('Load failed'),
  });
  try {
    const toggle = () => [...v.window.document.querySelectorAll<HTMLButtonElement>('tbody tr button')]
      .find((b) => (b.getAttribute('aria-label') ?? b.textContent?.trim()) === en.mcpServers.autoSpawnOff);
    await v.until(() => !!toggle(), '자동 연결 단추');
    await v.click(toggle()!);
    await v.until(() => toasts(v).length === 1, '오류 토스트');
    assert.deepEqual(toasts(v), [{ tone: 'error', lines: [en.mcpServers.toggleFailed, en.toast.networkFailure] }]);
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});
