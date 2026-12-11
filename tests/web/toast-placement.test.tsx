/**
 * 토스트 자리 — 시안 v2 `.x-toast`(assets/v2/app.css: `left:50%;bottom:22px;transform:translateX(-50%)`, 본문 열 `.x-main` 안).
 * - 데스크톱: 사이드바를 뺀 본문 열의 가운데, 아래 끝에서 22px. 예전엔 화면 오른쪽 아래(가장자리 20px)라 입력창의 전송 단추를 덮었다.
 * - 좁은 화면(시안에 없음): 탭바 위, 아래에 붙은 입력창이 있으면 그 위로 — 전송 단추를 가리지 않는다.
 *   입력창이 세로 가운데 떠 있으면(태블릿 빈 화면) 붙은 것이 아니라 비켜 서지 않는다.
 * - 줄은 가운데, 폭은 내용만큼(Astryx 의 400px 고정 폭 대신, 상한은 그대로) — globals.css 의 unlayered 규칙.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import React, { act, type ReactNode } from 'react';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { ToastHost } from '../../apps/web/components/toast-host';
import { notify } from '../../apps/web/lib/toast';
import { toastPlacement, type ToastBox } from '../../apps/web/lib/toast-placement';
import { TOAST_BOTTOM_GAP_PX, TOAST_CLEARANCE_GAP_PX } from '../../apps/web/lib/constants/workspace-shell';
import ko from '../../apps/web/messages/ko.json';
import { mount, type View } from './install-harness';

const box = (top: number, bottom: number, left = 0, right = 390): ToastBox => ({ top, bottom, left, right });

test('데스크톱 — 본문 열(사이드바 264px 를 뺀 1440 화면)의 가운데, 아래 22px', () => {
  assert.equal(TOAST_BOTTOM_GAP_PX, 22, '시안 .x-toast bottom:22px');
  const placed = toastPlacement({ viewportWidth: 1440, viewportHeight: 900, main: box(0, 900, 264, 1440), clearances: [], isDesktop: true });
  assert.deepEqual(placed, { start: 264, end: 0, bottom: 22 });
  // 사이드바를 레일(60px)로 접으면 본문 열이 넓어진다 — 가운데도 따라간다
  assert.deepEqual(toastPlacement({ viewportWidth: 1440, viewportHeight: 900, main: box(0, 900, 60, 1440), clearances: [], isDesktop: true }), { start: 60, end: 0, bottom: 22 });
  // 데스크톱은 시안처럼 입력창을 비키지 않는다(가운데라 전송 단추를 덮지 않는다)
  const withComposer = toastPlacement({ viewportWidth: 1440, viewportHeight: 900, main: box(0, 900, 264, 1440), clearances: [box(760, 900, 470, 1234)], isDesktop: true });
  assert.equal(withComposer.bottom, 22);
});

test('좁은 화면 — 탭바 위, 아래 붙은 입력창이 있으면 그 위로 띄운다', () => {
  const main = box(0, 844);
  const tabBar = box(791, 844);
  assert.deepEqual(toastPlacement({ viewportWidth: 390, viewportHeight: 844, main, clearances: [tabBar], isDesktop: false }), { start: 0, end: 0, bottom: 844 - 791 + TOAST_CLEARANCE_GAP_PX });
  // 대화 중 입력창(아래 여백 포함 상자 600~792 — 탭바 위에 붙음) → 입력창 위로
  const composer = box(600, 792, 0, 390);
  assert.equal(toastPlacement({ viewportWidth: 390, viewportHeight: 844, main, clearances: [composer, tabBar], isDesktop: false }).bottom, 844 - 600 + TOAST_CLEARANCE_GAP_PX);
  // 세로 가운데 뜬 입력창(태블릿 빈 화면)은 붙은 것이 아니다 — 탭바 위
  const floating = box(300, 480, 100, 668);
  assert.equal(toastPlacement({ viewportWidth: 768, viewportHeight: 1024, main: box(0, 1024, 0, 768), clearances: [floating, box(971, 1024, 0, 768)], isDesktop: false }).bottom, 1024 - 971 + TOAST_CLEARANCE_GAP_PX);
  // 그려지지 않은(크기 0) 요소는 건너뛴다
  assert.equal(toastPlacement({ viewportWidth: 390, viewportHeight: 844, main, clearances: [box(844, 844), tabBar], isDesktop: false }).bottom, 844 - 791 + TOAST_CLEARANCE_GAP_PX);
});

test('globals.css — 줄은 가운데, 카드는 내용 폭 · 어떤 층(@layer)에도 넣지 않아 Astryx 규칙을 이긴다', () => {
  const css = readFileSync(join(process.cwd(), 'apps/web/app/globals.css'), 'utf8');
  const rule = (selector: string) => {
    const at = css.indexOf(`\n${selector} {`);
    assert.ok(at >= 0, `${selector} 규칙 없음`);
    // 규칙 앞에서 열린 중괄호가 모두 닫혔다 = 최상위(unlayered)
    const before = css.slice(0, at).replace(/\/\*[\s\S]*?\*\//g, '');
    assert.equal((before.match(/\{/g) ?? []).length, (before.match(/\}/g) ?? []).length, `${selector} 는 최상위에 있어야 한다`);
    return css.slice(css.indexOf('{', at) + 1, css.indexOf('}', at));
  };
  const row = rule('[data-toast-id]');
  assert.match(row, /align-self:\s*center/);
  assert.match(row, /width:\s*fit-content/);
  assert.match(rule('.astryx-toast'), /width:\s*fit-content/);
});

test('표시 — 레이아웃의 본문 열 · 모바일 탭바 · 채팅 입력창 감싸개(상자 없는 contents)', () => {
  const src = (p: string) => readFileSync(join(process.cwd(), 'apps/web', p), 'utf8');
  assert.match(src('app/(workspace)/layout.tsx'), /<main data-workspace-main /);
  assert.match(src('components/mobile-sidebar.tsx'), /<nav data-toast-clearance /);
  assert.match(src('components/chat/chat-stage.tsx'), /<div key="composer" data-toast-clearance className="contents">\s*<Composer \/>/);
});

/** matchMedia 가 없는 JSDOM 은 데스크톱 — 좁은 화면 시험은 그리기 전에 lg 질의를 거짓으로 둔다 */
function Narrow({ children }: { children: ReactNode }) {
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener() {}, removeEventListener() {} })) as never;
  return <>{children}</>;
}

function rectOf(el: Element, r: ToastBox) {
  const rect = { ...r, x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top, toJSON() {} };
  Object.assign(el, { getBoundingClientRect: () => rect, getClientRects: () => [rect] });
}

async function shell(narrow: boolean): Promise<View> {
  const page = (
    <PathnameContext.Provider value="/">
      <main data-workspace-main>
        <div data-toast-clearance className="contents">
          <div data-testid="composer" />
        </div>
      </main>
      <nav data-toast-clearance data-testid="tabbar" />
      <ToastHost />
    </PathnameContext.Provider>
  );
  return mount(narrow ? <Narrow>{page}</Narrow> : page);
}

const region = (v: View) => v.window.document.querySelector<HTMLElement>(`[role="region"][aria-label="${ko.toast.region}"]`);
const inset = (v: View, edge: string) => region(v)!.style.getPropertyValue(`--astryx-layer-inset-${edge}`).trim();

test('ToastHost — 데스크톱은 뷰포트 양옆을 본문 열에 맞추고 아래 22px(뷰포트 자체 여백을 뺀 값)', async () => {
  const v = await shell(false);
  try {
    Object.assign(v.window, { innerWidth: 1440, innerHeight: 900 });
    rectOf(v.window.document.querySelector('[data-workspace-main]')!, box(0, 900, 264, 1440));
    await act(async () => { notify({ message: '대화를 옮겼습니다' }); });
    await v.until(() => !!region(v), '알림 영역');
    assert.equal(inset(v, 'inline-start'), '264px');
    assert.equal(inset(v, 'inline-end'), '0px');
    assert.equal(inset(v, 'block-end'), 'calc(22px - var(--spacing-4) - env(safe-area-inset-bottom, 0px))');
  } finally {
    await v.cleanup();
  }
});

test('ToastHost — 좁은 화면은 탭바와 그 위에 붙은 입력창(상자 없는 감싸개는 자식 사각형)을 비켜 선다', async () => {
  const v = await shell(true);
  try {
    Object.assign(v.window, { innerWidth: 390, innerHeight: 844 });
    const doc = v.window.document;
    rectOf(doc.querySelector('[data-workspace-main]')!, box(0, 844));
    rectOf(doc.querySelector('[data-testid="tabbar"]')!, box(791, 844));
    // 감싸개(display:contents)는 상자가 없다 — JSDOM 의 빈 getClientRects 그대로 두고 자식만 잰다
    rectOf(doc.querySelector('[data-testid="composer"]')!, box(604, 792));
    await act(async () => { notify({ message: '대화를 옮겼습니다' }); });
    await v.until(() => !!region(v), '알림 영역');
    assert.equal(inset(v, 'inline-start'), '0px');
    assert.equal(inset(v, 'block-end'), `calc(${844 - 604 + TOAST_CLEARANCE_GAP_PX}px - var(--spacing-4) - env(safe-area-inset-bottom, 0px))`);
  } finally {
    await v.cleanup();
  }
});
