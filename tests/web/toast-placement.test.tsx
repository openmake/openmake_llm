/**
 * 토스트 자리 — 가로는 시안 v2 `.x-toast`(assets/v2/app.css: `left:50%;bottom:22px;transform:translateX(-50%)`, 본문 열 `.x-main` 안)처럼
 * 사이드바를 뺀 본문 열의 가운데. 예전엔 화면 오른쪽 아래(가장자리 20px)라 입력창의 전송 단추를 덮었다.
 * - 세로는 화면 폭과 상관없이 한 규칙(2026-12-12 사용자 결정 "토스트는 입력창 위로 올려"): 아래에 붙은 탭바·입력창이 있으면
 *   그 위 12px, 없으면(입력창 없는 화면·입력창이 가운데 뜬 새 대화 화면) 본문 열 아래 22px.
 *   예전 데스크톱은 시안대로 입력창에 겹쳐 그려, 닫기 전까지 남는 실패 토스트가 Thinking 칩·입력란을 가렸고(1280 대화 화면 운영 실측)
 *   오른쪽 패널이 열려 입력창이 좁아지면 전송 단추·모델 칩까지 덮었다.
 * - 줄은 가운데, 폭은 내용만큼(Astryx 의 400px 고정 폭 대신, 상한은 그대로) — globals.css 의 unlayered 규칙.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import React, { act } from 'react';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import { ToastHost } from '../../apps/web/components/toast-host';
import { notify } from '../../apps/web/lib/toast';
import { toastPlacement, type ToastBox } from '../../apps/web/lib/toast-placement';
import { TOAST_BOTTOM_GAP_PX, TOAST_CLEARANCE_GAP_PX } from '../../apps/web/lib/constants/workspace-shell';
import ko from '../../apps/web/messages/ko.json';
import { mount, type View } from './install-harness';

const box = (top: number, bottom: number, left = 0, right = 390): ToastBox => ({ top, bottom, left, right });

test('입력창 없는 화면 — 본문 열(사이드바 264px 를 뺀 1440 화면)의 가운데, 아래 22px', () => {
  assert.equal(TOAST_BOTTOM_GAP_PX, 22, '시안 .x-toast bottom:22px');
  const placed = toastPlacement({ viewportWidth: 1440, viewportHeight: 900, main: box(0, 900, 264, 1440), clearances: [] });
  assert.deepEqual(placed, { start: 264, end: 0, bottom: 22 });
  // 사이드바를 레일(60px)로 접으면 본문 열이 넓어진다 — 가운데도 따라간다
  assert.deepEqual(toastPlacement({ viewportWidth: 1440, viewportHeight: 900, main: box(0, 900, 60, 1440), clearances: [] }), { start: 60, end: 0, bottom: 22 });
});

test('데스크톱 대화 화면 — 아래 붙은 입력창 위 12px(1280×1244 실측: 입력창 상자 1114~1244, 카드 1114~1204)', () => {
  const main = box(0, 1244, 264, 1280);
  // 입력창 상자(안내 문구·아래 여백 포함)가 본문 열 아래 끝에 붙어 있다 → 그 위로. 예전엔 22px 라 토스트(1150~1222)가 카드 아래 줄을 덮었다
  const composer = box(1114, 1244, 388, 1156);
  assert.deepEqual(toastPlacement({ viewportWidth: 1280, viewportHeight: 1244, main, clearances: [composer] }), { start: 264, end: 0, bottom: 1244 - 1114 + TOAST_CLEARANCE_GAP_PX });
  // 여러 줄 입력·첨부로 입력창이 커지면 그만큼 더 올라간다
  assert.equal(toastPlacement({ viewportWidth: 1280, viewportHeight: 1244, main, clearances: [box(992, 1244, 388, 1156)] }).bottom, 1244 - 992 + TOAST_CLEARANCE_GAP_PX);
  // 아티팩트·출처 패널이 열려 입력창이 왼쪽 칸으로 좁아져도 가로는 본문 열 가운데 그대로, 세로는 입력창 위
  assert.deepEqual(
    toastPlacement({ viewportWidth: 1280, viewportHeight: 1244, main, clearances: [box(1114, 1244, 264, 720)] }),
    { start: 264, end: 0, bottom: 1244 - 1114 + TOAST_CLEARANCE_GAP_PX },
  );
});

test('입력창 머리의 컨텍스트 줄(에이전트·스킬 칩)도 입력창 위에 붙은 것 — 그 위로 띄운다', () => {
  const main = box(0, 1244, 264, 1280);
  const composer = box(1114, 1244, 388, 1156);
  // 1280×1244 실측: 컨텍스트 줄 1086~1114(입력창 카드 바로 위). 입력창만 비키면 토스트 아래 끝(1102)이 칩 줄을 16px 덮는다
  const contextBar = box(1086, 1114, 388, 1156);
  assert.equal(toastPlacement({ viewportWidth: 1280, viewportHeight: 1244, main, clearances: [contextBar, composer] }).bottom, 1244 - 1086 + TOAST_CLEARANCE_GAP_PX);
  // 좁은 화면도 같다 — 탭바 → 입력창 → 컨텍스트 줄 순으로 쌓아 올린다
  assert.equal(
    toastPlacement({ viewportWidth: 390, viewportHeight: 844, main: box(0, 844), clearances: [box(791, 844), box(624, 652), box(652, 791)] }).bottom,
    844 - 624 + TOAST_CLEARANCE_GAP_PX,
  );
  // 새 대화 화면에서 가운데 입력창 위에 있으면 붙은 것이 아니다
  assert.equal(toastPlacement({ viewportWidth: 1280, viewportHeight: 1244, main, clearances: [box(576, 604, 388, 1156), box(604, 724, 388, 1156)] }).bottom, 22);
});

test('새 대화 화면 — 세로 가운데 뜬 입력창은 붙은 것이 아니다: 데스크톱·태블릿이 같은 판정', () => {
  // 1280×1244 실측: 가운데 입력창 상자 604~724 → 본문 열 아래 22px(종전과 같다)
  assert.equal(toastPlacement({ viewportWidth: 1280, viewportHeight: 1244, main: box(0, 1244, 264, 1280), clearances: [box(604, 724, 388, 1156)] }).bottom, 22);
  // 태블릿 빈 화면도 같은 판정 — 탭바만 비킨다
  const floating = box(300, 480, 100, 668);
  assert.equal(
    toastPlacement({ viewportWidth: 768, viewportHeight: 1024, main: box(0, 1024, 0, 768), clearances: [floating, box(971, 1024, 0, 768)] }).bottom,
    1024 - 971 + TOAST_CLEARANCE_GAP_PX,
  );
});

test('좁은 화면 — 탭바 위, 아래 붙은 입력창이 있으면 그 위로 띄운다', () => {
  const main = box(0, 844);
  const tabBar = box(791, 844);
  assert.deepEqual(toastPlacement({ viewportWidth: 390, viewportHeight: 844, main, clearances: [tabBar] }), { start: 0, end: 0, bottom: 844 - 791 + TOAST_CLEARANCE_GAP_PX });
  // 대화 중 입력창(아래 여백 포함 상자 600~792 — 탭바 위에 붙음) → 입력창 위로
  const composer = box(600, 792, 0, 390);
  assert.equal(toastPlacement({ viewportWidth: 390, viewportHeight: 844, main, clearances: [composer, tabBar] }).bottom, 844 - 600 + TOAST_CLEARANCE_GAP_PX);
  // 그려지지 않은(크기 0) 요소는 건너뛴다
  assert.equal(toastPlacement({ viewportWidth: 390, viewportHeight: 844, main, clearances: [box(844, 844), tabBar] }).bottom, 844 - 791 + TOAST_CLEARANCE_GAP_PX);
});

test('비교 화면 — 아래 붙은 입력 막대 위로(실측: 1440 막대 797~900, 390 막대 686~792 · 탭바 791~844)', () => {
  // 예전엔 표시가 없어 1440 은 아래 22px(토스트 726~878)로 입력란을, 390 은 탭바 위(611~779)로 전송 단추까지 덮었다
  assert.equal(toastPlacement({ viewportWidth: 1440, viewportHeight: 900, main: box(0, 900, 264, 1440), clearances: [box(797, 900, 264, 1440)] }).bottom, 900 - 797 + TOAST_CLEARANCE_GAP_PX);
  assert.equal(
    toastPlacement({ viewportWidth: 390, viewportHeight: 844, main: box(0, 844), clearances: [box(791, 844), box(686, 792)] }).bottom,
    844 - 686 + TOAST_CLEARANCE_GAP_PX,
  );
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

test('표시 — 레이아웃의 본문 열 · 모바일 탭바 · 채팅 입력창 감싸개(상자 없는 contents) · 비교 화면 입력 막대', () => {
  const src = (p: string) => readFileSync(join(process.cwd(), 'apps/web', p), 'utf8');
  assert.match(src('app/(workspace)/layout.tsx'), /<WorkspaceMain>\{children\}<\/WorkspaceMain>/);
  assert.match(src('components/workspace-main.tsx'), /<main\s+data-workspace-main\s/);
  assert.match(src('components/mobile-sidebar.tsx'), /<nav data-toast-clearance /);
  assert.match(src('components/chat/chat-stage.tsx'), /<div key="composer" data-toast-clearance className="contents">\s*<Composer \/>/);
  // 입력창 머리의 컨텍스트 줄 — 비어 있으면 그리지 않으므로 감싸개가 늘 있고 자식이 생겼다 사라진다
  assert.match(src('components/chat/chat-stage.tsx'), /<div key="context" data-toast-clearance className="contents">\s*<ActiveContext \/>/);
  // 비교 화면의 아래 붙은 입력 막대(입력창 카드를 감싼 상자) — 상자가 있는 요소라 그 사각형을 그대로 잰다
  assert.match(src('components/chat/compare-view.tsx'), /<div data-toast-clearance className="shrink-0 border-t[^"]*">\s*<div className="mx-auto w-full max-w-3xl[^"]*">\s*<textarea/);
});

function rectOf(el: Element, r: ToastBox) {
  const rect = { ...r, x: r.left, y: r.top, width: r.right - r.left, height: r.bottom - r.top, toJSON() {} };
  Object.assign(el, { getBoundingClientRect: () => rect, getClientRects: () => [rect] });
}

async function shell(): Promise<View> {
  return mount(
    <PathnameContext.Provider value="/">
      <main data-workspace-main>
        <div data-toast-clearance className="contents" data-testid="context" />
        <div data-toast-clearance className="contents">
          <div data-testid="composer" />
        </div>
      </main>
      <nav data-toast-clearance data-testid="tabbar" />
      <ToastHost />
    </PathnameContext.Provider>,
  );
}

/** JSDOM 에는 ResizeObserver 가 없다 — 무엇을 지켜보는지 기록하고 시험이 직접 알린다 */
class FakeResizeObserver {
  static all: FakeResizeObserver[] = [];
  readonly targets = new Set<Element>();
  constructor(private readonly callback: () => void) {
    FakeResizeObserver.all.push(this);
  }
  observe(el: Element) { this.targets.add(el); }
  unobserve(el: Element) { this.targets.delete(el); }
  disconnect() { this.targets.clear(); }
  /** el 의 크기가 바뀌었다고 알린다 — el 을 지켜보는 관찰자만 */
  static resized(el: Element): number {
    const watching = FakeResizeObserver.all.filter((o) => o.targets.has(el));
    for (const o of watching) o.callback();
    return watching.length;
  }
}

/** 시험 환경(node)에는 전역 MutationObserver 가 없다 — 지켜보는 감싸개를 기록하고 시험이 직접 알린다 */
class FakeMutationObserver {
  static all: FakeMutationObserver[] = [];
  readonly targets = new Map<Node, MutationObserverInit>();
  constructor(private readonly callback: () => void) {
    FakeMutationObserver.all.push(this);
  }
  observe(node: Node, init: MutationObserverInit) { this.targets.set(node, init); }
  disconnect() { this.targets.clear(); }
  takeRecords() { return []; }
  /** node 를 지켜보는 방식 — 여럿이면 첫 관찰자의 것 */
  static initOf(node: Node): MutationObserverInit | undefined {
    return FakeMutationObserver.all.find((o) => o.targets.has(node))?.targets.get(node);
  }
  static changed(node: Node): number {
    const watching = FakeMutationObserver.all.filter((o) => o.targets.has(node));
    for (const o of watching) o.callback();
    return watching.length;
  }
}

const region = (v: View) => v.window.document.querySelector<HTMLElement>(`[role="region"][aria-label="${ko.toast.region}"]`);
const inset = (v: View, edge: string) => region(v)!.style.getPropertyValue(`--astryx-layer-inset-${edge}`).trim();
const blockEnd = (px: number) => `calc(${px}px - var(--spacing-4) - env(safe-area-inset-bottom, 0px))`;

test('ToastHost — 입력창 없는 데스크톱 화면은 뷰포트 양옆을 본문 열에 맞추고 아래 22px(뷰포트 자체 여백을 뺀 값)', async () => {
  const v = await shell();
  try {
    Object.assign(v.window, { innerWidth: 1440, innerHeight: 900 });
    // 탭바(lg 미만에서만 보임)·입력창은 그려지지 않았다 — JSDOM 의 빈 사각형 그대로
    rectOf(v.window.document.querySelector('[data-workspace-main]')!, box(0, 900, 264, 1440));
    await act(async () => { notify({ message: '대화를 옮겼습니다' }); });
    await v.until(() => !!region(v), '알림 영역');
    assert.equal(inset(v, 'inline-start'), '264px');
    assert.equal(inset(v, 'inline-end'), '0px');
    assert.equal(inset(v, 'block-end'), blockEnd(22));
  } finally {
    await v.cleanup();
  }
});

test('ToastHost — 데스크톱 대화 화면은 아래 붙은 입력창 위로 · 입력창이 커지면(여러 줄·첨부) 따라 올라간다', async () => {
  const previous = (globalThis as { ResizeObserver?: unknown }).ResizeObserver;
  FakeResizeObserver.all = [];
  Object.assign(globalThis, { ResizeObserver: FakeResizeObserver });
  const v = await shell();
  try {
    Object.assign(v.window, { innerWidth: 1280, innerHeight: 1244 });
    const doc = v.window.document;
    rectOf(doc.querySelector('[data-workspace-main]')!, box(0, 1244, 264, 1280));
    // 감싸개(display:contents)는 상자가 없다 — 자식(입력창 상자)을 잰다. 데스크톱이라 탭바는 그려지지 않았다
    const composer = doc.querySelector('[data-testid="composer"]')!;
    rectOf(composer, box(1114, 1244, 388, 1156));
    await act(async () => { notify({ tone: 'error', message: '대화를 불러오지 못했습니다' }); });
    await v.until(() => !!region(v), '알림 영역');
    assert.equal(inset(v, 'inline-start'), '264px', '가로는 본문 열 가운데 그대로');
    assert.equal(inset(v, 'block-end'), blockEnd(1244 - 1114 + TOAST_CLEARANCE_GAP_PX));
    // 떠 있는 동안 입력창이 커지면 — 감싸개의 자식을 지켜보다가 다시 잰다
    rectOf(composer, box(992, 1244, 388, 1156));
    await act(async () => { assert.ok(FakeResizeObserver.resized(composer) > 0, '입력창 상자를 지켜봐야 한다'); });
    assert.equal(inset(v, 'block-end'), blockEnd(1244 - 992 + TOAST_CLEARANCE_GAP_PX));
  } finally {
    await v.cleanup();
    Object.assign(globalThis, { ResizeObserver: previous });
  }
});

test('ToastHost — 토스트가 떠 있는 동안 입력창 머리에 컨텍스트 줄이 생기면 그 위로 올라가고, 줄이 커지면 따라간다', async () => {
  const saved = { ResizeObserver: (globalThis as { ResizeObserver?: unknown }).ResizeObserver, MutationObserver: (globalThis as { MutationObserver?: unknown }).MutationObserver };
  FakeResizeObserver.all = [];
  FakeMutationObserver.all = [];
  Object.assign(globalThis, { ResizeObserver: FakeResizeObserver, MutationObserver: FakeMutationObserver });
  const v = await shell();
  try {
    Object.assign(v.window, { innerWidth: 1280, innerHeight: 1244 });
    const doc = v.window.document;
    rectOf(doc.querySelector('[data-workspace-main]')!, box(0, 1244, 264, 1280));
    rectOf(doc.querySelector('[data-testid="composer"]')!, box(1114, 1244, 388, 1156));
    await act(async () => { notify({ tone: 'error', message: '대화를 불러오지 못했습니다' }); });
    await v.until(() => !!region(v), '알림 영역');
    assert.equal(inset(v, 'block-end'), blockEnd(1244 - 1114 + TOAST_CLEARANCE_GAP_PX), '컨텍스트 줄이 없으면 입력창 위');
    // 답이 와서 컨텍스트 줄이 생긴다(감싸개의 자식이 생김) — 입력창·본문 열 크기는 그대로라 ResizeObserver 로는 모른다
    const wrapper = doc.querySelector('[data-testid="context"]')!;
    // 감싸개 바로 아래 자식만 본다 — 스트리밍처럼 안쪽 글자가 바뀌는 것으로 부르지 않는다
    assert.deepEqual(FakeMutationObserver.initOf(wrapper), { childList: true });
    const bar = doc.createElement('div');
    wrapper.appendChild(bar);
    rectOf(bar, box(1086, 1114, 388, 1156));
    await act(async () => { assert.ok(FakeMutationObserver.changed(wrapper) > 0, '컨텍스트 줄 감싸개를 지켜봐야 한다'); });
    assert.equal(inset(v, 'block-end'), blockEnd(1244 - 1086 + TOAST_CLEARANCE_GAP_PX));
    // 새로 생긴 줄도 크기를 지켜본다 — 칩이 많아 두 줄이 되면 따라간다
    rectOf(bar, box(1058, 1114, 388, 1156));
    await act(async () => { assert.ok(FakeResizeObserver.resized(bar) > 0, '새 컨텍스트 줄을 지켜봐야 한다'); });
    assert.equal(inset(v, 'block-end'), blockEnd(1244 - 1058 + TOAST_CLEARANCE_GAP_PX));
  } finally {
    await v.cleanup();
    Object.assign(globalThis, saved);
  }
});

test('ToastHost — 좁은 화면은 탭바와 그 위에 붙은 입력창(상자 없는 감싸개는 자식 사각형)을 비켜 선다', async () => {
  const v = await shell();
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
    assert.equal(inset(v, 'block-end'), blockEnd(844 - 604 + TOAST_CLEARANCE_GAP_PX));
  } finally {
    await v.cleanup();
  }
});
