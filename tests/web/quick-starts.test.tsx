import assert from 'node:assert/strict';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import ko from '../../apps/web/messages/ko.json';
import en from '../../apps/web/messages/en.json';
import ja from '../../apps/web/messages/ja.json';
import zh from '../../apps/web/messages/zh.json';
import de from '../../apps/web/messages/de.json';
import { MessageList } from '../../apps/web/components/chat/message-list';
import { useAppStore } from '../../apps/web/lib/store';

// 시안 v2 .x-sug 의 짧은 설명(한 줄) — 좁은 폭에서도 말줄임 없이 읽힌다(묶음 8 · E10 · E16)
const koreanDescriptions = [
  '긴 글을 핵심만 정리해요',
  '찾아서 출처와 함께 정리해요',
  '문제를 단계로 나눠 살펴봐요',
  '아이디어를 넓게 펼쳐 봐요',
];
const locales = { ko, en, ja, zh, de };

async function mount(locale: keyof typeof locales) {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/' });
  Object.assign(globalThis, {
    window: dom.window, self: dom.window, document: dom.window.document,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window), IS_REACT_ACT_ENVIRONMENT: true,
  });
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  useAppStore.setState(useAppStore.getInitialState(), true);
  const root = createRoot(document.getElementById('root')!);
  await act(async () => {
    root.render(<NextIntlClientProvider locale={locale} messages={locales[locale]} timeZone="Asia/Seoul"><MessageList /></NextIntlClientProvider>);
  });
  return async () => {
    await act(async () => root.unmount());
    dom.window.close();
  };
}

test('empty chat shows an explanation under each quick-start label', async () => {
  const cleanup = await mount('ko');
  try {
    for (const [index, start] of Object.values(ko.chat.quickStarts).entries()) {
      const button = [...document.querySelector('[data-testid="quick-starts"]')!.querySelectorAll('button')].find((b) => b.textContent?.includes(start.label));
      assert.ok(button, start.label);
      assert.ok(button.textContent?.includes(koreanDescriptions[index]), `${start.label} must show its explanation`);
    }
  } finally {
    await cleanup();
  }
});

for (const locale of Object.keys(locales) as (keyof typeof locales)[]) {
  test(`${locale}: descriptions remain visible and clicking them only prefills the original prompt`, async () => {
    const cleanup = await mount(locale);
    try {
      const buttons = [...document.querySelector('[data-testid="quick-starts"]')!.querySelectorAll('button')];
      assert.equal(buttons.length, 4);
      for (const start of Object.values(locales[locale].chat.quickStarts)) {
        assert.ok(start.description.trim());
        const button = buttons.find((b) => b.textContent?.includes(start.label));
        assert.ok(button, start.label);
        const description = [...button.querySelectorAll('span')].find((s) => s.textContent === start.description);
        assert.ok(description, start.description);
        await act(async () => description.dispatchEvent(new window.MouseEvent('click', { bubbles: true })));
        assert.equal(useAppStore.getState().inputDraft, start.prompt);
        assert.deepEqual(useAppStore.getState().chatHistory, []);
        assert.equal(useAppStore.getState().isGenerating, false);
        assert.equal(useAppStore.getState().resendRequest, null);
      }
    } finally {
      await cleanup();
    }
  });
}

test('quick-start cards disappear once a conversation has messages', async () => {
  const cleanup = await mount('ko');
  try {
    await act(async () => useAppStore.setState({ chatHistory: [{ role: 'user', content: 'Hello' }] }));
    assert.ok(document.body.textContent?.includes('Hello'));
    for (const description of koreanDescriptions) assert.ok(!document.body.textContent?.includes(description));
  } finally {
    await cleanup();
  }
});
