/**
 * 설치 화면 테스트 공통 장치 — 실제 컴포넌트를 JSDOM 에 그리고 `/api` 응답만 바꿔 끼운다.
 * install-*.test.tsx 가 함께 쓴다(이 파일은 .test 가 아니라 단독으로 돌지 않는다).
 */
import './dom-before-react';
import { JSDOM, VirtualConsole } from 'jsdom';
import React, { act, type ReactNode } from 'react';
import { createRoot } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import ko from '../../apps/web/messages/ko.json';
import { CLIENT_TIMING } from '../../apps/web/lib/config';
import type { AppliedPlan, InstallConnection, InstallMcpServer, InstallSkill, ReadyPlan } from '../../apps/web/lib/install-plan';

export const PLAN_ID = '0f8fad5b-d9cb-469f-a165-70867728950e';
export const PLAN_ID_2 = '7c9e6679-7425-40de-944b-e07fc1f90ae7';
export const ADDRESS = 'https://github.com/acme/tools';

/* ── 서버 응답 ─────────────────────────────────────────── */

export const skill = (name: string, over: Partial<InstallSkill> = {}): InstallSkill => ({
  id: `skill:${name}`, kind: 'skill', name, description: `${name} 설명`, selected: true, change: 'new', notes: [],
  path: `skills/${name}/SKILL.md`, fromCommand: false, bytes: 2048, assets: [], ...over,
});

export const mcp = (name: string, over: Partial<InstallMcpServer> = {}): InstallMcpServer => ({
  id: `mcp:${name}`, kind: 'mcp', name, description: '', selected: true, change: 'new', notes: [], transport: 'stdio',
  command: 'npx', args: ['-y', `${name}@1.0.0`], url: null, sandboxNetwork: 'full', inputs: [], ...over,
});

export const readyPlan = (over: Partial<ReadyPlan> = {}): ReadyPlan => ({
  id: PLAN_ID, status: 'ready', expiresAt: '2026-12-01T00:00:00.000Z', mode: 'install',
  source: { kind: 'git', address: ADDRESS, url: ADDRESS, commit: '0123456789abcdef0123456789abcdef01234567', path: '' },
  extension: { name: 'acme-tools', version: '1.2.0', description: '도구 모음' },
  existing: null,
  permissions: { requested: null, blocked: [], state: 'undeclared' },
  components: [skill('review'), mcp('search', { inputs: [{ key: 'API_KEY', sensitive: true, required: true, satisfied: false }] })],
  maxSelected: { skill: 30, agent: 10, mcp: 10 },
  notices: [],
  ...over,
});

export const connection = (over: Partial<InstallConnection> = {}): InstallConnection => ({ id: 'srv1', name: 'search', state: 'connected', toolCount: 3, ...over });

export const appliedPlan = (connections: InstallConnection[], over: Partial<AppliedPlan> = {}): AppliedPlan => ({
  id: PLAN_ID, status: 'applied', address: ADDRESS, appliedAt: '2026-11-30T00:00:00.000Z',
  result: {
    extensionId: 'ext1', name: 'acme-tools', version: '1.2.0', mode: 'install',
    skills: [{ id: 's1', name: 'review', change: 'new' }], agents: [],
    mcpServers: connections.map((c) => ({ id: c.id, name: c.name, change: 'new' as const })),
    removed: [], notices: [],
  },
  connections, ...over,
});

export const ok = (data: unknown) => Response.json({ success: true, data });
export const fail = (status: number, code: string, message: string, details?: unknown) =>
  Response.json({ success: false, error: { code, message, ...(details ? { details } : {}) } }, { status });

/* ── 그리기 ────────────────────────────────────────────── */

export interface Call {
  method: string;
  path: string;
  body: Record<string, unknown> | null;
}
export type Routes = Record<string, (call: Call) => Response | Promise<Response>>;

export interface View {
  /** 지금까지의 `/api` 요청(CSRF·토큰 갱신은 뺀다) */
  calls: Call[];
  /** 그려지지 않은 문구 등 next-intl 오류 */
  intlErrors: string[];
  /** 다른 문서로 떠나려 한 횟수 — JSDOM 은 옮기지 않고 오류만 낸다(주소로는 알 수 없다) */
  navigations: () => number;
  window: JSDOM['window'];
  text: () => string;
  byText: <T extends HTMLElement = HTMLButtonElement>(selector: string, text: string) => T | undefined;
  button: (text: string) => HTMLButtonElement;
  click: (el: Element) => Promise<void>;
  type: (el: HTMLInputElement | HTMLTextAreaElement, value: string) => Promise<void>;
  press: (el: Element, key: string, init?: KeyboardEventInit) => Promise<void>;
  /** 응답·타이머가 도는 동안 기다린다 */
  settle: (ms?: number) => Promise<void>;
  /** 조건이 될 때까지(최대 2초) */
  until: (cond: () => boolean, what: string) => Promise<void>;
  rerender: (ui: ReactNode) => Promise<void>;
  cleanup: () => Promise<void>;
}

/** 연결 조회를 짧게 — 기본값(2초×30회)으로는 테스트가 1분 걸린다 */
export function fastPolling(limit: number): () => void {
  const timing = CLIENT_TIMING as { INSTALL_POLL_MS: number; INSTALL_POLL_LIMIT: number };
  const before = { INSTALL_POLL_MS: timing.INSTALL_POLL_MS, INSTALL_POLL_LIMIT: timing.INSTALL_POLL_LIMIT };
  Object.assign(timing, { INSTALL_POLL_MS: 5, INSTALL_POLL_LIMIT: limit });
  return () => Object.assign(timing, before);
}

export async function mount(
  ui: ReactNode,
  routes: Routes = {},
  { locale = 'ko', messages = ko as object, url = 'http://localhost/', beforeRender, authResolved = true }: {
    locale?: string; messages?: object; url?: string;
    /** 첫 그리기 전에 창을 손본다(예: matchMedia — 화면 폭에 따라 다르게 그리는 요소) */
    beforeRender?: (window: JSDOM['window']) => void;
    /** 로그인 확인이 끝났는가 — 실제로는 앱 틀(providers 의 AuthSync)이 끝낸다. 확인 전을 보는 시험만 false */
    authResolved?: boolean;
  } = {},
): Promise<View> {
  let left = 0;
  const virtualConsole = new VirtualConsole();
  virtualConsole.on('jsdomError', (e) => { if (/navigation/i.test(e.message)) left++; });
  const dom = new JSDOM('<!doctype html><div id="root"></div>', { url, pretendToBeVisual: true, virtualConsole });
  // JSDOM has the dialog element but doesn't implement its top-layer methods.
  const dialog = dom.window.HTMLDialogElement.prototype;
  dialog.showModal ??= function () { this.open = true; };
  dialog.close ??= function () { this.open = false; };
  Object.assign(globalThis, {
    window: dom.window, self: dom.window, document: dom.window.document,
    Node: dom.window.Node, Element: dom.window.Element, HTMLElement: dom.window.HTMLElement,
    // Astryx 메뉴·팝오버가 포커스마다 입력 요소 종류를 전역 클래스로 가린다
    HTMLInputElement: dom.window.HTMLInputElement, HTMLTextAreaElement: dom.window.HTMLTextAreaElement, HTMLSelectElement: dom.window.HTMLSelectElement,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
    cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
    IS_REACT_ACT_ENVIRONMENT: true,
  });
  const originalFetch = globalThis.fetch;
  const calls: Call[] = [];
  const intlErrors: string[] = [];
  globalThis.fetch = async (input, init) => {
    const u = new URL(String(input), 'http://localhost');
    const method = (init?.method ?? 'GET').toUpperCase();
    const call: Call = { method, path: u.pathname + u.search, body: typeof init?.body === 'string' ? JSON.parse(init.body) : null };
    if (u.pathname === '/api/auth/refresh') return fail(401, 'UNAUTHORIZED', 'x');
    if (u.pathname.includes('csrf')) return ok({});
    calls.push(call);
    const route = routes[`${method} ${call.path}`] ?? routes[`${method} ${u.pathname}`];
    return route ? route(call) : ok({});
  };
  const root = createRoot(dom.window.document.getElementById('root')!);
  const wrap = (node: ReactNode) => (
    <NextIntlClientProvider locale={locale} messages={messages as never} timeZone="Asia/Seoul" onError={(e) => intlErrors.push(e.message)}>
      {node}
    </NextIntlClientProvider>
  );
  const settle = (ms = 0) => act(async () => { await new Promise((r) => setTimeout(r, ms)); });
  const doc = dom.window.document;
  const byText = <T extends HTMLElement = HTMLButtonElement>(selector: string, text: string) =>
    [...doc.querySelectorAll<T>(selector)].find((el) => el.textContent?.trim() === text);

  // 저장소는 여기서 읽는다 — 파일 머리에서 읽으면 localStorage 를 바꿔 끼우는 시험보다 먼저 굳는다
  (await import('../../apps/web/lib/store')).useAppStore.setState({ authResolved, authWaitOver: false });
  beforeRender?.(dom.window);
  await act(async () => { root.render(wrap(ui)); });
  await settle();
  return {
    calls, intlErrors, navigations: () => left, window: dom.window, byText, settle,
    text: () => doc.body.textContent ?? '',
    button: (text) => {
      const el = byText('button', text);
      if (!el) throw new Error(`버튼 없음: ${text} — ${[...doc.querySelectorAll('button')].map((b) => b.textContent?.trim()).join(' | ')}`);
      return el;
    },
    click: async (el) => {
      (el as HTMLElement).focus?.();
      await act(async () => { el.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true, cancelable: true })); });
      await settle();
    },
    type: async (el, value) => {
      const proto = el.tagName === 'TEXTAREA' ? dom.window.HTMLTextAreaElement.prototype : dom.window.HTMLInputElement.prototype;
      await act(async () => {
        Object.getOwnPropertyDescriptor(proto, 'value')!.set!.call(el, value);
        el.dispatchEvent(new dom.window.Event('input', { bubbles: true }));
      });
    },
    press: async (el, key, init = {}) => {
      await act(async () => { el.dispatchEvent(new dom.window.KeyboardEvent('keydown', { key, bubbles: true, cancelable: true, ...init })); });
      await settle();
    },
    until: async (cond, what) => {
      for (let i = 0; i < 200; i++) {
        if (cond()) return;
        await settle(10);
      }
      throw new Error(`기다렸지만 되지 않음: ${what} — ${doc.body.textContent}`);
    },
    rerender: async (node) => { await act(async () => { root.render(wrap(node)); }); await settle(); },
    cleanup: async () => {
      await act(async () => root.unmount());
      globalThis.fetch = originalFetch;
      dom.window.close();
    },
  };
}
