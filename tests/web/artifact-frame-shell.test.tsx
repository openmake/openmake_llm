/**
 * 아티팩트 셸 — srcdoc 대신 같은 출처의 셸 페이지(자기 CSP)를 iframe 으로 띄우고 문서를 MessagePort 로 넘긴다.
 * ① 부모 쪽 수락 판정(그 iframe 의 창·type·포트) ② 듣기 → src → 한 번만 전달 ③ 셸 HTML(실제 public 파일)의 약속·1회 수락
 * ④ ArtifactFrame 의 iframe 속성(sandbox 값 그대로, allow-same-origin 없음, srcdoc 없음)과 내용이 바뀌면 새 iframe.
 * ⑤ CSP 에 막힌 외부 자원 — 셸은 document.open() 뒤에 듣기를 걸어 호스트 이름만 앱 origin 부모에게, 부모는 그 iframe 의 창이
 *    보낸 것만 형식·길이·개수로 걸러 표시에 넘긴다.
 * (앱 CSP 아래에서 실제로 그려지는지·셸 CSP 가 막는지는 브라우저 실측 — PR 본문 표.)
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
import { ARTIFACT_FRAME_SHELL, loadArtifactShell, shellBlockedHosts, shellReadyPort } from '../../apps/web/lib/artifact-frame-shell';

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

const blocked = (hosts: unknown) => ({ type: ARTIFACT_FRAME_SHELL.BLOCKED_TYPE, hosts });

test('shellBlockedHosts: 그 iframe 의 창이 보낸 BLOCKED 만, 호스트 형식·길이·개수로 걸러 소문자·중복 없이', () => {
  const frameWin = {} as Window;
  assert.deepEqual(shellBlockedHosts({ source: frameWin, data: blocked(['Evil.Example.com', 'cdn.example.org:8443', '[::1]:9000']) }, frameWin),
    ['evil.example.com', 'cdn.example.org:8443', '[::1]:9000']);
  // 다른 창·type 이 다른 것·형식이 아닌 것은 null
  assert.equal(shellBlockedHosts({ source: {} as Window, data: blocked(['a.example']) }, frameWin), null);
  assert.equal(shellBlockedHosts({ source: frameWin, data: blocked(['a.example']) }, null), null);
  assert.equal(shellBlockedHosts({ source: frameWin, data: { type: ARTIFACT_FRAME_SHELL.READY_TYPE, hosts: ['a.example'] } }, frameWin), null);
  assert.equal(shellBlockedHosts({ source: frameWin, data: blocked('a.example') }, frameWin), null);
  // 호스트가 아닌 값(마크업·URL·경로·공백·구분 문자·지나치게 긴 이름·글자가 아닌 값)은 버린다
  assert.deepEqual(shellBlockedHosts({ source: frameWin, data: blocked([
    '<img src=x onerror=alert(1)>', 'https://a.example/x', 'a.example/x', 'a b.example', 'a.example;b', `${'a'.repeat(300)}.example`, 42, null, 'ok.example', 'OK.example',
  ]) }, frameWin), ['ok.example']);
  // 개수 상한
  const many = Array.from({ length: ARTIFACT_FRAME_SHELL.BLOCKED_HOSTS_MAX + 5 }, (_, i) => `h${i}.example`);
  assert.equal(shellBlockedHosts({ source: frameWin, data: blocked(many) }, frameWin)?.length, ARTIFACT_FRAME_SHELL.BLOCKED_HOSTS_MAX);
});

test('loadArtifactShell: onBlockedHosts 를 주면 그 iframe 의 BLOCKED 만 걸러 넘기고, 해제 뒤엔 받지 않는다', () => {
  const listenOn = new EventTarget();
  const frameWin = {} as Window;
  const frame = { contentWindow: frameWin, src: '' } as unknown as HTMLIFrameElement;
  const got: string[][] = [];
  const stop = loadArtifactShell(listenOn as unknown as Window, frame, 'x', (hosts) => got.push(hosts));
  listenOn.dispatchEvent(messageEvent(null, { source: {}, data: blocked(['sibling.example']) }));
  listenOn.dispatchEvent(messageEvent(null, { source: frameWin, data: blocked(['a.example', '<b>']) }));
  stop();
  listenOn.dispatchEvent(messageEvent(null, { source: frameWin, data: blocked(['late.example']) }));
  assert.deepEqual(got, [['a.example']]);
});

test('loadArtifactShell: onBlockedHosts 가 없으면 BLOCKED 를 듣지 않는다(새 탭)', () => {
  const listenOn = new EventTarget();
  const added: string[] = [];
  const add = listenOn.addEventListener.bind(listenOn);
  listenOn.addEventListener = (...args: Parameters<EventTarget['addEventListener']>) => { added.push(String(args[0])); add(...args); };
  const stop = loadArtifactShell(listenOn as unknown as Window, { contentWindow: {}, src: '' } as unknown as HTMLIFrameElement, 'x');
  stop();
  assert.deepEqual(added, ['message']);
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
  const listeners: { type: string; capture: unknown; fn: (e: { blockedURI: string }) => void }[] = [];
  const parent = { postMessage: (data: unknown, targetOrigin: string, transfer: MessagePort[]) => posts.push({ data, targetOrigin, transfer }) };
  const window: Record<string, unknown> = {};
  window.parent = opts.topLevel ? window : parent;
  const document = {
    // document.open() 은 그 전에 건 듣기를 모두 지운다 — 가짜 문서도 그렇게 해 듣기를 건 순서를 본다
    open: () => { calls.push('open'); listeners.length = 0; },
    write: (s: string) => { calls.push('write'); writes.push(s); },
    close: () => calls.push('close'),
    addEventListener: (type: string, fn: (e: { blockedURI: string }) => void, capture: unknown) => {
      calls.push(`listen:${type}`);
      listeners.push({ type, capture, fn });
    },
  };
  vm.runInNewContext(scripts[0], { window, document, location: { origin: 'https://chat.example.test' }, MessageChannel, URL });
  /** CSP 위반 이벤트를 듣기에 흘려 보낸다. */
  const violate = (blockedURI: string) => {
    for (const l of listeners) if (l.type === 'securitypolicyviolation') l.fn({ blockedURI });
  };
  return { posts, writes, calls, listeners, violate };
}

/** 셸에 문서 하나를 넘기고 그릴 때까지 기다린다. */
async function deliver(shell: ReturnType<typeof runShell>, html = '<p>doc</p>') {
  const port = shell.posts[0].transfer[0];
  port.postMessage({ type: ARTIFACT_FRAME_SHELL.DOCUMENT_TYPE, html });
  for (let i = 0; i < 50 && shell.writes.length === 0; i++) await new Promise((r) => setTimeout(r, 10));
  return port;
}

test('셸 파일: 메시지 이름·상한이 ARTIFACT_FRAME_SHELL 과 같다', () => {
  const html = readFileSync(SHELL_FILE, 'utf8');
  assert.ok(html.includes(`"${ARTIFACT_FRAME_SHELL.READY_TYPE}"`));
  assert.ok(html.includes(`"${ARTIFACT_FRAME_SHELL.DOCUMENT_TYPE}"`));
  assert.ok(html.includes(`"${ARTIFACT_FRAME_SHELL.BLOCKED_TYPE}"`));
  assert.ok(html.includes(`BLOCKED_HOSTS_MAX = ${ARTIFACT_FRAME_SHELL.BLOCKED_HOSTS_MAX};`));
  assert.ok(!/allow-same-origin/.test(html.replace(/<!--[\s\S]*?-->/g, '')));
});

test('셸: 막힌 외부 자원 듣기는 document.open() 뒤에 걸고, 호스트 이름만 앱 origin 부모에게 보낸다', async () => {
  const shell = runShell();
  assert.equal(shell.listeners.length, 0, '문서를 받기 전에는 듣지 않는다(open 이 지운다)');
  const port = await deliver(shell);
  try {
    assert.deepEqual(shell.calls, ['open', 'write', 'close', 'listen:securitypolicyviolation']);
    assert.equal(shell.listeners[0].capture, true);
    shell.violate('https://evil.example/collect?secret=1');
    shell.violate('inline');
    shell.violate('eval');
    shell.violate('data');
    shell.violate('blob:https://chat.example.test/0c6b');
    shell.violate('https://evil.example/again'); // 같은 호스트는 한 번만
    shell.violate('wss://socket.example:8443/x');
    const sent = shell.posts.slice(1).map((p) => ({ data: JSON.parse(JSON.stringify(p.data)), targetOrigin: p.targetOrigin }));
    assert.deepEqual(sent, [
      { data: blocked(['evil.example']), targetOrigin: 'https://chat.example.test' },
      { data: blocked(['evil.example', 'socket.example:8443']), targetOrigin: 'https://chat.example.test' },
    ]);
    // 개수 상한 — 그 뒤 새 호스트는 보내지 않는다
    for (let i = 0; i < ARTIFACT_FRAME_SHELL.BLOCKED_HOSTS_MAX + 5; i++) shell.violate(`https://h${i}.example/`);
    const last = JSON.parse(JSON.stringify(shell.posts[shell.posts.length - 1].data));
    assert.equal(last.hosts.length, ARTIFACT_FRAME_SHELL.BLOCKED_HOSTS_MAX);
  } finally {
    port.close();
  }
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
    assert.deepEqual(calls, ['open', 'write', 'close', 'listen:securitypolicyviolation']);
    // srcdoc 처럼 늘 표준 모드가 되도록 표준 doctype 을 앞에 둔다
    assert.deepEqual(writes, ['<!DOCTYPE html><p>first</p>']);
  } finally {
    port?.close();
  }
});

test('셸: 최상위로 직접 열리면(부모 없음) 아무것도 보내지 않는다', () => {
  assert.equal(runShell({ topLevel: true }).posts.length, 0);
});

async function mountFrame(html: string, onBlockedHostsChange?: (hosts: string[]) => void) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' });
  Object.assign(globalThis, {
    window: dom.window, self: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true,
  });
  const root = createRoot(dom.window.document.getElementById('root')!);
  const render = (h: string) => act(async () => {
    root.render(
      <NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul">
        <ArtifactFrame html={h} title="T" onBlockedHostsChange={onBlockedHostsChange} />
      </NextIntlClientProvider>,
    );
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

test('ArtifactFrame: onBlockedHostsChange — 띄울 때 비우고, 그 iframe 의 BLOCKED 를 걸러 넘기고, 새 문서·내릴 때 다시 비운다', async () => {
  const got: string[][] = [];
  const m = await mountFrame('<p>v1</p>', (hosts) => got.push(hosts));
  try {
    assert.deepEqual(got, [[]]);
    const first = m.frame();
    m.dom.window.dispatchEvent(messageEvent(m.dom.window, { source: {}, data: blocked(['sibling.example']) }));
    m.dom.window.dispatchEvent(messageEvent(m.dom.window, { source: first.contentWindow, data: blocked(['evil.example', '"><x>']) }));
    assert.deepEqual(got, [[], ['evil.example']]);
    await m.render('<p>v2</p>');
    // 옛 iframe 을 내릴 때 비우고 새 iframe 을 띄울 때 다시 비운다 — 옛 iframe 이 늦게 보낸 것은 받지 않는다
    assert.deepEqual(got.slice(2), [[], []]);
    m.dom.window.dispatchEvent(messageEvent(m.dom.window, { source: first.contentWindow, data: blocked(['late.example']) }));
    assert.equal(got.length, 4);
  } finally {
    await m.cleanup();
  }
  assert.deepEqual(got[got.length - 1], []);
});
