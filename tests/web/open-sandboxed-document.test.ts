/**
 * 작업 산출물(HTML/SVG) "새 탭 열기" — 앱 origin 을 물려받는 blob: URL 대신
 * sandbox iframe 하나만 담은 셸 문서로 연다. allow-same-origin 은 절대 주지 않는다.
 * 그 iframe 은 아티팩트 셸 페이지를 띄우고 본문은 postMessage(포트)로 받는다 — 새 창 문서에는 스크립트도 본문도 없다.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import { ARTIFACT_FRAME_SHELL } from '../../apps/web/lib/artifact-frame-shell';
import { buildSandboxShellHtml, openSandboxedDocument } from '../../apps/web/lib/open-sandboxed-document';

test('buildSandboxShellHtml: sandbox 는 allow-scripts allow-popups 만, allow-same-origin·srcdoc·스크립트·인라인 스타일 없음', () => {
  const html = buildSandboxShellHtml('t');
  assert.ok(html.includes('sandbox="allow-scripts allow-popups"'));
  assert.ok(!html.includes('allow-same-origin'));
  assert.ok(!html.includes('srcdoc'));
  assert.equal((html.match(/<iframe\b/g) ?? []).length, 1);
  assert.equal((html.match(/<script\b/g) ?? []).length, 0);
  // 새 창은 앱 CSP 를 물려받는다 — style-src 에 막히는 인라인 <style>·style 속성을 두지 않는다(레이아웃은 CSSOM 으로)
  assert.equal((html.match(/<style\b|\sstyle=/g) ?? []).length, 0);
});

test('buildSandboxShellHtml: 제목도 이스케이프', () => {
  const html = buildSandboxShellHtml('</title><script>x</script>"');
  assert.ok(html.includes('<title>&lt;/title&gt;&lt;script&gt;x&lt;/script&gt;&quot;</title>'));
  assert.ok(html.includes('title="&lt;/title&gt;&lt;script&gt;x&lt;/script&gt;&quot;"'));
  assert.equal((html.match(/<script\b/g) ?? []).length, 0);
});

test('openSandboxedDocument: 새 창엔 셸 iframe 만 쓰고, 그 iframe 의 READY 에 본문을 포트로 보낸다', async () => {
  const app = new JSDOM('', { url: 'https://chat.example.test/agent-tasks' });
  const popup = new JSDOM('', { url: 'https://chat.example.test/' });
  const opened: unknown[][] = [];
  Object.assign(popup.window, { opener: app.window });
  Object.assign(app.window, { open: (...args: unknown[]) => { opened.push(args); return popup.window; } });
  Object.assign(globalThis, { window: app.window, document: app.window.document });
  const content = '<script>parent.postMessage("x","*")</script><p>body</p>';
  const ch = new MessageChannel();
  try {
    openSandboxedDocument(content, 'text/html', 'Report');
    assert.deepEqual(opened, [['', '_blank']]);
    assert.equal(popup.window.opener, null, 'opener 를 끊는다');
    const doc = popup.window.document;
    assert.equal(doc.querySelectorAll('script').length, 0, '새 창에는 스크립트가 없다');
    assert.ok(!doc.documentElement.outerHTML.includes('body</p>'), '본문은 새 창 문서에 쓰지 않는다');
    const frame = doc.querySelector('iframe')!;
    assert.equal(frame.getAttribute('sandbox'), 'allow-scripts allow-popups');
    assert.equal(frame.hasAttribute('srcdoc'), false);
    assert.equal(frame.getAttribute('src'), ARTIFACT_FRAME_SHELL.PATH);
    assert.equal(frame.style.width, '100%', '레이아웃은 CSSOM 으로 준다');
    assert.equal(doc.body.style.margin, '0px');

    // 셸은 '준비됨'을 자기 부모(새 창)로 보낸다 — 앱이 새 창에 건 듣기가 받아 포트로 본문을 보낸다
    const ready = new popup.window.Event('message');
    for (const [k, v] of Object.entries({ source: frame.contentWindow, data: { type: ARTIFACT_FRAME_SHELL.READY_TYPE }, ports: [ch.port2] })) {
      Object.defineProperty(ready, k, { value: v });
    }
    const got = new Promise((done) => {
      const timer = setTimeout(() => done(null), 1000);
      ch.port1.onmessage = (e) => { clearTimeout(timer); done(e.data); };
    });
    popup.window.dispatchEvent(ready);
    assert.deepEqual(await got, { type: ARTIFACT_FRAME_SHELL.DOCUMENT_TYPE, html: content });
  } finally {
    ch.port1.close();
    app.window.close();
    popup.window.close();
  }
});
