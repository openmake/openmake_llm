/**
 * 사이드바 시안 v2 다듬기(mockup-audit 묶음 3) — G8 묶음 이름 서체 · G7 단축키 키캡 · G18 메뉴 고정.
 *
 * - G8: 묶음 이름은 시안 `.x-gh` 처럼 본문 서체 · 500 · 행간 1.45 다. 요소가 h2 라 `app/globals.css` 의 층 밖 전역
 *   `h1–h4`(제목 서체 · --fw-heading · 제목 자간)가 utilities 층의 클래스를 이겨 라이트에서 Space Grotesk 600 으로 그려졌다.
 * - G7: 단축키는 글쇠마다 키캡 하나(시안 `X.kbd('⌘','⇧','O')`). 행의 글자는 이름 그대로다(키 글자는 ::after).
 * - G18: 메뉴는 고정하고 폴더 · 대화 목록만 스크롤한다(시안 `.x-side-actions` · `.x-side-scroll`). 목록 칸은 메뉴를 담은
 *   nav 의 자식이고 최소 높이가 있어, 낮은 화면에서는 nav 가 스크롤돼 메뉴도 닿는다(브라우저 실측은 보고서).
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { Sidebar } from '../../apps/web/components/sidebar';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';
import { mount, ok, type Routes } from './install-harness';

const NOW = new Date().toISOString();
const A = { id: 's-a', title: '분기 보고서 초안', updatedAt: NOW, createdAt: NOW, folderId: null };
const FOLDERS = [{ id: 'f-work', name: '업무', position: 0, sessionCount: 0, createdAt: NOW, updatedAt: NOW }];

const routes: Routes = {
  'GET /api/addons': () => ok({ addons: [] }),
  'GET /api/chat/conversations': () => ok({ sessions: [A] }),
  'GET /api/chat/folders': () => ok({ folders: FOLDERS }),
  'GET /api/agent-tasks': () => ok({ tasks: [] }),
  'GET /api/agent-tasks/approvals/pending': () => ok({ pending: [] }),
  'GET /api/users/me/agents/pending': () => ok({ total: 0 }),
  'GET /api/usage/quota': () => ok({ quota: null }),
};

async function view(size: 'desktop' | 'drawer' = 'desktop') {
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  const store = useAppStore.getState();
  store.clearChat();
  store.setAuth({ currentUser: { id: 'u1', email: 'name@example.com', name: '관리자', role: 'admin' }, isGuestMode: false });
  const v = await mount(
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value="/">
        <QueryClientProvider client={client}><Sidebar size={size} /></QueryClientProvider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>,
    routes,
  );
  await v.until(() => !!v.byText('aside h2', ko.sidebar.groups.today) && !!v.byText('aside h2', ko.sidebar.folders.heading), '목록');
  return { v, done: async () => { await v.cleanup(); client.clear(); } };
}

const classes = (el: Element) => (el.getAttribute('class') ?? '').split(/\s+/);

test('G8 묶음 이름 — 본문 서체 · 500 · 자간 0 을 전역 h1–h4 보다 앞세우고(!), 행간은 1.45', async () => {
  const { v, done } = await view();
  try {
    for (const name of [ko.sidebar.groups.today, ko.sidebar.folders.heading]) {
      const heading = v.byText<HTMLHeadingElement>('aside h2', name)!;
      const cls = classes(heading);
      for (const want of ['font-sans!', 'font-medium!', 'tracking-normal!', 'leading-[1.45]', 'text-xs', 'text-muted']) {
        assert.ok(cls.includes(want), `${name}: ${want} — ${heading.className}`);
      }
    }
  } finally {
    await done();
  }
});
