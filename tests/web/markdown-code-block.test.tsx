/**
 * 코드 블록 머리(시안 v2) — pre 만 있던 것에 언어 표시 · 줄바꿈 토글 · 복사. 원시 HTML 경로는 그대로 없다(rehype-raw 미사용).
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import ko from '../../apps/web/messages/ko.json';
import { Markdown } from '../../apps/web/components/chat/markdown';

const BASH = '켜려면:\n\n```bash\nvllm serve Qwen/Qwen3-8B --enable-prefix-caching\n```\n';

const html = (content: string) => renderToStaticMarkup(
  <NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul">
    <Markdown content={content} />
  </NextIntlClientProvider>,
);

test('머리에 언어 · 줄바꿈 · 복사가 있고 본문은 하이라이트된 pre 다', () => {
  const doc = new JSDOM(html(BASH)).window.document;
  const block = doc.querySelector('[data-code-block]')!;
  assert.ok(block);
  const buttons = [...block.querySelectorAll('button')];
  assert.deepEqual(buttons.map((b) => b.textContent), ['줄바꿈', '복사']);
  assert.equal(buttons[0].getAttribute('aria-pressed'), 'false');
  assert.match(block.textContent ?? '', /^bash/);
  const pre = block.querySelector('pre')!;
  assert.match(pre.className, /overflow-x-auto/);
  assert.match(pre.querySelector('code')!.className, /language-bash/);
  assert.equal(pre.textContent, 'vllm serve Qwen/Qwen3-8B --enable-prefix-caching\n');
});

test('언어가 없으면 "코드", 인라인 코드는 머리 없이 그대로', () => {
  const doc = new JSDOM(html('```\nplain text\n```\n\n문장 속 `inline` 코드')).window.document;
  const blocks = doc.querySelectorAll('[data-code-block]');
  assert.equal(blocks.length, 1);
  assert.match(blocks[0].textContent ?? '', /^코드줄바꿈복사/);
  const inline = [...doc.querySelectorAll('code')].find((c) => c.textContent === 'inline')!;
  assert.equal(inline.closest('[data-code-block]'), null);
});

test('원시 HTML 은 코드 블록 밖에서도 요소가 되지 않는다(rehype-raw 금지 유지)', () => {
  const out = html('<script>alert(1)</script>\n\n<b>굵게</b>\n\n```html\n<b>코드</b>\n```');
  assert.doesNotMatch(out, /<script|<b>/);
});

test('복사는 코드 원문(끝 줄바꿈 하나 뗌)을 클립보드에 넣고 "복사됨"을 잠깐 보인다 · 줄바꿈 토글은 pre 를 감싼다', async () => {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  Object.assign(globalThis, { window: dom.window, self: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  const originalNavigator = Object.getOwnPropertyDescriptor(globalThis, 'navigator');
  const writes: string[] = [];
  Object.defineProperty(dom.window.navigator, 'clipboard', { configurable: true, value: { writeText: async (s: string) => { writes.push(s); } } });
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: dom.window.navigator });
  const root = createRoot(document.getElementById('root')!);
  try {
    await act(async () => {
      root.render(
        <NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul">
          <Markdown content={'```ts\nconst a = [1];\nconst b = a.map((x) => x * 2);\n```'} />
        </NextIntlClientProvider>,
      );
    });
    const [wrap, copy] = [...document.querySelectorAll<HTMLButtonElement>('[data-code-block] button')];
    await act(async () => { copy.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
    assert.deepEqual(writes, ['const a = [1];\nconst b = a.map((x) => x * 2);']);
    assert.equal(copy.textContent, '복사됨');

    await act(async () => { wrap.dispatchEvent(new dom.window.MouseEvent('click', { bubbles: true })); });
    assert.equal(wrap.getAttribute('aria-pressed'), 'true');
    const pre = document.querySelector('[data-code-block] pre')!;
    assert.match(pre.className, /whitespace-pre-wrap/);
    assert.doesNotMatch(pre.className, /overflow-x-auto/);
  } finally {
    await act(async () => root.unmount());
    if (originalNavigator) Object.defineProperty(globalThis, 'navigator', originalNavigator);
  }
});
