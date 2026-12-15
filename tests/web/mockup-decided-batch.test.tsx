/**
 * 시안 v2 재감사 4장 "넣기" 묶음(mockup-decided-batch) — 다른 시험 파일에 자리가 없는 항목을 여기서 본다.
 *  - N4  390 드로어는 대화 묶음이 폴더 · 프로젝트보다 위(데스크톱 사이드바는 그대로)
 *  - AR1 출처 · 아티팩트 패널을 열면 데스크톱 사이드바를 레일로 접고, 닫으면 되돌리며, 다시 편 선택은 기억한다
 *  - AR4 아티팩트 칩 썸네일 아이콘이 종류를 따른다
 *  - K2  대화 링크(`/?c=`)로 채팅 화면이 그 대화를 연다
 *  - K1  명령 팔레트의 폴더 결과가 기록 화면을 그 폴더로 거른다(historyFolderRequest)
 *  - H8  기록 행의 ⋯ 메뉴(정리 · 공유 · 삭제)
 *  - X5  확장 드로어의 정보 · 권한 행 · 단추 줄
 *  - X8  만들기 탭의 카드 입구 — 카드는 지금의 폼을 연다
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act, useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { MobileSidebar } from '../../apps/web/components/mobile-sidebar';
import { MobileMenuButton } from '../../apps/web/components/chat/mobile-chat-header';
import { Sidebar } from '../../apps/web/components/sidebar';
import { ToastHost } from '../../apps/web/components/toast-host';
import { ConfirmHost } from '../../apps/web/components/confirm-host';
import { ArtifactChip } from '../../apps/web/components/chat/artifact-chip';
import { ExtensionsWorkspace } from '../../apps/web/components/extensions/extensions-workspace';
import { ExtensionPermissionPanel } from '../../apps/web/addons/extension-curation/components/extension-permission-panel';
import HistoryPage from '../../apps/web/app/(workspace)/history/page';
import CustomAgentsPage from '../../apps/web/app/(workspace)/custom-agents/page';
import { PanelSidebarRail } from '../../apps/web/lib/panel-sidebar-rail';
import { OpenSessionFromLink, chatSessionHref } from '../../apps/web/lib/chat-session-link';
import { readExtensionLocation } from '../../apps/web/lib/extensions-workspace';
import { useAppStore, type Artifact } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';
import { mount, ok, type Routes, type View } from './install-harness';
import { exposeMenuGlobals, menuItems, menuOf } from './sidebar-test-helpers';
import { answerConfirm } from './confirm-test-helpers';

const NOW = new Date().toISOString();
const USER = { id: 'u1', email: 'name@example.com', name: '유저', role: 'user' as const };
const client = () => new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
const signIn = () => {
  const store = useAppStore.getState();
  store.clearChat();
  store.setAuth({ currentUser: USER, isGuestMode: false });
};
const precedes = (a: Node, b: Node) => !!(a.compareDocumentPosition(b) & 4 /* DOCUMENT_POSITION_FOLLOWING */);

// ── N4 ────────────────────────────────────────────────────────────────────────
const A = { id: 's-a', title: '분기 보고서 초안', updatedAt: NOW, createdAt: NOW, folderId: null };
const FOLDERS = [{ id: 'f-work', name: '업무', position: 0, sessionCount: 0, createdAt: NOW, updatedAt: NOW }];
const sidebarRoutes: Routes = {
  'GET /api/addons': () => ok({ addons: [] }),
  'GET /api/chat/conversations': () => ok({ sessions: [A] }),
  'GET /api/chat/folders': () => ok({ folders: FOLDERS }),
  'GET /api/agent-tasks': () => ok({ tasks: [] }),
  'GET /api/agent-tasks/approvals/pending': () => ok({ pending: [] }),
  'GET /api/users/me/agents/pending': () => ok({ total: 0 }),
  'GET /api/usage/quota': () => ok({ quota: null }),
  'GET /api/knowledge/spaces': () => ok({ spaces: [] }),
};
function Shell({ children, pathname = '/' }: { children: ReactNode; pathname?: string }) {
  const [c] = useState(client);
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  return (
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value={pathname}>
        <QueryClientProvider client={c}>{children}<ToastHost /><ConfirmHost /></QueryClientProvider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>
  );
}
/** 폴더 묶음(머리 "폴더")과 날짜 묶음(오늘 …) — 둘의 앞뒤를 본다 */
function sections(root: ParentNode) {
  const folders = [...root.querySelectorAll('section')].find((s) => s.querySelector('h2')?.textContent === ko.sidebar.folders.heading);
  const recent = root.querySelector('[data-recent-sessions]');
  assert.ok(folders && recent, '폴더 묶음 · 날짜 묶음');
  return { folders, recent };
}

test('N4 — 390 드로어는 대화 묶음이 폴더보다 위, 데스크톱 사이드바는 폴더가 위 그대로', async () => {
  signIn();
  // 채팅(`/`)은 하단 탭바가 없어 머리줄 ☰ 로 드로어를 연다
  const drawer = await mount(<Shell><MobileMenuButton /><MobileSidebar /></Shell>, sidebarRoutes);
  try {
    await drawer.click(drawer.window.document.querySelector(`button[aria-label="${ko.mobileNav.openMenu}"]`)!);
    await drawer.until(() => !!drawer.window.document.querySelector('[role="dialog"] [data-recent-sessions] li'), '드로어의 대화 목록');
    const dialog = drawer.window.document.querySelector('[role="dialog"]')!;
    await drawer.until(() => [...dialog.querySelectorAll('h2')].some((h) => h.textContent === ko.sidebar.folders.heading), '드로어의 폴더 묶음');
    const { folders, recent } = sections(dialog);
    assert.ok(precedes(recent, folders), '드로어: 날짜 묶음 → 폴더');
    assert.ok(recent.textContent!.includes(A.title), '드로어 첫 묶음에 대화가 보인다');
  } finally { await drawer.cleanup(); }

  signIn();
  const desktop = await mount(<Shell><Sidebar /></Shell>, sidebarRoutes);
  try {
    await desktop.until(() => !!desktop.window.document.querySelector('[data-recent-sessions] li'), '사이드바 대화 목록');
    const { folders, recent } = sections(desktop.window.document);
    assert.ok(precedes(folders, recent), '데스크톱: 폴더 → 날짜 묶음(그대로)');
  } finally { await desktop.cleanup(); }
});

// ── AR1 ───────────────────────────────────────────────────────────────────────
const page: Artifact = { id: 'page', kind: 'html', title: '대시보드', lang: 'html', content: '<p>x</p>', streaming: false };
const media = (wide: boolean) => (w: Window) => {
  (w as unknown as { matchMedia: unknown }).matchMedia = (query: string) => ({
    matches: wide, media: query, addEventListener() {}, removeEventListener() {}, addListener() {}, removeListener() {},
  });
};
const setStore = (patch: Partial<ReturnType<typeof useAppStore.getState>>) => act(async () => { useAppStore.setState(patch); });
const sidebar = () => {
  const s = useAppStore.getState();
  return { collapsed: s.sidebarCollapsed, railed: s.sidebarRailedByPanel, kept: s.sidebarKeptWithPanel };
};

test('AR1 — 패널을 열면 사이드바를 레일로 접고 닫으면 되돌린다 · 패널이 열린 채 다시 펴면 기억한다', async () => {
  useAppStore.setState({ sidebarCollapsed: false, sidebarKeptWithPanel: false, sidebarRailedByPanel: false, artifacts: [], artifactPanelOpen: false });
  const v = await mount(<PanelSidebarRail />, {}, { beforeRender: media(true) });
  try {
    await setStore({ artifacts: [page], activeArtifactId: 'page', artifactPanelOpen: true });
    assert.deepEqual(sidebar(), { collapsed: true, railed: true, kept: false }, '열면 레일');
    await setStore({ artifactPanelOpen: false });
    assert.deepEqual(sidebar(), { collapsed: false, railed: false, kept: false }, '닫으면 되돌린다');

    await setStore({ artifactPanelOpen: true });
    assert.equal(sidebar().collapsed, true);
    await act(async () => { useAppStore.getState().toggleSidebarCollapsed(); });
    assert.deepEqual(sidebar(), { collapsed: false, railed: false, kept: true }, '패널이 열린 채 다시 펴면 기억');
    await setStore({ artifactPanelOpen: false });
    await setStore({ artifactPanelOpen: true });
    assert.equal(sidebar().collapsed, false, '기억한 뒤로는 패널을 열어도 접지 않는다');

    // 다시 접으면 기억을 지운다 — 다음 패널부터 다시 레일
    await act(async () => { useAppStore.getState().toggleSidebarCollapsed(); });
    assert.equal(sidebar().kept, false);
  } finally { await v.cleanup(); }
});

test('AR1 — 사용자가 이미 접어 둔 사이드바는 닫아도 펴지 않고, 좁은 화면(드로어)은 건드리지 않는다', async () => {
  useAppStore.setState({ sidebarCollapsed: true, sidebarKeptWithPanel: false, sidebarRailedByPanel: false, artifacts: [page], artifactPanelOpen: false });
  const wide = await mount(<PanelSidebarRail />, {}, { beforeRender: media(true) });
  try {
    await setStore({ artifactPanelOpen: true });
    await setStore({ artifactPanelOpen: false });
    assert.deepEqual(sidebar(), { collapsed: true, railed: false, kept: false }, '접어 둔 것은 그대로');
  } finally { await wide.cleanup(); }

  useAppStore.setState({ sidebarCollapsed: false, artifactPanelOpen: false });
  const narrow = await mount(<PanelSidebarRail />, {}, { beforeRender: media(false) });
  try {
    await setStore({ artifactPanelOpen: true });
    assert.deepEqual(sidebar(), { collapsed: false, railed: false, kept: false }, '좁은 화면은 그대로');
  } finally { await narrow.cleanup(); }
});

// ── AR4 ───────────────────────────────────────────────────────────────────────
test('AR4 — 아티팩트 칩 썸네일 아이콘이 종류를 따른다(모르는 종류는 코드)', async () => {
  const kinds: [string, string][] = [['html', 'html'], ['react', 'react'], ['chart', 'chart'], ['csv', 'table'], ['markdown', 'document'], ['svg', 'image'], ['mermaid', 'diagram'], ['code', 'code']];
  useAppStore.setState({ artifacts: kinds.map(([kind]) => ({ ...page, id: kind, kind })), artifactPanelOpen: false });
  const v = await mount(<>{kinds.map(([kind]) => <ArtifactChip key={kind} id={kind} />)}</>);
  try {
    const icons = [...v.window.document.querySelectorAll('[data-kind-icon]')].map((el) => el.getAttribute('data-kind-icon'));
    assert.deepEqual(icons, kinds.map(([, icon]) => icon));
  } finally { await v.cleanup(); }
});

// ── K2 ────────────────────────────────────────────────────────────────────────
test('K2 — 대화 링크(/?c=)로 열면 그 대화를 불러오고 주소에서 c 를 지운다', async () => {
  assert.equal(chatSessionHref('s 1'), '/?c=s%201');
  signIn();
  const v = await mount(<Shell><OpenSessionFromLink /></Shell>, {
    'GET /api/chat/sessions/s-a/messages': () => ok({ messages: [{ id: 1, role: 'user', content: '질문' }] }),
  }, { url: 'http://localhost/?c=s-a&keep=1' });
  try {
    await v.until(() => v.calls.some((c) => c.path.startsWith('/api/chat/sessions/s-a/messages')), '그 대화를 읽는다');
    await v.until(() => useAppStore.getState().currentSessionId === 's-a', '대화가 열린다');
    assert.equal(v.window.location.search, '?keep=1', 'c 만 지운다');
  } finally { await v.cleanup(); }
});

// ── H8 · K1 ───────────────────────────────────────────────────────────────────
const SAVED = { id: 'saved', title: '방금 답한 대화', updatedAt: NOW, createdAt: NOW, messageCount: 2 };
const historyRoutes: Routes = {
  'GET /api/addons': () => ok({ addons: [] }),
  'GET /api/chat/conversations': () => ok({ sessions: [SAVED] }),
  'GET /api/chat/folders': () => ok({ folders: FOLDERS }),
  'GET /api/agent-tasks': () => ok({ tasks: [] }),
};

test('H8 — 기록 행은 ⋯ 메뉴 하나(정리 · 공유 · 삭제), 공유는 대화 공유 창을 연다', async () => {
  signIn();
  const v = await mount(<Shell pathname="/history"><HistoryPage /></Shell>, historyRoutes);
  try {
    exposeMenuGlobals(v);
    await v.until(() => !!v.window.document.querySelector('button[data-history-row-menu]'), '행 메뉴');
    const trigger = v.window.document.querySelector<HTMLButtonElement>('button[data-history-row-menu]')!;
    assert.equal(trigger.getAttribute('aria-label'), ko.sidebar.rowMenu.label.replace('{title}', SAVED.title));
    assert.ok(trigger.className.includes('pointer-coarse:h-11'), '터치 44');
    await v.click(trigger);
    await v.until(() => trigger.getAttribute('aria-expanded') === 'true', '메뉴 열림');
    const labels = menuItems(menuOf(v, trigger)).map((el) => el.textContent?.trim());
    assert.deepEqual(labels, [ko.history.folders.organizeTitle, ko.sidebar.rowMenu.pin, ko.conversationShare.button, ko.sidebar.rowMenu.delete]);
    await v.click(menuItems(menuOf(v, trigger))[2]);
    await v.until(() => !!v.window.document.querySelector('[role="dialog"]')?.textContent?.includes(ko.conversationShare.title), '공유 창');
  } finally { await v.cleanup(); }
});

test('K1 — 팔레트가 맡긴 폴더 요청으로 기록 화면이 그 폴더만 거르고 요청을 비운다', async () => {
  signIn();
  useAppStore.getState().requestHistoryFolder('f-work');
  const v = await mount(<Shell pathname="/history"><HistoryPage /></Shell>, historyRoutes);
  try {
    await v.until(() => v.calls.some((c) => c.path.startsWith('/api/chat/conversations') && c.path.includes('folderId=f-work')), '폴더로 거른 목록');
    assert.equal(useAppStore.getState().historyFolderRequest, null);
  } finally { await v.cleanup(); }
});

// ── X5 · X8 ───────────────────────────────────────────────────────────────────
function Workspace({ path, children }: { path: string; children?: ReactNode }) {
  const [target, navigate] = useState(path);
  const [c] = useState(client);
  const router = { push: navigate, replace: navigate, refresh() {}, back() {}, forward() {}, prefetch() {} };
  const location = new URL(target, 'http://localhost');
  return (
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value={location.pathname}>
        <SearchParamsContext.Provider value={location.searchParams as never}>
          <QueryClientProvider client={c}>
            {children ?? <ExtensionsWorkspace {...readExtensionLocation(Object.fromEntries(location.searchParams))} />}
            <ConfirmHost />
          </QueryClientProvider>
        </SearchParamsContext.Provider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>
  );
}
const EXT = {
  id: 'e1', name: 'design-utilities', version: '1.0.0', description: 'Design helpers.',
  source_url: 'https://github.com/example/design-utilities', source_ref: 'abcdef0', visibility: 'private',
  permission_state: 'review_required', permissions_requested: ['network:internet', 'database:addon'], permissions_granted: ['network:internet'],
  manifest: {}, created_at: '2024-06-15T12:00:00.000Z',
};
const extRoutes: Routes = {
  'GET /api/addons': () => ok({ addons: [{ id: 'extension-curation', enabled: true }, { id: 'skill-runtime', enabled: true }] }),
  'GET /api/users/me/extensions': () => ok({ extensions: [EXT] }),
  'GET /api/users/me/extensions/e1': () => ok({ components: { skills: [], mcpServers: [] } }),
  'DELETE /api/users/me/extensions/e1': () => ok({}),
  'GET /api/agents/skills': () => ok({ skills: [], total: 0, limit: 50, offset: 0 }),
  'GET /api/agents/skills/user-assigned': () => ok([]),
  'GET /api/marketplace/publish/candidates': () => ok({ skills: [], agents: [], mcpServers: [] }),
};
const drawerOf = (v: View) => v.window.document.querySelector<HTMLElement>('[data-testid="ext-drawer-info"]')?.closest<HTMLElement>('dialog, [role="dialog"]') ?? null;

test('X5 — 확장 드로어: 정보(출처 · 설치한 날 · 공개 범위) · 권한 행(승인됨 · 막힘) · 아래 단추 줄의 제거', async () => {
  useAppStore.getState().setAuth({ currentUser: USER, isGuestMode: false });
  useAppStore.setState({ authResolved: true });
  const v = await mount(<Workspace path="/extensions?type=plugin&item=e1" />, extRoutes);
  try {
    await v.until(() => !!drawerOf(v), '드로어');
    const drawer = drawerOf(v)!;
    const info = drawer.querySelector('[data-testid="ext-drawer-info"]')!;
    const kv = [...info.querySelectorAll('dt')].map((dt) => [dt.textContent, dt.nextElementSibling?.textContent]);
    assert.deepEqual(kv.map(([k]) => k), [ko.extensions.info.source, ko.extensions.info.installedAt, ko.extensions.info.visibility]);
    assert.equal(kv[1][1], '2024년 6월 15일');
    assert.match(kv[0][1] ?? '', /example\/design-utilities/);
    const rows = [...drawer.querySelectorAll('[data-testid="ext-permission-rows"] li[data-permission]')];
    assert.deepEqual(rows.map((li) => li.getAttribute('data-permission')), ['network:internet', 'database:addon']);
    assert.ok(rows[0].textContent!.includes(ko.extensions.permissions.rowGranted));
    assert.ok(rows[1].textContent!.includes(ko.extensions.permissions.rowBlocked));
    const actions = drawer.querySelector('[data-testid="ext-drawer-actions"]')!;
    const remove = [...actions.querySelectorAll('button')].find((b) => b.textContent?.trim() === ko.extensions.drawerRemove)!;
    assert.ok(remove, '제거 단추');
    await v.click(remove);
    await answerConfirm(v.window as never, true);
    await v.until(() => v.calls.some((c) => c.method === 'DELETE' && c.path === '/api/users/me/extensions/e1'), '제거 요청');
    await v.until(() => !drawerOf(v), '드로어 닫힘');
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('X8 — 만들기 탭은 카드 입구(스킬 · 플러그인 게시 · 커스텀 에이전트) + 주소로 가져오기, 카드는 지금의 폼을 연다', async () => {
  useAppStore.getState().setAuth({ currentUser: USER, isGuestMode: false });
  useAppStore.setState({ authResolved: true });
  const v = await mount(<Workspace path="/extensions?view=create" />, extRoutes);
  try {
    await v.until(() => !!v.window.document.querySelector('[data-create-entry]'), '카드 입구');
    const doc = v.window.document;
    const cards = [...doc.querySelectorAll('[data-create-card]')];
    assert.deepEqual(cards.map((c) => c.getAttribute('data-create-card')), ['skill', 'plugin', 'agent']);
    const hrefs = cards.map((c) => c.querySelector('a')!.getAttribute('href'));
    assert.deepEqual(hrefs, ['/extensions?view=create&type=skill', '/extensions?view=create&type=plugin', '/custom-agents?create=1']);
    for (const card of cards) {
      const link = card.querySelector('a')!;
      assert.equal(link.getAttribute('aria-label'), ko.extensionWorkspace.createEntry.openAria.replace('{name}', card.querySelector('h3')!.textContent!));
      assert.ok(link.className.includes('pointer-coarse:h-11'), '터치 44');
    }
    // 카드 입구에서는 폼을 그리지 않는다(게시 후보 · 스킬 업로드는 카드 뒤)
    assert.ok(!v.text().includes(ko.marketplacePublish.title));
    const importRow = doc.querySelector('[data-create-import]')!;
    await v.click([...importRow.querySelectorAll('button')].find((b) => b.textContent?.trim() === ko.extensionWorkspace.createEntry.import.action)!);
    await v.until(() => !!doc.querySelector('[role="dialog"]'), '주소로 설치 창');
  } finally { await v.cleanup(); }

  const form = await mount(<Workspace path="/extensions?view=create&type=plugin" />, extRoutes);
  try {
    await form.until(() => form.text().includes(ko.marketplacePublish.title), '게시 폼');
    assert.ok(!form.window.document.querySelector('[data-create-entry]'), '폼에서는 카드 입구를 그리지 않는다');
    assert.equal(form.window.document.querySelector('[data-create-back]')?.getAttribute('href'), '/extensions?view=create');
  } finally { await form.cleanup(); }

  const agents = await mount(<Workspace path="/custom-agents?create=1"><CustomAgentsPage /></Workspace>, { 'GET /api/users/me/agents': () => ok({ agents: [] }), 'GET /api/models': () => ok({ models: [] }) });
  try {
    await agents.until(() => !!agents.window.document.querySelector('[role="dialog"]')?.textContent?.includes(ko.customAgents.createModalTitle), '에이전트 만들기 창');
  } finally { await agents.cleanup(); }
});

test('X5 — 권한 선언이 없는 예전 확장의 권한 행은 "기본 허용"(승인한 적이 없으니 승인됨이 아니다)', async () => {
  const v = await mount(<ExtensionPermissionPanel ext={{ ...EXT, permission_state: 'legacy_unreviewed', permissions_requested: ['network:internet'], permissions_granted: [] } as never} onUpdated={() => {}} />);
  try {
    const row = v.window.document.querySelector('li[data-permission="network:internet"]')!;
    assert.ok(row.textContent!.includes(ko.extensions.permissions.rowImplicit));
    assert.ok(!row.textContent!.includes(ko.extensions.permissions.rowGranted));
  } finally { await v.cleanup(); }
});
