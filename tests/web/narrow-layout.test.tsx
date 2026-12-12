/**
 * 좁은 폭 다듬기(시안 v2 — 감사 묶음 10).
 * - ST8 설정: 좁은 폭(lg 아래) 탭은 가로 세그먼트(시안 .x-seg — 바탕 surface-2 · 안쪽 3 · 모서리 10, 칸 26 · 13px · 아이콘 없음 —
 *   칸 26 은 마우스에서만, 터치는 44),
 *   짧은 컨트롤(스위치 · 세그먼트 · 단추)은 좁은 폭에서도 라벨 오른쪽 한 줄(폭이 있는 선택 상자 · 입력은 종전처럼 아래로).
 * - D18 하단 탭: 키보드 포커스 표시를 칸 안쪽 외곽선으로 — 전역 바깥 링은 화면 끝 칸에서 잘렸다.
 * 레이아웃은 jsdom 이 계산하지 않으므로 클래스 · 구조를 본다(실측은 보고서).
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import React, { useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import ko from '../../apps/web/messages/ko.json';
import SettingsScreen from '../../apps/web/app/(workspace)/settings/settings-screen';
import { MobileSidebar } from '../../apps/web/components/mobile-sidebar';
import { useAppStore } from '../../apps/web/lib/store';
import { mount, ok, type Routes } from './install-harness';

// 요소를 assert.equal(…, null) 로 비교하지 않는다 — 실패하면 보고기가 JSDOM 요소를 통째로 직렬화하다 멈춘다. 참/거짓으로 본다.
const cls = (el: Element | null | undefined) => (el?.getAttribute('class') ?? '').split(/\s+/);
const st = ko.settings;

function identity() {
  useAppStore.setState({ authResolved: true, auth: { currentUser: { id: '7', email: 'name@example.com', name: 'a', role: 'user' }, isGuestMode: false } as never });
}

function Providers({ pathname, search = '', children }: { pathname: string; search?: string; children?: ReactNode }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } }));
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  return (
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value={pathname}>
        <SearchParamsContext.Provider value={new URLSearchParams(search) as never}>
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        </SearchParamsContext.Provider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>
  );
}

const SETTINGS_ROUTES: Routes = {
  'GET /api/addons': () => ok({ addons: [] }),
  'GET /api/users/me/preferences': () => ok({ preferences: { saveHistory: true } }),
  'GET /api/users/me/consent': () => ok({ consents: [{ type: 'privacy_policy', granted: true }] }),
};

/** 제목이 붙은 설정 줄 — 제목 줄 없는 카드의 행은 h3, 제목 줄 있는 카드(비밀번호 변경) 안의 행은 h4 */
function fieldRow(doc: Document, title: string) {
  const heading = [...doc.querySelectorAll('[data-field-row] h3, [data-field-row] h4')].find((h) => h.textContent === title);
  return heading?.closest('[data-field-row]') ?? null;
}

test('ST8 — 설정 탭은 좁은 폭에서 가로 세그먼트(바탕 · 안쪽 3 · 모서리 10, 칸 26(터치 44) · 13px · 아이콘 없음), 넓은 폭은 세로 목록 그대로', async () => {
  identity();
  const v = await mount(<Providers pathname="/settings" search="tab=model"><SettingsScreen /></Providers>, SETTINGS_ROUTES);
  try {
    const doc = v.window.document;
    const nav = doc.querySelector('[data-settings-tabs]');
    assert.ok(nav, '설정 탭');
    for (const c of ['max-lg:rounded-[10px]', 'max-lg:bg-surface-2', 'max-lg:p-[3px]', 'max-lg:in-data-[theme=dark]:bg-app', 'overflow-x-auto', 'lg:w-[200px]', 'lg:flex-col']) {
      assert.ok(cls(nav).includes(c), `탭 줄에 ${c} 없음: ${nav!.getAttribute('class')}`);
    }
    const items = [...nav!.children];
    assert.ok(items.length >= 7, `탭 + 사용량 링크 ${items.length}`);
    for (const item of items) {
      for (const c of ['max-lg:h-[26px]', 'max-lg:text-[13px]', 'max-lg:font-medium', 'max-lg:rounded-[6px]', 'max-lg:shrink-0', 'h-[34px]']) {
        assert.ok(cls(item).includes(c), `"${item.textContent}" 칸에 ${c} 없음`);
      }
      // 터치에서는 칸 26 이 종전(34)보다 작아지지 않게 — 44(앱의 터치 규칙 pointer-coarse:h-11 과 같다)
      assert.ok(cls(item).includes('max-lg:pointer-coarse:h-11'), `"${item.textContent}" 칸은 터치에서 44: ${item.getAttribute('class')}`);
      const icon = item.querySelector('svg');
      assert.ok(icon && cls(icon).includes('max-lg:hidden'), `"${item.textContent}" 아이콘은 좁은 폭에서 숨김`);
    }
    const current = nav!.querySelector('[aria-current="page"]');
    assert.equal(current?.textContent, st.tabs.model);
    assert.ok(cls(current).includes('max-lg:in-data-[theme=dark]:bg-surface-3'), '다크의 고른 칸은 surface-3(시안 html[data-theme=dark] .x-seg>.on)');

    // 짧은 컨트롤(세그먼트)은 좁은 폭에서도 한 줄, 폭이 있는 선택 상자(기본 모델)는 아래로
    await v.until(() => !!fieldRow(doc, st.responseStyle.title), '응답 스타일 줄');
    const style = fieldRow(doc, st.responseStyle.title)!;
    assert.equal(style.getAttribute('data-field-row'), 'inline');
    for (const c of ['flex-wrap', 'items-center', 'sm:flex-nowrap', 'sm:flex-row']) assert.ok(cls(style).includes(c), `응답 스타일 줄에 ${c} 없음`);
    assert.ok(!cls(style).includes('flex-col'), '좁은 폭에서 컨트롤을 아래로 쌓지 않는다');
    assert.ok(cls(style.firstElementChild).includes('flex-[1_1_10rem]'), '라벨 칸은 10rem 아래로 줄지 않는다(그보다 좁으면 컨트롤이 다음 줄 오른쪽)');
    assert.ok(cls(style.lastElementChild).includes('ml-auto') && cls(style.lastElementChild).includes('items-end'), '컨트롤은 오른쪽');
    const model = fieldRow(doc, st.defaultModel.title)!;
    assert.equal(model.getAttribute('data-field-row'), 'stack');
    assert.ok(cls(model).includes('flex-col'), '선택 상자 줄은 종전처럼 좁은 폭에서 아래로');
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('ST8 — 개인정보 탭의 스위치 · 단추 줄도 좁은 폭에서 한 줄', async () => {
  identity();
  const v = await mount(<Providers pathname="/settings" search="tab=privacy"><SettingsScreen /></Providers>, SETTINGS_ROUTES);
  try {
    const doc = v.window.document;
    await v.until(() => !!fieldRow(doc, st.consent.privacy_policy), '동의 줄');
    for (const title of [st.saveHistory.title, st.dataExport.title, st.consent.privacy_policy]) {
      assert.equal(fieldRow(doc, title)?.getAttribute('data-field-row'), 'inline', `${title} 줄`);
    }
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('D18 — 하단 탭은 포커스 표시를 칸 안쪽 외곽선으로 그린다(전역 바깥 링을 받지 않는다)', async () => {
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  useAppStore.getState().setAuth({ currentUser: { id: 'u1', email: 'name@example.com', name: '유저', role: 'user' }, isGuestMode: false });
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  const v = await mount(
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value="/agent-tasks">
        <QueryClientProvider client={client}><MobileSidebar /></QueryClientProvider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>,
    { 'GET /api/addons': () => ok({ addons: [] }) },
  );
  try {
    const bar = v.window.document.querySelector('nav[data-toast-clearance]');
    assert.ok(bar, '하단 탭바');
    const items = [...bar!.querySelectorAll('a, button')];
    assert.ok(items.some((el) => el.getAttribute('aria-label') === ko.mobileNav.openMenu), '"메뉴" 단추(드로어를 닫으면 포커스가 돌아오는 곳)');
    assert.ok(items.length >= 4);
    for (const el of items) {
      // Tailwind v4 의 outline-2 는 선 모양(solid)과 두께를 함께 정한다 — 안쪽 4 에서 2 두께(화면 끝에서 2 띄움)
      for (const c of ['focus-visible:outline-2', 'focus-visible:-outline-offset-4', 'focus-visible:outline-accent']) {
        assert.ok(cls(el).includes(c), `"${el.textContent}" 칸에 ${c} 없음`);
      }
    }
    // 전역 2 + 2 바깥 링은 focus-visible:outline 클래스를 단 요소를 건너뛴다 — 그래서 겹쳐 그리지 않는다
    const css = readFileSync(join(process.cwd(), 'apps/web/app/globals.css'), 'utf8');
    assert.ok(/:focus-visible:not\([\s\S]*\[class\*="focus-visible:outline"\]/.test(css), '전역 링의 제외 목록에 focus-visible:outline');
  } finally { await v.cleanup(); client.clear(); }
});
