/**
 * 공유 샌드박스 브라우저 화면 시험의 공용 도우미 — 가짜 서버(fetch)·가짜 시계·클릭·입력.
 * 쓰는 곳: browser-takeover.test.tsx · browser-takeover-input.test.tsx
 * 시험 파일은 이 파일보다 먼저 './dom-before-react' 를 불러야 한다(React 가 window 를 보고 뜨도록).
 */
import assert from 'node:assert/strict';
import { mock } from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import messages from '../../apps/web/messages/ko.json';
import { ConfirmHost } from '../../apps/web/components/confirm-host';
import { connectToastHost, type ToastRequest } from '../../apps/web/lib/toast';

export type Call = { method: string; pathname: string; search: string; body?: Record<string, unknown> };
export type Control = 'none' | 'agent' | 'handing_over' | 'user';
export const tk = messages.agentTasks.takeover;
export const lv = messages.agentTasks.live;
export const SESSION = '/api/agent-tasks/t1/browser-session';

/**
 * 서버 흉내 — 요청마다 respond 가 답한다(Response 를 돌려주면 그대로, 아니면 성공 봉투의 data).
 * Promise 를 돌려주면 그것이 풀릴 때 답한다(늦게 끝나는 요청).
 */
export function setup(respond: (call: Call) => unknown, opts: { visible?: boolean } = {}) {
  // visible — 탭이 보이는 상태(visibilityState 'visible')로 띄운다. 보일 때만 폴링하는 화면(실시간 작업 화면)에 쓴다
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/agent-tasks/t1', pretendToBeVisual: !!opts.visible });
  Object.assign(globalThis, {
    window: dom.window, self: dom.window, document: dom.window.document, HTMLElement: dom.window.HTMLElement,
    Event: dom.window.Event, CustomEvent: dom.window.CustomEvent, KeyboardEvent: dom.window.KeyboardEvent,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window), IS_REACT_ACT_ENVIRONMENT: true,
  });
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  const toasts: ToastRequest[] = [];
  const disconnectToasts = connectToastHost((r) => { toasts.push(r); });
  const calls: Call[] = [];
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input), 'http://localhost');
    const call: Call = {
      method: init?.method ?? 'GET', pathname: url.pathname, search: url.search,
      body: typeof init?.body === 'string' ? JSON.parse(init.body) as Record<string, unknown> : undefined,
    };
    calls.push(call);
    const out = await respond(call);
    return out instanceof Response ? out : Response.json({ success: true, data: out ?? {} });
  };
  const router = { push: () => {}, replace: () => {}, refresh: () => {}, back: () => {}, forward: () => {}, prefetch: () => {} };
  const root = createRoot(document.getElementById('root')!);
  const render = (node: React.ReactNode) => act(async () => {
    root.render(
      <AppRouterContext.Provider value={router}>
        <NextIntlClientProvider locale="ko" messages={messages} timeZone="Asia/Seoul">
          {node}
          <ConfirmHost />
        </NextIntlClientProvider>
      </AppRouterContext.Provider>,
    );
  });
  const cleanup = async () => {
    await act(async () => root.unmount());
    disconnectToasts();
    globalThis.fetch = originalFetch;
    dom.window.close();
  };
  return { dom, toasts, calls, render, cleanup };
}

/** 가짜 시계 — 대기 폴링(1초)·"중단하고 다시 열기"(20초)를 기다리지 않고 돌린다 */
export function useFakeClock() {
  mock.timers.enable({ apis: ['setTimeout', 'setInterval'] });
  return () => mock.timers.reset();
}
/** 미뤄 둔 응답·렌더를 끝까지 흘린다(가짜 시계에서는 setTimeout 으로 기다릴 수 없다) */
export async function settle() {
  for (let i = 0; i < 30; i++) await act(async () => { await Promise.resolve(); });
}
export async function advance(ms: number) {
  await act(async () => { mock.timers.tick(ms); });
  await settle();
}

/** 나중에 풀 응답 — 늦게 끝나는 요청을 흉내 낸다 */
export function deferred<T = unknown>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((r) => { resolve = r; });
  return { promise, resolve };
}

export const status = (control: Control, epoch: number, extra: Record<string, unknown> = {}) =>
  ({ active: control === 'user', eligible: true, control, epoch, restored: false, ...extra });
export const screenshot = (epoch: number, control: Control = 'user') => ({ image: 'aGk=', url: 'https://example.com/login', title: 'Example', control, epoch });
export const conflict = () => Response.json({ success: false, error: { code: 'CONFLICT', message: 'epoch' } }, { status: 409 });

export const byText = (text: string) =>
  [...document.querySelectorAll<HTMLButtonElement>('button')].find((b) => b.textContent?.trim() === text) ?? null;
export async function click(el: Element | null) {
  assert.ok(el, 'element to click exists');
  await act(async () => { el.dispatchEvent(new window.MouseEvent('click', { bubbles: true, cancelable: true })); });
  await settle();
}
export async function typeInto(input: HTMLInputElement, value: string) {
  await act(async () => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')!.set!;
    setter.call(input, value);
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
}
/** 조작 화면에 키를 누른다(글자는 type, Enter 등은 key 명령이 된다) */
export async function pressKey(key: string) {
  const screen = document.querySelector<HTMLElement>('[role="application"]');
  assert.ok(screen, '조작 화면이 있다');
  await act(async () => { screen.dispatchEvent(new window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true })); });
}
export const dialog = () => document.querySelector<HTMLElement>('[role="dialog"][data-takeover-phase]');
export const posts = (calls: Call[], path: string) => calls.filter((c) => c.method === 'POST' && c.pathname === path);
