/**
 * 명령 팔레트(⌘K / Ctrl+K) — 시안 v2 "대화 본문 · 폴더 · 명령 · 이동을 한 곳에서. 지금 서버 검색을 그대로 쓴다."
 * 사이드바의 검색 행과 단축키가 열고, 대화 검색은 새 API 없이 사이드바의 최근 대화 캐시와
 * 대화 기록 화면의 본문 검색(GET /api/chat/conversations?q=)을 그대로 쓴다. 키보드만으로 고르고 닫는다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { Sidebar } from '../../apps/web/components/sidebar';
import { CommandPalette } from '../../apps/web/components/command-palette';
import { ToastHost } from '../../apps/web/components/toast-host';
import { useAppStore } from '../../apps/web/lib/store';
import { isMacPlatform } from '../../apps/web/lib/keyboard-shortcuts';
import { WEB_CHAT_MODES } from '../../apps/web/addons/registry';
import ko from '../../apps/web/messages/ko.json';
import { mount, ok, type Routes, type View } from './install-harness';

const NOW = new Date().toISOString();
const WEEK_AGO = new Date(Date.now() - 3 * 86_400_000).toISOString();
const A = { id: 's-a', title: '분기 보고서 초안', updatedAt: NOW, createdAt: NOW, folderId: null };
const B = { id: 's-b', title: '계약서 검토', updatedAt: NOW, createdAt: NOW, folderId: 'f-work' };
/** 본문에서만 맞는 대화 — 최근 대화 목록에는 없다 */
const C = { id: 's-c', title: '회의록 정리', updatedAt: WEEK_AGO, createdAt: WEEK_AGO, folderId: null, snippet: '하도급 계약 조항 요약' };
const FOLDERS = [{ id: 'f-work', name: '업무', position: 0, sessionCount: 1, createdAt: NOW, updatedAt: NOW }];
const MOD = isMacPlatform() ? { metaKey: true } : { ctrlKey: true };

function routes(extra: Routes = {}): Routes {
  return {
    'GET /api/addons': () => ok({ addons: [] }),
    // 본문 검색(?q=)은 "계약" 에만 C 를 돌려준다 — 그 밖의 검색어는 서버에서도 맞는 대화가 없다
    'GET /api/chat/conversations': (call) =>
      ok({ sessions: !call.path.includes('q=') ? [A, B] : call.path.includes(encodeURIComponent('계약')) ? [C] : [] }),
    'GET /api/chat/folders': () => ok({ folders: FOLDERS }),
    'GET /api/agent-tasks': () => ok({ tasks: [] }),
    'GET /api/agent-tasks/approvals/pending': () => ok({ pending: [] }),
    'GET /api/users/me/agents/pending': () => ok({ total: 0 }),
    'GET /api/usage/quota': () => ok({ quota: null }),
    'GET /api/chat/sessions/s-c/messages': () => ok({ messages: [] }),
    ...extra,
  };
}

async function view(extra: Routes = {}) {
  const pushed: string[] = [];
  const router = { push: (h: string) => { pushed.push(h); }, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  const store = useAppStore.getState();
  store.clearChat();
  store.setCommandPaletteOpen(false);
  if (store.activeChatMode) store.toggleChatMode(store.activeChatMode);
  store.setAuth({ currentUser: { id: 'u1', email: 'u1@example.com', name: '유저', role: 'user' }, isGuestMode: false });
  const v = await mount(
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value="/">
        <QueryClientProvider client={client}>
          <Sidebar />
          <CommandPalette />
          <ToastHost />
        </QueryClientProvider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>,
    routes(extra),
  );
  Object.assign(globalThis, { KeyboardEvent: v.window.KeyboardEvent, MouseEvent: v.window.MouseEvent });
  return { v, pushed };
}

const doc = (v: View) => v.window.document;
const dialog = (v: View) => doc(v).querySelector<HTMLElement>(`[role="dialog"][aria-label="${ko.commandPalette.title}"]`);
const input = (v: View) => dialog(v)!.querySelector<HTMLInputElement>('input[role="combobox"]')!;
const options = (v: View) => [...dialog(v)!.querySelectorAll<HTMLElement>('[role="option"]')];
const optionTexts = (v: View) => options(v).map((o) => o.textContent ?? '');
const option = (v: View, text: string) => options(v).find((o) => (o.textContent ?? '').startsWith(text));
const searchRow = (v: View) => v.byText<HTMLButtonElement>('aside button', ko.sidebarRail.search)!;
const recentListCalls = (v: View) =>
  v.calls.filter((c) => c.method === 'GET' && c.path.startsWith('/api/chat/conversations') && !c.path.includes('q=')).length;
const searchCalls = (v: View) => v.calls.filter((c) => c.path.startsWith('/api/chat/conversations?limit=') && c.path.includes('q='));
const labelOf = (key: string) => key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], ko.composer) as string;

test('사이드바 검색 행이 팔레트를 연다 — combobox·listbox, 대화·명령·이동 묶음, Esc 로 닫으면 검색 행으로 포커스가 돌아온다', async () => {
  const { v } = await view();
  try {
    await v.until(() => !!searchRow(v), '검색 행');
    const row = searchRow(v);
    assert.equal(row.getAttribute('aria-haspopup'), 'dialog');
    assert.equal(row.getAttribute('aria-keyshortcuts'), isMacPlatform() ? 'Meta+K' : 'Control+K');
    // 예전 사이드바 안 제목 거르기 입력칸은 없어졌다 — 검색은 팔레트가 맡는다
    assert.equal(doc(v).querySelector('aside input[type="search"]'), null);
    await v.until(() => !!v.byText('aside li > button', A.title), '최근 대화');

    await v.click(row);
    await v.until(() => !!dialog(v), '팔레트 열림');
    assert.equal(dialog(v)!.getAttribute('aria-modal'), 'true');
    const box = input(v);
    assert.equal(doc(v).activeElement, box, '검색칸에 포커스');
    assert.equal(box.getAttribute('aria-autocomplete'), 'list');
    const listbox = doc(v).getElementById(box.getAttribute('aria-controls')!)!;
    assert.equal(listbox.getAttribute('role'), 'listbox');
    assert.deepEqual(
      [...listbox.querySelectorAll(':scope > [role="group"]')].map((g) => g.getAttribute('aria-label')),
      [ko.commandPalette.groups.conversations, ko.commandPalette.groups.commands, ko.commandPalette.groups.navigate],
    );
    // 대화 — 최근 대화(사이드바와 같은 캐시라 다시 묻지 않는다), 폴더 안 대화는 오른쪽에 폴더 이름
    assert.ok(option(v, A.title)?.textContent?.endsWith(ko.sidebar.groups.today));
    await v.until(() => !!option(v, B.title)?.textContent?.endsWith('업무'), '폴더 이름(사이드바가 받은 폴더 캐시)');
    assert.equal(recentListCalls(v), 1, '최근 대화는 사이드바가 받은 한 번뿐');
    // 명령 — 새 대화, 켜진 채팅 모드로 새 대화, 테마
    const texts = optionTexts(v);
    assert.ok(texts.some((t) => t.startsWith(ko.sidebar.newChat)));
    for (const mode of WEB_CHAT_MODES) {
      assert.ok(texts.includes(ko.commandPalette.newChatWithMode.replace('{mode}', labelOf(mode.labelKey))), mode.labelKey);
    }
    assert.ok(texts.includes(`${ko.commandPalette.toggleTheme}${ko.commandPalette.themeHint}`));
    // 이동 — 사이드바 메뉴와 같은 목록(lib/nav), 일반 사용자에게 관리자는 없다
    for (const key of ['agentTasks', 'customAgents', 'extensions', 'approvals', 'artifacts'] as const) {
      assert.ok(texts.includes(ko.nav.items[key]), key);
    }
    assert.ok(!texts.includes(ko.nav.items.admin));

    // 검색칸은 목록이 펼친 combobox(aria-expanded=true)다 — useFocusTrap 은 이런 자리의 Esc 를 안쪽 팝업 몫으로 넘기므로
    // 팔레트는 가둠에 onClose 를 주지 않고 스스로 Esc 를 받아 닫는다
    assert.equal(box.getAttribute('aria-expanded'), 'true');
    await v.press(box, 'Escape');
    assert.equal(dialog(v), null, '닫힘');
    assert.equal(useAppStore.getState().commandPaletteOpen, false);
    assert.equal(doc(v).activeElement, row, '연 자리로 포커스 복귀');
    assert.deepEqual(v.intlErrors, []);
  } finally {
    await v.cleanup();
  }
});

test('⌘K / Ctrl+K 로 열고 닫는다 — 다른 대화상자가 떠 있으면 열지 않는다', async () => {
  const { v } = await view();
  try {
    await v.until(() => !!searchRow(v), '사이드바');
    await v.press(doc(v).body, 'k', { code: 'KeyK', ...MOD });
    await v.until(() => !!dialog(v), '단축키로 열림');
    await v.press(input(v), 'k', { code: 'KeyK', ...MOD });
    assert.equal(dialog(v), null, '같은 단축키로 닫힘');

    // 한글 자판이면 key 가 'ㅏ' — 물리 키(code)로 알아본다
    await v.press(doc(v).body, 'ㅏ', { code: 'KeyK', ...MOD });
    await v.until(() => !!dialog(v), '한글 자판에서도 열림');
    await v.press(input(v), 'Escape');

    // 다른 대화상자 위에는 열지 않는다(포커스 가둠끼리 다투지 않게)
    const other = doc(v).createElement('div');
    other.setAttribute('role', 'dialog');
    other.setAttribute('aria-modal', 'true');
    doc(v).body.appendChild(other);
    await v.press(doc(v).body, 'k', { code: 'KeyK', ...MOD });
    assert.equal(dialog(v), null);
    other.remove();
  } finally {
    await v.cleanup();
  }
});

test('↑↓ 로 고르고(끝에서 돌아간다) Enter 로 실행 — 한글 조합 중의 Enter 는 고르지 않는다, ⌘↵ 는 새 창', async () => {
  const { v, pushed } = await view();
  try {
    await v.until(() => !!searchRow(v), '사이드바');
    await v.click(searchRow(v));
    await v.until(() => options(v).length > 0, '항목');
    const box = input(v);
    const active = () => box.getAttribute('aria-activedescendant');
    const all = options(v);
    assert.equal(active(), all[0].id, '첫 항목이 골라져 있다');
    assert.equal(all[0].getAttribute('aria-selected'), 'true');
    await v.press(box, 'ArrowUp');
    assert.equal(active(), all[all.length - 1].id, '위로 가면 마지막 항목');
    await v.press(box, 'ArrowDown');
    assert.equal(active(), all[0].id, '아래로 가면 다시 처음');
    await v.press(box, 'ArrowDown');
    assert.equal(active(), all[1].id);
    assert.equal(all[1].getAttribute('aria-selected'), 'true');
    assert.equal(all[0].getAttribute('aria-selected'), 'false');

    // 메뉴 이름으로 거른다 — "승인" (두 글자부터 서버 본문 검색도 함께 나간다)
    await v.type(box, '승인');
    await v.until(() => searchCalls(v).length === 1, '본문 검색(맞는 대화 없음)');
    await v.settle(20);
    assert.deepEqual(optionTexts(v), [ko.nav.items.approvals]);
    assert.equal(dialog(v)!.querySelector('mark')?.textContent, '승인', '검색어를 굵게');
    await v.press(box, 'Enter', { isComposing: true });
    assert.ok(dialog(v), '조합 중 Enter 는 입력기 몫');
    await v.press(box, 'Enter', { keyCode: 229 });
    assert.ok(dialog(v), 'keyCode 229 도 조합');
    assert.deepEqual(pushed, []);

    const opened: string[] = [];
    v.window.open = ((url?: string | URL) => { opened.push(String(url)); return null; }) as typeof v.window.open;
    await v.press(box, 'Enter', MOD);
    assert.deepEqual(opened, ['/approvals'], '⌘↵ 는 새 창');
    assert.equal(dialog(v), null);
    assert.deepEqual(pushed, []);

    await v.click(searchRow(v));
    await v.until(() => !!dialog(v), '다시 열림');
    assert.equal(input(v).value, '', '다시 열면 빈 검색어부터');
    await v.type(input(v), '승인');
    await v.until(() => optionTexts(v).length === 1, '거른 결과');
    await v.press(input(v), 'Enter');
    assert.deepEqual(pushed, ['/approvals']);
    assert.equal(dialog(v), null, '고르면 닫힌다');
  } finally {
    await v.cleanup();
  }
});

test('대화 검색 — 두 글자부터 대화 기록 화면과 같은 ?q= 검색을 쓰고, 최근 대화 제목과 합쳐 본문 일부를 보인다', async () => {
  const { v } = await view();
  try {
    await v.until(() => !!searchRow(v), '사이드바');
    await v.until(() => !!v.byText('aside li > button', A.title), '최근 대화');
    await v.click(searchRow(v));
    await v.until(() => !!dialog(v), '열림');
    await v.type(input(v), '계');
    await v.settle(400);
    assert.equal(searchCalls(v).length, 0, '한 글자는 서버에 묻지 않는다');
    assert.ok(option(v, B.title), '최근 대화 제목은 바로 맞춘다');

    await v.type(input(v), '계약');
    await v.until(() => searchCalls(v).length === 1, '서버 본문 검색');
    // 대화 기록 화면과 같은 요청(익명 세션 id 는 appendAnonSessionId 가 붙인다)
    assert.equal(searchCalls(v)[0].path.split('&anonSessionId=')[0], `/api/chat/conversations?limit=20&q=${encodeURIComponent('계약')}`);
    await v.until(() => !!option(v, C.title), '본문 검색 결과');
    // 최신순 — 오늘의 제목 일치(B) 다음에 사흘 전 본문 일치(C)
    assert.deepEqual(
      options(v).filter((o) => o.closest('[role="group"]')?.getAttribute('aria-label') === ko.commandPalette.groups.conversations)
        .map((o) => o.textContent),
      [`${B.title}업무`, `${C.title} · “${C.snippet}”${ko.sidebar.groups.previous7Days}`],
    );
    assert.deepEqual([...option(v, C.title)!.querySelectorAll('mark')].map((m) => m.textContent), ['계약']);
    assert.equal(recentListCalls(v), 1, '최근 대화는 다시 받지 않는다');
    assert.equal(dialog(v)!.querySelector('[role="status"]')?.textContent, '항목 2개', '결과 수를 알린다');

    // 본문 검색 결과를 고르면 그 대화를 연다(채팅 화면이라 주소는 그대로)
    await v.press(input(v), 'ArrowDown');
    await v.press(input(v), 'Enter');
    await v.until(() => useAppStore.getState().currentSessionId === C.id, '대화 열림');
    assert.ok(v.calls.some((c) => c.path.startsWith(`/api/chat/sessions/${C.id}/messages`)));
    assert.equal(dialog(v), null);
    assert.deepEqual(v.intlErrors, []);
  } finally {
    await v.cleanup();
  }
});

test('폴더 결과(K1) · 대화도 ⌘↵ 새 창(K2) — 이름이 맞는 폴더를 고르면 대화 기록을 그 폴더로, 대화는 대화 링크로 새 창', async () => {
  const { v, pushed } = await view();
  try {
    await v.until(() => !!searchRow(v), '사이드바');
    await v.until(() => !!v.byText('aside li > button', A.title), '최근 대화');
    await v.click(searchRow(v));
    await v.until(() => !!dialog(v), '열림');
    // 검색어가 없으면 폴더 결과는 없다 — 첫 줄은 최근 대화이고 ⌘↵ 새 창 안내가 보인다
    assert.ok(!optionTexts(v).some((t) => t.endsWith(ko.commandPalette.folder)));
    assert.ok(dialog(v)!.textContent!.includes(ko.commandPalette.footer.newWindow), '대화 줄에서도 ⌘↵ 새 창 안내');
    const opened: string[] = [];
    v.window.open = ((url?: string | URL) => { opened.push(String(url)); return null; }) as typeof v.window.open;
    await v.press(input(v), 'Enter', MOD);
    assert.equal(opened.length, 1);
    assert.equal(opened[0], `/?c=${encodeURIComponent(A.id)}`, '대화 링크로 새 창');

    await v.click(searchRow(v));
    await v.until(() => !!dialog(v), '다시 열림');
    await v.type(input(v), '업무');
    await v.until(() => !!option(v, '업무'), '폴더 결과');
    const folderRow = options(v).find((o) => o.textContent === `업무${ko.commandPalette.folder}`)!;
    assert.ok(folderRow, '폴더 줄 — 오른쪽에 "폴더"');
    assert.equal(folderRow.closest('[role="group"]')?.getAttribute('aria-label'), ko.commandPalette.groups.conversations, '대화 묶음 안(시안)');
    await v.click(folderRow);
    assert.deepEqual(pushed, ['/history']);
    assert.equal(useAppStore.getState().historyFolderRequest, 'f-work', '대화 기록 화면이 그 폴더로 거른다');
    useAppStore.getState().requestHistoryFolder(null);
  } finally {
    await v.cleanup();
  }
});

test('명령 — 새 대화 · 채팅 모드로 새 대화(그 모드를 켠다) · ⌘⇧O 새 대화 단축키', async () => {
  const { v } = await view();
  try {
    await v.until(() => !!searchRow(v), '사이드바');
    const mode = WEB_CHAT_MODES[0];
    assert.ok(mode, '채팅 모드 add-on 이 이 빌드에 있다');
    const epoch = useAppStore.getState().chatEpoch;
    await v.click(searchRow(v));
    await v.until(() => !!dialog(v), '열림');
    await v.click(option(v, ko.commandPalette.newChatWithMode.replace('{mode}', labelOf(mode.labelKey)))!);
    assert.equal(dialog(v), null);
    assert.equal(useAppStore.getState().activeChatMode, mode.id, '그 모드가 켜진다');
    assert.ok(useAppStore.getState().chatEpoch > epoch, '새 대화');

    // 같은 명령을 다시 골라도 모드가 꺼지지 않는다
    await v.click(searchRow(v));
    await v.until(() => !!dialog(v), '다시 열림');
    await v.click(option(v, ko.commandPalette.newChatWithMode.replace('{mode}', labelOf(mode.labelKey)))!);
    assert.equal(useAppStore.getState().activeChatMode, mode.id);

    const before = useAppStore.getState().chatEpoch;
    await v.press(doc(v).body, 'O', { code: 'KeyO', shiftKey: true, ...MOD });
    assert.ok(useAppStore.getState().chatEpoch > before, '⌘⇧O 는 새 대화');
    // 사이드바 "새 대화" 행에도 같은 단축키가 보인다(글자는 ::after — 행 이름은 그대로)
    const newChat = v.byText<HTMLAnchorElement>('aside a', ko.sidebar.newChat)!;
    assert.equal(newChat.querySelector('[data-shortcut]')?.getAttribute('data-shortcut'), isMacPlatform() ? '⌘⇧O' : 'Ctrl+Shift+O');
  } finally {
    await v.cleanup();
  }
});

test('원격 브라우저 화면처럼 키를 먼저 가져간 곳(preventDefault)에서는 단축키가 듣지 않는다', async () => {
  const { v } = await view();
  try {
    await v.until(() => !!searchRow(v), '사이드바');
    const screen = doc(v).createElement('div');
    screen.tabIndex = 0;
    screen.addEventListener('keydown', (e) => e.preventDefault());
    doc(v).body.appendChild(screen);
    await v.press(screen, 'k', { code: 'KeyK', ...MOD });
    assert.equal(dialog(v), null);
  } finally {
    await v.cleanup();
  }
});

test('Esc — 팔레트가 스스로 닫는다(펼친 combobox 에 포커스가 있어도), 한글 조합 중의 Esc 는 조합 취소라 닫지 않는다', async () => {
  const { v } = await view();
  try {
    await v.until(() => !!searchRow(v), '사이드바');
    await v.press(doc(v).body, 'k', { code: 'KeyK', ...MOD });
    await v.until(() => !!dialog(v), '열림');
    const box = input(v);
    assert.equal(doc(v).activeElement, box);
    assert.equal(box.getAttribute('aria-expanded'), 'true');
    await v.press(box, 'Escape', { isComposing: true });
    assert.ok(dialog(v), '조합 중 Esc 는 입력기 몫');
    await v.press(box, 'Escape');
    assert.equal(dialog(v), null, 'Esc 로 닫힌다');
    assert.equal(useAppStore.getState().commandPaletteOpen, false);

    // 검색어가 아무것에도 맞지 않아 목록이 닫힌 combobox(aria-expanded=false)여도 닫힌다
    await v.press(doc(v).body, 'k', { code: 'KeyK', ...MOD });
    await v.until(() => !!dialog(v), '다시 열림');
    await v.type(input(v), 'zzzz-없는-말');
    await v.until(() => options(v).length === 0, '빈 목록');
    assert.equal(input(v).getAttribute('aria-expanded'), 'false');
    await v.press(input(v), 'Escape');
    assert.equal(dialog(v), null);
  } finally {
    await v.cleanup();
  }
});
