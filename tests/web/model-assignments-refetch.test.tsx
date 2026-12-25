/**
 * 모델 배정 구획 — 키를 켜고 끈 뒤 `["models"]` 무효화를 따라 목록·배정·effective 를 다시 읽는다(2026-11-16 라이브:
 * 새로고침 전까지 "(목록에 없음)"·"키가 꺼져 있습니다" 경고가 남았다). 다시 읽어도 사용자가 고친 params 초안은 남는다.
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
import { ModelAssignmentsSection } from '../../apps/web/components/settings/model-assignments-section';
import { useAppStore } from '../../apps/web/lib/store';

useAppStore.setState({ authResolved: true }); // 로그인 확인이 끝난 뒤에 읽는다(lib/use-viewer-known)

const k = messages.modelAssignments;
const KEY_OFF = "'hasa' API 키가 꺼져 있습니다";
const slots = [
  { id: 'code', group: 'quality', kind: 'text', roles: ['review'], capabilities: ['text.code'], paramKeys: [], available: true },
  { id: 'text.embed', group: 'multimodal', kind: 'modality', roles: [], capabilities: ['text.embed'], paramKeys: ['dimensions'], available: true },
];
const local = { modelId: 'local-llm:fixture-chat', name: 'fixture-chat', provider: 'local-llm' };
const ext = { modelId: 'hasa:ext-model', name: 'ext-model', provider: 'hasa' };

/** hold: 배정 GET 을 붙잡아 둘 약속, failGets: 배정 GET 을 실패시킨다, dims: 서버의 text.embed dimensions(PUT 이 바꾼다) */
async function mount(server: { keyOn: boolean; dims?: string; hold?: Promise<void>; failGets?: boolean; codePut?: () => Promise<Response> }) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/settings' });
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  const originalFetch = globalThis.fetch;
  let gets = 0;
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname === '/api/models') return Response.json({ success: true, data: { defaultModel: '', models: server.keyOn ? [local, ext] : [local] } });
    if (url.pathname === '/api/users/me/model-assignments' && (!init?.method || init.method === 'GET')) {
      gets++;
      if (server.hold) await server.hold;
      if (server.failGets) return Response.json({ success: false, error: { message: 'boom' } }, { status: 500 });
      return Response.json({ success: true, data: {
        slots,
        assignments: [
          { slot: 'code', fullId: ext.modelId, params: {}, updatedAt: '2026-11-16T00:00:00.000Z' },
          { slot: 'text.embed', fullId: 'local-llm:fixture-chat', params: { dimensions: server.dims ?? '256' }, updatedAt: '2026-11-16T00:00:00.000Z' },
        ],
        effective: [
          server.keyOn ? { slot: 'code', fullId: ext.modelId, source: 'user' } : { slot: 'code', fullId: null, source: 'none', error: KEY_OFF },
          { slot: 'text.embed', fullId: 'local-llm:fixture-chat', source: 'user' },
        ],
      } });
    }
    if (url.pathname === '/api/users/me/model-assignments/code' && init?.method === 'PUT' && server.codePut) return server.codePut();
    if (url.pathname === '/api/users/me/model-assignments/text.embed' && init?.method === 'PUT') {
      server.dims = (JSON.parse(String(init.body)) as { params?: { dimensions?: string } }).params?.dimensions;
      return Response.json({ success: true, data: {} });
    }
    return Response.json({ success: true, data: {} });
  };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRoot(document.getElementById('root')!);
  const flush = async () => { for (let i = 0; i < 20; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <NextIntlClientProvider locale="ko" messages={messages} timeZone="Asia/Seoul"><ModelAssignmentsSection scope="user" /></NextIntlClientProvider>
      </QueryClientProvider>,
    );
  });
  await flush();
  return {
    dom, queryClient, flush, gets: () => gets,
    select: (title: string) => document.querySelector(`select[aria-label="${title}"]`) as HTMLSelectElement,
    input: (label: string) => document.querySelector(`input[aria-label="${label}"]`) as HTMLInputElement,
    cleanup: async () => {
      await act(async () => root.unmount());
      queryClient.clear();
      globalThis.fetch = originalFetch;
      dom.window.close();
    },
  };
}

test('["models"] 무효화 뒤 목록·effective 를 다시 읽는다 — 새로고침 없이 경고·"(목록에 없음)" 이 사라진다', async () => {
  const server = { keyOn: false };
  const m = await mount(server);
  try {
    assert.ok(document.body.textContent!.includes(KEY_OFF));
    assert.ok(m.select(k.slots.code.title).textContent!.includes(k.notInList));

    server.keyOn = true;
    const before = m.gets();
    await act(async () => { await m.queryClient.invalidateQueries({ queryKey: ['models'] }); });
    await m.flush();

    assert.ok(m.gets() > before, '배정을 다시 읽는다');
    assert.ok(!document.body.textContent!.includes(KEY_OFF), '경고가 사라진다');
    const code = m.select(k.slots.code.title);
    assert.equal(code.value, ext.modelId);
    assert.ok(!code.textContent!.includes(k.notInList), '"(목록에 없음)" 이 사라진다');
  } finally {
    await m.cleanup();
  }
});

test('다시 읽어도 사용자가 고친 params 초안은 남는다', async () => {
  const m = await mount({ keyOn: true });
  try {
    const label = `${k.slots.text_embed.title} dimensions`;
    assert.equal(m.input(label).value, '256');
    await act(async () => {
      const el = m.input(label);
      Object.getOwnPropertyDescriptor(m.dom.window.HTMLInputElement.prototype, 'value')!.set!.call(el, '512');
      el.dispatchEvent(new m.dom.window.Event('input', { bubbles: true }));
    });
    assert.equal(m.input(label).value, '512');

    const before = m.gets();
    await act(async () => { await m.queryClient.invalidateQueries({ queryKey: ['models'] }); });
    await m.flush();

    assert.ok(m.gets() > before);
    assert.equal(m.input(label).value, '512', '배경 다시 읽기가 입력을 날리지 않는다');
  } finally {
    await m.cleanup();
  }
});

async function typeAndApply(m: Awaited<ReturnType<typeof mount>>, label: string, value: string) {
  await act(async () => {
    const el = m.input(label);
    Object.getOwnPropertyDescriptor(m.dom.window.HTMLInputElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new m.dom.window.Event('input', { bubbles: true }));
  });
  const apply = [...document.querySelectorAll('button')].find((b) => b.textContent?.includes(k.paramsApply)) as HTMLButtonElement;
  assert.ok(apply, '고친 params 를 저장하는 버튼');
  await act(async () => apply.dispatchEvent(new m.dom.window.MouseEvent('click', { bubbles: true })));
}

test('params 저장 뒤 다시 읽기가 끝나기 전에도 입력칸이 옛 서버 값으로 돌아가지 않는다', async () => {
  const server: { keyOn: boolean; dims?: string; hold?: Promise<void> } = { keyOn: true };
  const m = await mount(server);
  let release: (() => void) | undefined;
  try {
    const label = `${k.slots.text_embed.title} dimensions`;
    server.hold = new Promise<void>((r) => { release = r; });
    await typeAndApply(m, label, '512');
    await m.flush();
    assert.equal(server.dims, '512', '저장은 됐다');
    assert.equal(m.input(label).value, '512', '다시 읽기 중에도 고친 값');
    release!();
    server.hold = undefined;
    await m.flush();
    assert.equal(m.input(label).value, '512', '다시 읽은 서버 값');
  } finally {
    // 단언이 실패해도 붙잡은 요청을 풀어 테스트가 멈추지 않게
    release?.();
    server.hold = undefined;
    await m.flush();
    await m.cleanup();
  }
});

test('params 저장 뒤 다시 읽기가 실패하면 고친 값을 그대로 보인다', async () => {
  const server: { keyOn: boolean; dims?: string; failGets?: boolean } = { keyOn: true };
  const m = await mount(server);
  try {
    const label = `${k.slots.text_embed.title} dimensions`;
    server.failGets = true;
    await typeAndApply(m, label, '512');
    await m.flush();
    assert.equal(server.dims, '512');
    assert.equal(m.input(label).value, '512', '실패한 다시 읽기가 옛 서버 값(256)으로 되돌리지 않는다');
  } finally {
    await m.cleanup();
  }
});

async function choose(m: Awaited<ReturnType<typeof mount>>, title: string, value: string) {
  await act(async () => {
    const el = m.select(title);
    Object.getOwnPropertyDescriptor(m.dom.window.HTMLSelectElement.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(new m.dom.window.Event('change', { bubbles: true }));
  });
}

test('저장 확인 중에는 그 슬롯만 잠그고 고른 값을 보이며, 실패하면 그 슬롯에 사유를 보인다', async () => {
  let release: (r: Response) => void = () => {};
  const m = await mount({ keyOn: true, codePut: () => new Promise((r) => { release = r; }) });
  try {
    const code = k.slots.code.title;
    const embed = k.slots.text_embed.title;
    await choose(m, code, local.modelId);
    assert.equal(m.select(code).value, local.modelId, '고른 값이 옛 값으로 돌아가지 않는다');
    assert.equal(m.select(code).disabled, true);
    assert.equal(m.select(embed).disabled, false, '다른 슬롯은 잠기지 않는다');

    await act(async () => release(Response.json({ success: false, error: { message: '20초 안에 응답하지 않아' } }, { status: 400 })));
    await m.flush();
    assert.equal(m.select(code).value, ext.modelId, '실패하면 저장된 값으로 돌아간다');
    assert.equal(m.select(code).disabled, false);
    const row = m.select(code).closest('.rounded-lg.border.p-3');
    assert.ok(row?.querySelector('[role="alert"]')?.textContent?.includes('응답하지 않아'), '그 슬롯 안에 사유가 보인다');
  } finally {
    release(Response.json({ success: true, data: {} })); // 중간에 실패해도 붙잡은 저장을 풀어 준다
    await m.flush();
    await m.cleanup();
  }
});
