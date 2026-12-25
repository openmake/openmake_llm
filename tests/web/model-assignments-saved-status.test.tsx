/**
 * 모델 배정은 고르면 바로 저장한다(저장 버튼 없음) — 카드 설명에 그 사실을 적고, 저장이 끝나면 그 줄에
 * "{time} 저장됨" 을 role=status 로 남긴다(2026-12-07: 저장 중 문구만 있고 끝난 뒤 표시가 없었다).
 * 다음 저장을 시작하면 저장 중 문구로 바뀌고, 실패하면 "저장됨" 없이 사유만 남는다. 개인·관리자 전역 모두 같다.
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
const SAVED_SUFFIX = messages.settings.savedAt.replace('{time}', '');
const slots = [
  { id: 'code', group: 'quality', kind: 'text', roles: ['review'], capabilities: ['text.code'], paramKeys: [], available: true },
];
const local = { modelId: 'local-llm:fixture-chat', name: 'fixture-chat', provider: 'local-llm' };
const other = { modelId: 'local-llm:fixture-other', name: 'fixture-other', provider: 'local-llm' };

/** putResult: 슬롯 PUT 응답을 테스트가 정한다(요청 때 읽으므로 도중에 바꿀 수 있다) */
async function mount(scope: 'user' | 'global', server: { putResult: () => Promise<Response> | Response }) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/settings' });
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  const originalFetch = globalThis.fetch;
  const base = scope === 'global' ? '/api/admin/model-assignments' : '/api/users/me/model-assignments';
  const assignments: Array<{ slot: string; fullId: string; params: Record<string, string>; updatedAt: string }> = [];
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname === '/api/models') return Response.json({ success: true, data: { defaultModel: '', models: [local, other] } });
    if (url.pathname === base && (!init?.method || init.method === 'GET')) {
      return Response.json({ success: true, data: {
        slots, assignments,
        effective: [{ slot: 'code', fullId: assignments[0]?.fullId ?? local.modelId, source: assignments.length ? scope : 'default' }],
      } });
    }
    if (url.pathname === `${base}/code` && init?.method === 'PUT') {
      const res = await server.putResult();
      if (res.ok) {
        const { model } = JSON.parse(String(init.body)) as { model: string };
        assignments.splice(0, assignments.length, { slot: 'code', fullId: model, params: {}, updatedAt: '2026-12-07T00:00:00.000Z' });
      }
      return res;
    }
    return Response.json({ success: true, data: {} });
  };
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const root = createRoot(document.getElementById('root')!);
  const flush = async () => { for (let i = 0; i < 20; i++) await act(async () => { await new Promise((r) => setTimeout(r, 0)); }); };
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <NextIntlClientProvider locale="ko" messages={messages} timeZone="Asia/Seoul"><ModelAssignmentsSection scope={scope} /></NextIntlClientProvider>
      </QueryClientProvider>,
    );
  });
  await flush();
  const select = () => document.querySelector(`select[aria-label="${k.slots.code.title}"]`) as HTMLSelectElement;
  return {
    flush,
    select,
    row: () => select().closest('.rounded-lg.border.p-3') as HTMLElement,
    choose: async (value: string) => {
      await act(async () => {
        const el = select();
        Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, 'value')!.set!.call(el, value);
        el.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
      });
    },
    cleanup: async () => {
      await act(async () => root.unmount());
      queryClient.clear();
      globalThis.fetch = originalFetch;
      dom.window.close();
    },
  };
}

for (const scope of ['user', 'global'] as const) {
  test(`${scope}: 카드 설명에 "고르면 바로 저장" 안내가 있다`, async () => {
    const m = await mount(scope, { putResult: () => Response.json({ success: true, data: {} }) });
    try {
      assert.ok(document.body.textContent!.includes(k.autoSaveNote));
    } finally {
      await m.cleanup();
    }
  });

  test(`${scope}: 저장이 끝나면 그 줄에 "저장됨" — 다음 저장 중엔 저장 중 문구, 실패하면 사유만 남는다`, async () => {
    const server: { putResult: () => Promise<Response> | Response } = { putResult: () => Response.json({ success: true, data: {} }) };
    const m = await mount(scope, server);
    try {
      assert.ok(m.row().querySelector('[role="status"]') === null, '저장하기 전엔 표시가 없다');

      await m.choose(other.modelId);
      await m.flush();
      const saved = m.row().querySelector('[role="status"]');
      assert.ok(saved?.textContent?.includes(SAVED_SUFFIX), '저장한 줄에 "저장됨 · 시각"');
      assert.equal(m.select().value, other.modelId);

      let release: (r: Response) => void = () => {};
      server.putResult = () => new Promise<Response>((r) => { release = r; });
      try {
        await m.choose(local.modelId);
        const status = m.row().querySelector('[role="status"]');
        assert.equal(status?.textContent, k.saving, '저장 중엔 "저장됨" 대신 저장 중 문구');
        assert.ok(status === saved, '같은 상태 요소의 문구가 바뀐다(화면 읽기 프로그램이 새 문구를 읽는다)');

        await act(async () => release(Response.json({ success: false, error: { message: '저장 거부' } }, { status: 400 })));
        await m.flush();
      } finally {
        release(Response.json({ success: true, data: {} }));
      }
      assert.ok(m.row().querySelector('[role="status"]') === null, '실패하면 "저장됨" 을 지운다');
      assert.ok(m.row().querySelector('[role="alert"]')?.textContent?.includes('저장 거부'));
      assert.equal(m.select().value, other.modelId, '저장된 값으로 돌아간다');
    } finally {
      await m.cleanup();
    }
  });
}
