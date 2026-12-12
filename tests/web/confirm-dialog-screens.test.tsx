/**
 * 실제 화면의 확인 — 브라우저 확인창 대신 앱 확인 대화상자(ConfirmHost)가 묻고, 취소하면 요청을 보내지 않고 확인하면 보낸다.
 * 본체: 사이드바의 대화 삭제. add-on: 스킬 초안 거부(skill-runtime).
 * 확인 단추 글자는 누른 단추(메뉴 항목)의 글자, 지우기·거부는 위험 색이다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { SkillDrafts } from '../../apps/web/addons/skill-runtime/components/skill-drafts';
import { ConfirmHost } from '../../apps/web/components/confirm-host';
import { Sidebar } from '../../apps/web/components/sidebar';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';
import { answerConfirm } from './confirm-test-helpers';
import { mount, ok, type View } from './install-harness';
import { chooseRowMenuItem, findSidebarRow } from './sidebar-test-helpers';

const NOW = new Date().toISOString();
const SAVED = { id: 'saved', title: '분기 보고서 초안', updatedAt: NOW, createdAt: NOW, messageCount: 2 };

/** 그 요청을 보낸 횟수 — 게스트의 대화 요청은 뒤에 익명 세션 쿼리가 붙으므로 경로만 본다 */
const sent = (v: View, method: string, path: string) => v.calls.filter((c) => c.method === method && c.path.split('?')[0] === path).length;

test('본체 — 사이드바 대화 삭제: 취소하면 DELETE 를 보내지 않고, 확인하면 보낸다', async () => {
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  const store = useAppStore.getState();
  store.clearChat();
  store.setCurrentSessionId(SAVED.id);
  const v = await mount(
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value="/">
        <QueryClientProvider client={client}><Sidebar /><ConfirmHost /></QueryClientProvider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>,
    {
      'GET /api/addons': () => ok({ addons: [] }),
      'GET /api/chat/conversations': () => ok({ sessions: [SAVED] }),
      'GET /api/agent-tasks': () => ok({ tasks: [] }),
      'DELETE /api/chat/sessions/saved': () => ok({ deleted: true }),
    },
  );
  try {
    await v.until(() => !!findSidebarRow(v, SAVED.title), '목록');
    await chooseRowMenuItem(v, SAVED.title, ko.sidebar.rowMenu.delete);
    const shown = await answerConfirm(v.window, false);
    assert.deepEqual(shown, {
      message: ko.sidebar.deleteConfirm.replace('{title}', SAVED.title),
      title: null,
      confirmLabel: ko.sidebar.deleteChat,
      cancelLabel: ko.confirmDialog.cancel,
      tone: 'danger',
    });
    await v.settle(20);
    assert.equal(sent(v, 'DELETE', '/api/chat/sessions/saved'), 0, '취소하면 보내지 않는다');
    assert.equal(useAppStore.getState().currentSessionId, SAVED.id, '지금 대화도 그대로');

    await chooseRowMenuItem(v, SAVED.title, ko.sidebar.rowMenu.delete);
    await answerConfirm(v.window, true);
    await v.until(() => sent(v, 'DELETE', '/api/chat/sessions/saved') === 1, 'DELETE');
    await v.until(() => useAppStore.getState().currentSessionId === null, '지운 대화를 비운다');
    assert.deepEqual(v.intlErrors, []);
  } finally {
    await v.cleanup();
  }
});

test('add-on — 스킬 초안 거부: 취소하면 보내지 않고, 확인하면 거부를 보낸다', async () => {
  const d = ko.skillLibrary.draft;
  const v = await mount(<><SkillDrafts /><ConfirmHost /></>, {
    'GET /api/agents/skills/drafts?target=user': () => ok({ drafts: [{ id: 'sk1', name: 'review', description: '코드 리뷰', category: 'general' }] }),
    'POST /api/agents/skills/sk1/reject': () => ok({}),
  });
  try {
    await v.until(() => v.text().includes('review'), '초안 목록');
    await v.click(v.button(d.reject));
    const shown = await answerConfirm(v.window, false);
    assert.deepEqual([shown.message, shown.confirmLabel, shown.tone], [d.rejectConfirm, d.reject, 'danger']);
    await v.settle(20);
    assert.equal(sent(v, 'POST', '/api/agents/skills/sk1/reject'), 0, '취소하면 보내지 않는다');

    await v.click(v.button(d.reject));
    await answerConfirm(v.window, true);
    await v.until(() => sent(v, 'POST', '/api/agents/skills/sk1/reject') === 1, '거부 요청');
    assert.deepEqual(v.intlErrors, []);
  } finally {
    await v.cleanup();
  }
});
