/**
 * 사이드바 시험 공용 — 대화 행의 ⋯ 메뉴(Astryx DropdownMenu)를 열고 고른다.
 * 하네스는 HTMLElement 까지만 전역에 건다. Astryx 메뉴는 포커스·키 처리에서 `instanceof HTMLInputElement` 같은
 * 하위 생성자를 전역으로 읽으므로, 메뉴를 쓰는 시험은 이 창의 생성자를 함께 건다(없으면 ReferenceError).
 */
import ko from '../../apps/web/messages/ko.json';
import type { View } from './install-harness';

const MENU_GLOBALS = [
  'HTMLInputElement',
  'HTMLTextAreaElement',
  'HTMLButtonElement',
  'HTMLSelectElement',
  'HTMLLinkElement',
  'HTMLDialogElement',
  'HTMLTableRowElement',
  'ShadowRoot',
  // Enter·Space 로 항목을 고르면 메뉴가 click 을 만들어 보낸다(Node 에는 없는 생성자)
  'MouseEvent',
  'KeyboardEvent',
  'FocusEvent',
  'PointerEvent',
] as const;

export function exposeMenuGlobals(v: View): void {
  const w = v.window as unknown as Record<string, unknown>;
  const g = globalThis as unknown as Record<string, unknown>;
  for (const name of MENU_GLOBALS) if (w[name] !== undefined) g[name] = w[name];
}

/** 그 제목의 대화 행(li) — 제목 단추가 li 의 첫 단추다. 없으면 undefined */
export function findSidebarRow(v: View, title: string): HTMLLIElement | undefined {
  return [...v.window.document.querySelectorAll<HTMLLIElement>('aside li')].find(
    (el) => el.querySelector(':scope > button')?.textContent?.trim() === title,
  );
}

export function sidebarRow(v: View, title: string): HTMLLIElement {
  const li = findSidebarRow(v, title);
  if (!li) throw new Error(`대화 행 없음: ${title} — ${v.text()}`);
  return li;
}

/** 그 행의 ⋯ 단추 */
export function rowMenuTrigger(v: View, title: string): HTMLButtonElement {
  const label = ko.sidebar.rowMenu.label.replace('{title}', title);
  const btn = sidebarRow(v, title).querySelector<HTMLButtonElement>(`button[aria-label="${label}"]`);
  if (!btn) throw new Error(`⋯ 단추 없음: ${title}`);
  return btn;
}

/**
 * 그 ⋯ 단추가 여는 메뉴(role=menu). Astryx 는 닫힌 메뉴도 DOM 에 그려 두므로(브라우저에서는 popover 로 숨는다)
 * 문서 전체가 아니라 단추의 `aria-controls` 로 찾은 메뉴 안에서만 고른다.
 */
export function menuOf(v: View, trigger: Element): HTMLElement {
  const menu = v.window.document.getElementById(trigger.getAttribute('aria-controls') ?? '');
  if (!menu) throw new Error('메뉴 없음 — aria-controls');
  return menu;
}

/** 메뉴의 항목 — 기본은 그 메뉴 자신의 항목만, `nested` 면 하위 메뉴 항목까지 */
export function menuItems(menu: Element, { nested = false }: { nested?: boolean } = {}): HTMLElement[] {
  return [...menu.querySelectorAll<HTMLElement>('[role="menuitem"]')].filter(
    (el) => nested || el.parentElement?.closest('[role="menu"]') === menu,
  );
}

export function menuItem(menu: Element, label: string, { nested = true }: { nested?: boolean } = {}): HTMLElement | undefined {
  return menuItems(menu, { nested }).find((el) => el.textContent?.trim() === label);
}

/** ⋯ 를 눌러 메뉴를 열고 그 항목을 누른다 */
export async function chooseRowMenuItem(v: View, title: string, label: string): Promise<void> {
  exposeMenuGlobals(v);
  const trigger = rowMenuTrigger(v, title);
  await v.click(trigger);
  await v.until(() => trigger.getAttribute('aria-expanded') === 'true', `${title} 메뉴 열림`);
  const item = menuItem(menuOf(v, trigger), label);
  if (!item) throw new Error(`메뉴 항목 없음: ${label}`);
  await v.click(item);
}
