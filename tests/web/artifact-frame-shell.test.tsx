/**
 * 아티팩트 셸 — srcdoc 대신 같은 출처의 셸 페이지(자기 CSP)를 iframe 으로 띄우고 문서를 MessagePort 로 넘긴다.
 * ① 부모 쪽 수락 판정(그 iframe 의 창·type·포트) ② 듣기 → src → 한 번만 전달 ③ 셸 HTML(실제 public 파일)의 약속·1회 수락
 * ④ ArtifactFrame 의 iframe 속성(sandbox 값 그대로, allow-same-origin 없음, srcdoc 없음)과 내용이 바뀌면 새 iframe.
 * (앱 CSP 아래에서 실제로 그려지는지는 브라우저 실측 — PR 본문 표.)
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import vm from 'node:vm';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import ko from '../../apps/web/messages/ko.json';
import { ArtifactFrame } from '../../apps/web/components/chat/artifact-frame';
import { ARTIFACT_FRAME_SHELL, loadArtifactShell, shellReadyPort } from '../../apps/web/lib/artifact-frame-shell';

const SHELL_FILE = join(process.cwd(), 'apps/web/public', ARTIFACT_FRAME_SHELL.PATH);
const READY = { type: ARTIFACT_FRAME_SHELL.READY_TYPE };

/** 다음 메시지 하나(없으면 null) — Node MessagePort 는 비동기로 전달된다. */
function nextMessage(port: MessagePort, ms = 200): Promise<unknown> {
  return new Promise((done) => {
    const timer = setTimeout(() => { port.onmessage = null; done(null); }, ms);
    port.onmessage = (e) => { clearTimeout(timer); port.onmessage = null; done(e.data); };
  });
}

function messageEvent(target: { Event: typeof Event } | null, init: { source: unknown; data: unknown; ports?: MessagePort[] }): MessageEvent {
  const ev = target ? new target.Event('message') : new Event('message');
  for (const [k, v] of Object.entries({ ports: [], ...init })) Object.defineProperty(ev, k, { value: v });
  return ev as MessageEvent;
}

test('shellReadyPort: 그 iframe 의 창이 보낸 READY 와 포트만 받는다', () => {
  const frameWin = {} as Window;
  const { port1, port2 } = new MessageChannel();
  try {
    assert.equal(shellReadyPort({ source: frameWin, data: READY, ports: [port2] }, frameWin), port2);
    // 다른 창(형제 아티팩트 등)이 같은 형식으로 보내도 무시
    assert.equal(shellReadyPort({ source: {} as Window, data: READY, ports: [port2] }, frameWin), null);
    assert.equal(shellReadyPort({ source: null, data: READY, ports: [port2] }, frameWin), null);
    assert.equal(shellReadyPort({ source: frameWin, data: READY, ports: [port2] }, null), null);
    // type 이 다르거나 형식이 아니면 무시
    assert.equal(shellReadyPort({ source: frameWin, data: { type: ARTIFACT_FRAME_SHELL.DOCUMENT_TYPE }, ports: [port2] }, frameWin), null);
    assert.equal(shellReadyPort({ source: frameWin, data: ARTIFACT_FRAME_SHELL.READY_TYPE, ports: [port2] }, frameWin), null);
    assert.equal(shellReadyPort({ source: frameWin, data: null, ports: [port2] }, frameWin), null);
    // 포트가 없으면 보낼 곳이 없다
    assert.equal(shellReadyPort({ source: frameWin, data: READY, ports: [] }, frameWin), null);
  } finally {
    port1.close();
  }
});

test('loadArtifactShell: 듣기를 먼저 걸고 src 를 셸로, READY 에 문서를 한 번만 보낸다', async () => {
  const order: string[] = [];
  const listenOn = new EventTarget();
  const add = listenOn.addEventListener.bind(listenOn);
  listenOn.addEventListener = (...args: Parameters<EventTarget['addEventListener']>) => { order.push('listen'); add(...args); };
  const frameWin = {} as Window;
  const frame = { contentWindow: frameWin, set src(v: string) { order.push(`src:${v}`); } } as unknown as HTMLIFrameElement;
  const html = '<p>hello</p>';
  const stop = loadArtifactShell(listenOn as unknown as Window, frame, html);
  assert.deepEqual(order, ['listen', `src:${ARTIFACT_FRAME_SHELL.PATH}`]);

  const first = new MessageChannel();
  const spoof = new MessageChannel();
  try {
    // 아티팩트 스크립트·다른 프레임이 보낸 임의 메시지는 아무것도 하지 않는다
    listenOn.dispatchEvent(messageEvent(null, { source: frameWin, data: { type: 'other' }, ports: [first.port2] }));
    listenOn.dispatchEvent(messageEvent(null, { source: {}, data: READY, ports: [first.port2] }));
    assert.equal(await nextMessage(first.port1), null);
    // 그 iframe 의 READY → 문서 전달
    listenOn.dispatchEvent(messageEvent(null, { source: frameWin, data: READY, ports: [first.port2] }));
    assert.deepEqual(await nextMessage(first.port1), { type: ARTIFACT_FRAME_SHELL.DOCUMENT_TYPE, html });
    // 전달 뒤엔 듣지 않는다 — 문서를 받은 아티팩트가 READY 를 흉내 내도 다시 보내지 않는다
    listenOn.dispatchEvent(messageEvent(null, { source: frameWin, data: READY, ports: [spoof.port2] }));
    assert.equal(await nextMessage(spoof.port1), null);
  } finally {
    stop();
    first.port1.close();
    spoof.port1.close();
  }
});

test('loadArtifactShell: 해제 뒤 온 READY 는 무시', async () => {
  const listenOn = new EventTarget();
  const frameWin = {} as Window;
  const frame = { contentWindow: frameWin, src: '' } as unknown as HTMLIFrameElement;
  const stop = loadArtifactShell(listenOn as unknown as Window, frame, 'x');
  stop();
  const ch = new MessageChannel();
  try {
    listenOn.dispatchEvent(messageEvent(null, { source: frameWin, data: READY, ports: [ch.port2] }));
    assert.equal(await nextMessage(ch.port1), null);
  } finally {
    ch.port1.close();
  }
});

/** 실제 셸 파일의 인라인 스크립트를 가짜 창에서 돌린다. */
function runShell(opts: { topLevel?: boolean } = {}) {
  const html = readFileSync(SHELL_FILE, 'utf8');
  const scripts = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)].map((m) => m[1]);
  assert.equal(scripts.length, 1, '셸 스크립트는 하나');
  const posts: { data: unknown; targetOrigin: string; transfer: MessagePort[] }[] = [];
  const writes: string[] = [];
  const calls: string[] = [];
  const parent = { postMessage: (data: unknown, targetOrigin: string, transfer: MessagePort[]) => posts.push({ data, targetOrigin, transfer }) };
  const window: Record<string, unknown> = {};
  window.parent = opts.topLevel ? window : parent;
  const document = {
    open: () => calls.push('open'),
    write: (s: string) => { calls.push('write'); writes.push(s); },
    close: () => calls.push('close'),
  };
  vm.runInNewContext(scripts[0], { window, document, location: { origin: 'https://chat.example.test' }, MessageChannel });
  return { posts, writes, calls };
}

test('셸 파일: 메시지 이름이 ARTIFACT_FRAME_SHELL 과 같다', () => {
  const html = readFileSync(SHELL_FILE, 'utf8');
  assert.ok(html.includes(`"${ARTIFACT_FRAME_SHELL.READY_TYPE}"`));
  assert.ok(html.includes(`"${ARTIFACT_FRAME_SHELL.DOCUMENT_TYPE}"`));
  assert.ok(!/allow-same-origin/.test(html.replace(/<!--[\s\S]*?-->/g, '')));
});

test('셸: 부모(앱 origin)에게만 READY+포트를 보내고, 포트로 온 첫 문서만 그린다', async () => {
  const { posts, writes, calls } = runShell();
  const port = posts[0]?.transfer?.[0];
  try {
    assert.equal(posts.length, 1);
    // 셸 스크립트는 다른 realm(vm) 이라 프로토타입이 달라 JSON 으로 비교한다
    assert.deepEqual(JSON.parse(JSON.stringify(posts[0].data)), READY);
    assert.equal(posts[0].targetOrigin, 'https://chat.example.test', "targetOrigin 은 '*' 가 아니라 셸 URL 의 origin");
    assert.ok(port, '포트를 함께 넘긴다');
    port.postMessage({ type: 'other', html: '<p>x</p>' });
    port.postMessage({ type: ARTIFACT_FRAME_SHELL.DOCUMENT_TYPE, html: 42 });
    port.postMessage({ type: ARTIFACT_FRAME_SHELL.DOCUMENT_TYPE, html: '<p>first</p>' });
    port.postMessage({ type: ARTIFACT_FRAME_SHELL.DOCUMENT_TYPE, html: '<p>second</p>' });
    for (let i = 0; i < 50 && writes.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
    await new Promise((r) => setTimeout(r, 50));
    assert.deepEqual(calls, ['open', 'write', 'close']);
    // srcdoc 처럼 늘 표준 모드가 되도록 표준 doctype 을 앞에 둔다
    assert.deepEqual(writes, ['<!DOCTYPE html><p>first</p>']);
  } finally {
    port?.close();
  }
});

test('셸: 최상위로 직접 열리면(부모 없음) 아무것도 보내지 않는다', () => {
  assert.equal(runShell({ topLevel: true }).posts.length, 0);
});

async function mountFrame(html: string) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' });
  Object.assign(globalThis, {
    window: dom.window, self: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true,
  });
  const root = createRoot(dom.window.document.getElementById('root')!);
  const render = (h: string) => act(async () => {
    root.render(<NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul"><ArtifactFrame html={h} title="T" /></NextIntlClientProvider>);
  });
  await render(html);
  return {
    dom,
    render,
    frame: () => dom.window.document.querySelector('iframe') as HTMLIFrameElement,
    cleanup: async () => { await act(async () => root.unmount()); dom.window.close(); },
  };
}

test('ArtifactFrame: sandbox 값은 그대로·allow-same-origin 없음·srcdoc 없음, src 는 셸', async () => {
  const m = await mountFrame('<p>a</p>');
  try {
    const f = m.frame();
    assert.equal(f.getAttribute('sandbox'), 'allow-scripts allow-popups allow-modals');
    assert.ok(!f.getAttribute('sandbox')!.includes('allow-same-origin'));
    assert.equal(f.getAttribute('referrerpolicy'), 'no-referrer');
    assert.equal(f.hasAttribute('srcdoc'), false);
    assert.equal(f.getAttribute('src'), ARTIFACT_FRAME_SHELL.PATH);
    assert.equal(f.getAttribute('title'), 'T');
  } finally {
    await m.cleanup();
  }
});

test('ArtifactFrame: 그 iframe 의 READY 에 지금 내용을 보내고, 내용이 바뀌면 iframe 을 새로 띄운다', async () => {
  const m = await mountFrame('<p>v1</p>');
  const ch1 = new MessageChannel();
  const ch2 = new MessageChannel();
  try {
    const first = m.frame();
    m.dom.window.dispatchEvent(messageEvent(m.dom.window, { source: first.contentWindow, data: READY, ports: [ch1.port2] }));
    assert.deepEqual(await nextMessage(ch1.port1), { type: ARTIFACT_FRAME_SHELL.DOCUMENT_TYPE, html: '<p>v1</p>' });

    await m.render('<p>v1</p>');
    assert.equal(m.frame(), first, '같은 내용이면 그대로');
    await m.render('<p>v2</p>');
    const second = m.frame();
    assert.notEqual(second, first, '내용이 바뀌면 새 iframe');
    assert.equal(second.getAttribute('src'), ARTIFACT_FRAME_SHELL.PATH);
    m.dom.window.dispatchEvent(messageEvent(m.dom.window, { source: second.contentWindow, data: READY, ports: [ch2.port2] }));
    assert.deepEqual(await nextMessage(ch2.port1), { type: ARTIFACT_FRAME_SHELL.DOCUMENT_TYPE, html: '<p>v2</p>' });
  } finally {
    ch1.port1.close();
    ch2.port1.close();
    await m.cleanup();
  }
});
