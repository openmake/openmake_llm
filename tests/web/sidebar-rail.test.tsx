/**
 * 접힌 사이드바 레일(시안 v2 `.x-side.rail` 60px) — 접기 단추·⌘\ 로 접고 펴고, 새로 고쳐도 접힌 채로 연다(openmake-prefs).
 * 레일에도 새 대화·검색·메뉴(승인 대기 수·관리자)·add-on 구역·대화 기록·테마·계정이 아이콘으로 남는다.
 */
import './dom-with-storage';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { Sidebar } from '../../apps/web/components/sidebar';
import { CommandPalette } from '../../apps/web/components/command-palette';
import { ToastHost } from '../../apps/web/components/toast-host';
import { notify } from '../../apps/web/lib/toast';
import { useAppStore } from '../../apps/web/lib/store';
import { isMacPlatform } from '../../apps/web/lib/keyboard-shortcuts';
import { WEB_ADDONS } from '../../apps/web/addons/registry';
import ko from '../../apps/web/messages/ko.json';
import { prefsStorage } from './dom-with-storage';
import { mount, ok, type View } from './install-harness';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { act } from 'react';

const MOD = isMacPlatform() ? { metaKey: true } : { ctrlKey: true };
const PENDING = [{ approvalId: 'a1' }, { approvalId: 'a2' }, { approvalId: 'a3' }];

const routes = {
  // add-on 은 전부 켜짐 — 레일 항목을 내는 add-on 구역(sidebarSections[].rail)까지 보이게
  'GET /api/addons': () => ok({ addons: WEB_ADDONS.map((a) => ({ id: a.id, enabled: true })) }),
  'GET /api/chat/conversations': () => ok({ sessions: [] }),
  'GET /api/chat/folders': () => ok({ folders: [] }),
  'GET /api/agent-tasks': () => ok({ tasks: [] }),
  'GET /api/agent-tasks/approvals/pending': () => ok({ pending: PENDING }),
  'GET /api/users/me/agents/pending': () => ok({ total: 0 }),
  'GET /api/usage/quota': () => ok({ quota: null }),
};

function reset() {
  prefsStorage.clear();
  useAppStore.setState({ sidebarCollapsed: false, commandPaletteOpen: false });
  prefsStorage.clear();
}

async function view({ role = 'admin', size = 'desktop', palette = false, toasts = false }: { role?: string; size?: 'desktop' | 'drawer'; palette?: boolean; toasts?: boolean } = {}) {
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  useAppStore.getState().setAuth({ currentUser: { id: 'u1', email: 'u1@example.com', name: '유저', role }, isGuestMode: false });
  return mount(
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value="/approvals">
        <QueryClientProvider client={client}>
          <Sidebar size={size} />
          {palette && <CommandPalette />}
          {toasts && <ToastHost />}
        </QueryClientProvider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>,
    routes,
  );
}

const aside = (v: View) => v.window.document.querySelector<HTMLElement>('aside')!;
const isRail = (v: View) => aside(v).className.includes('w-[60px]');
const labeled = (v: View, label: string) => aside(v).querySelector<HTMLElement>(`[aria-label="${label}"]`);
const saved = () => JSON.parse(prefsStorage.getItem('openmake-prefs') ?? '{}').state?.sidebarCollapsed;

test('접기 단추 → 60px 레일, 그 상태가 openmake-prefs 에 남는다 — 펼치기 단추로 되돌린다', async () => {
  reset();
  const v = await view();
  try {
    await v.until(() => !!labeled(v, ko.sidebarRail.collapse), '접기 단추');
    assert.equal(isRail(v), false);
    const collapse = labeled(v, ko.sidebarRail.collapse)!;
    assert.equal(collapse.getAttribute('aria-expanded'), 'true');
    assert.equal(collapse.getAttribute('aria-keyshortcuts'), isMacPlatform() ? 'Meta+\\' : 'Control+\\');
    await v.click(collapse);
    assert.equal(isRail(v), true);
    assert.equal(saved(), true, '새로 고쳐도 남도록 저장');

    const expand = labeled(v, ko.sidebarRail.expand)!;
    assert.equal(expand.getAttribute('aria-expanded'), 'false');
    await v.click(expand);
    assert.equal(isRail(v), false);
    assert.equal(saved(), false);
  } finally {
    await v.cleanup();
  }
});

test('새로 고침 — 저장된 접힘으로 시작한다', async () => {
  reset();
  prefsStorage.setItem('openmake-prefs', JSON.stringify({ state: { sidebarCollapsed: true }, version: 0 }));
  await useAppStore.persist.rehydrate();
  assert.equal(useAppStore.getState().sidebarCollapsed, true);
  const v = await view();
  try {
    assert.equal(isRail(v), true);
  } finally {
    await v.cleanup();
  }
});

test('레일 — 메뉴·승인 대기 수·관리자·add-on 구역·대화 기록·테마·계정이 아이콘 단추로 남는다(이름은 aria-label)', async () => {
  reset();
  useAppStore.setState({ sidebarCollapsed: true });
  const v = await view();
  try {
    const approvals = `${ko.nav.items.approvals} · 3`;
    await v.until(() => !!labeled(v, approvals), '승인 대기 수');
    const link = labeled(v, approvals)!;
    assert.equal(link.tagName, 'A');
    assert.equal(link.getAttribute('href'), '/approvals');
    assert.equal(link.getAttribute('aria-current'), 'page', '지금 화면');
    assert.equal(link.textContent, '3', '아이콘 모서리의 수');
    assert.equal(link.querySelector('span[aria-hidden]')?.textContent, '3', '수는 이름에 이미 있어 읽지 않는다');

    for (const [label, href] of [
      [ko.sidebar.newChat, '/'],
      [ko.nav.items.agentTasks, '/agent-tasks'],
      [ko.nav.items.customAgents, '/custom-agents'],
      [ko.nav.items.extensions, '/extensions'],
      [ko.nav.items.artifacts, '/artifacts'],
      [ko.nav.items.admin, '/admin'],
      [ko.knowledge.sectionTitle, '/knowledge'],
      [ko.sidebarRail.history, '/history'],
    ] as const) {
      assert.equal(labeled(v, label)?.getAttribute('href'), href, label);
    }
    const search = labeled(v, ko.sidebarRail.search)!;
    assert.equal(search.tagName, 'BUTTON');
    assert.equal(search.getAttribute('aria-haspopup'), 'dialog');
    assert.ok(labeled(v, ko.sidebar.themeToggle), '테마');
    const account = labeled(v, ko.sidebar.accountMenu)!;
    assert.equal(account.getAttribute('title'), '유저 · admin', '접힌 계정은 이름·역할을 title 로');
    assert.ok(labeled(v, ko.sidebarRail.activity), '지금 하는 일');
    // 레일에서는 글자 줄(최근 대화·사용량)을 그리지 않는다
    assert.equal(aside(v).querySelector('h2'), null);
    // 로고 — 캐릭터 Mark(svg, 이름 "OpenMake")만 남기고 옆 글자는 윗줄의 `[&>a>span:last-child]:hidden` 으로 숨긴다
    const logo = aside(v).querySelector<HTMLAnchorElement>('a svg[role="img"][aria-label="OpenMake"]')!.closest('a')!;
    assert.match(logo.parentElement!.className, /\[&>a>span:last-child\]:hidden/);
    assert.equal(logo.firstElementChild?.tagName.toLowerCase(), 'svg');
    assert.equal(logo.lastElementChild?.tagName, 'SPAN');
    assert.equal(logo.lastElementChild?.textContent, 'OpenMake', '숨기는 것은 글자 span');

    // 검색 단추는 팔레트를 연다
    await v.click(search);
    assert.equal(useAppStore.getState().commandPaletteOpen, true);
    // "지금 하는 일" 은 사이드바를 펼쳐 그 목록을 보인다
    await v.click(labeled(v, ko.sidebarRail.activity)!);
    assert.equal(isRail(v), false);
    assert.ok(
      [...aside(v).querySelectorAll('button[aria-expanded]')].some((b) => b.textContent?.includes(ko.activity.title)),
      '펼친 사이드바의 지금 하는 일',
    );
    assert.deepEqual(v.intlErrors, []);
  } finally {
    await v.cleanup();
  }
});

test('일반 사용자의 레일에는 관리자 항목이 없다', async () => {
  reset();
  useAppStore.setState({ sidebarCollapsed: true });
  const v = await view({ role: 'user' });
  try {
    await v.until(() => !!labeled(v, ko.nav.items.agentTasks), '레일');
    assert.equal(labeled(v, ko.nav.items.admin), null);
  } finally {
    await v.cleanup();
  }
});

test('⌘\\ / Ctrl+\\ 로 접고 편다', async () => {
  reset();
  const v = await view({ palette: true });
  try {
    await v.until(() => !!labeled(v, ko.sidebarRail.collapse), '사이드바');
    await v.press(v.window.document.body, '\\', { code: 'Backslash', ...MOD });
    assert.equal(isRail(v), true);
    assert.equal(saved(), true);
    await v.press(v.window.document.body, '\\', { code: 'Backslash', ...MOD });
    assert.equal(isRail(v), false);
  } finally {
    await v.cleanup();
  }
});

test('모바일 드로어는 접힘과 상관없이 늘 펼친다', async () => {
  reset();
  useAppStore.setState({ sidebarCollapsed: true });
  const v = await view({ size: 'drawer' });
  try {
    await v.until(() => !!v.byText('aside button', ko.sidebarRail.search), '검색 행');
    assert.equal(isRail(v), false);
    assert.equal(labeled(v, ko.sidebarRail.collapse), null, '드로어에는 접기 단추가 없다');
  } finally {
    await v.cleanup();
  }
});

/** globals.css 전역 `:focus-visible:not(:where(…))` 의 제외 목록 — 여기 걸리는 요소는 제 포커스 표시를 그린다 */
function ownFocusSelector(): string {
  const css = readFileSync(join(process.cwd(), 'apps/web/app/globals.css'), 'utf8');
  const start = css.indexOf('\n:focus-visible:not(');
  assert.ok(start >= 0, '전역 포커스 링 규칙');
  const open = css.indexOf(':where(', start) + ':where('.length;
  let depth = 1;
  let i = open;
  for (; depth > 0; i++) depth += css[i] === '(' ? 1 : css[i] === ')' ? -1 : 0;
  return css.slice(open, i - 1).replace(/\s+/g, ' ').trim();
}

test('전역 포커스 링과 겹치지 않는다 — 레일·팔레트·토스트의 포커스 가능한 요소는 모두 제 표시가 있어 전역 링에서 빠진다', async () => {
  reset();
  useAppStore.setState({ sidebarCollapsed: true });
  const v = await view({ palette: true, toasts: true });
  try {
    const own = ownFocusSelector();
    await v.until(() => !!labeled(v, `${ko.nav.items.approvals} · 3`), '레일');
    await v.click(labeled(v, ko.sidebarRail.search)!);
    const doc = v.window.document;
    await v.until(() => !!doc.querySelector('[role="dialog"][aria-modal="true"]'), '팔레트');
    await act(async () => notify({ tone: 'success', message: '옮겼어요', action: { label: ko.toast.undo, onAction() {} } }));
    await v.until(() => !!doc.querySelector('[data-toast-tone]'), '토스트');
    const focusable = 'a[href], button, input, select, textarea, [tabindex], [role="combobox"]';
    const checked = [
      ...aside(v).querySelectorAll<HTMLElement>(focusable),
      ...doc.querySelectorAll<HTMLElement>(`[role="dialog"][aria-modal="true"], [role="dialog"][aria-modal="true"] :is(${focusable})`),
      ...[...doc.querySelectorAll<HTMLButtonElement>('button')].filter((b) => b.textContent === ko.toast.undo),
    ];
    assert.ok(checked.length > 10, `살핀 요소 ${checked.length}개`);
    const plain = checked.filter((el) => !el.matches(own)).map((el) => el.getAttribute('aria-label') ?? el.outerHTML.slice(0, 80));
    assert.deepEqual(plain, [], '전역 링을 함께 받는 요소(링이 둘)');
  } finally {
    await v.cleanup();
  }
});
