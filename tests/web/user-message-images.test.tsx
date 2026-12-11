/**
 * 사용자 말풍선에 그 메시지에 붙인 이미지를 썸네일로 그린다(components/chat/user-message-images.tsx).
 *  - 이미지만 보낸 메시지는 빈 말풍선 대신 썸네일만 보인다(종전엔 본문만 그려 빈 말풍선이었다).
 *  - 본문이 있으면 썸네일 아래에 본문 말풍선. 한 장은 원래 비율로 크기만 제한하고, 여러 장은 정사각 타일로 줄바꿈한다.
 *  - 대체 문구는 "첨부한 이미지 n/N"(한 장이면 번호 없이) — 5개 언어.
 *  - 다시 연 대화는 서버가 돌려준 이미지만 그린다. 지금 서버는 채팅 이미지를 저장하지 않아 돌려주지 않으므로 종전 말풍선 그대로다.
 *  - data:image 와 같은 출처 경로만 그린다 — 외부 주소는 요청하지 않는다.
 *  - 실제 컴포저로 이미지만 보내면 보낸 그 이미지가 말풍선에 보인다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import ko from '../../apps/web/messages/ko.json';
import en from '../../apps/web/messages/en.json';
import ja from '../../apps/web/messages/ja.json';
import zh from '../../apps/web/messages/zh.json';
import de from '../../apps/web/messages/de.json';
import { MessageList } from '../../apps/web/components/chat/message-list';
import { openChatSession } from '../../apps/web/lib/open-chat-session';
import { useAppStore } from '../../apps/web/lib/store';
import { mount, ok, type Routes, type View } from './install-harness';
import { history, withComposer } from './composer-socket-harness';

const PNG = 'data:image/png;base64,iVBORw0KGgo=';
const JPG = 'data:image/jpeg;base64,/9j/4AAQ';
const WEBP = 'data:image/webp;base64,UklGRg==';
const locales = { ko, en, ja, zh, de };
type ChatHistory = ReturnType<typeof useAppStore.getState>['chatHistory'];

/** 메시지 목록만 그린다 — 히스토리는 그린 뒤에 넣는다(스크롤 대역을 먼저 깔아야 해서) */
async function withMessageList(
  fn: (view: View) => Promise<void>,
  { locale = 'ko', routes = {} }: { locale?: keyof typeof locales; routes?: Routes } = {},
) {
  useAppStore.setState(useAppStore.getInitialState(), true);
  const view = await mount(<MessageList />, routes, { locale, messages: locales[locale] });
  view.window.HTMLElement.prototype.scrollIntoView = () => {};
  try {
    await fn(view);
    assert.deepEqual(view.intlErrors, [], '빠지거나 깨진 문구가 없다');
  } finally {
    await view.cleanup();
    useAppStore.setState(useAppStore.getInitialState(), true);
  }
}

async function show(view: View, chatHistory: ChatHistory) {
  await act(async () => useAppStore.getState().setChatHistory(() => chatHistory));
  await view.settle();
}

/** 사용자 메시지 한 줄(오른쪽 정렬 행)의 썸네일·본문 말풍선 */
function userRows(root: ParentNode) {
  return [...root.querySelectorAll<HTMLElement>('div.space-y-6 > div.flex.justify-end')].map((row) => ({
    row,
    images: [...row.querySelectorAll<HTMLImageElement>('[data-testid="user-message-images"] img')],
    bubble: row.querySelector<HTMLElement>('[data-testid="user-bubble"]'),
  }));
}

const classes = (el: Element) => new Set(el.getAttribute('class')?.split(/\s+/));

test('이미지만 보낸 메시지는 빈 말풍선 없이 썸네일만 — 원래 비율로 크기를 제한한다', async () => {
  await withMessageList(async (view) => {
    await show(view, [{ role: 'user', content: '', images: [PNG] }, { role: 'assistant', content: '고양이 사진이네요.' }]);
    const [row] = userRows(view.window.document);
    assert.equal(row.images.length, 1);
    const [img] = row.images;
    assert.equal(img.getAttribute('src'), PNG, '보낸 이미지 그대로');
    assert.equal(img.getAttribute('alt'), '첨부한 이미지', '한 장이면 번호 없이');
    assert.equal(row.bubble?.outerHTML ?? null, null, '빈 본문 말풍선을 그리지 않는다');
    for (const c of ['max-h-64', 'max-w-full', 'w-auto', 'h-auto', 'object-contain']) assert.ok(classes(img).has(c), `큰 이미지 크기 제한: ${c}`);
    assert.equal(img.getAttribute('loading'), 'lazy');
  });
});

test('본문과 여러 장 — 썸네일 타일이 본문 말풍선 위에, 번호 붙은 대체 문구', async () => {
  await withMessageList(async (view) => {
    await show(view, [{ role: 'user', content: '이 세 장을 비교해줘', images: [PNG, JPG, WEBP] }]);
    const [row] = userRows(view.window.document);
    assert.deepEqual(row.images.map((img) => img.getAttribute('src')), [PNG, JPG, WEBP], '붙인 순서대로');
    assert.deepEqual(row.images.map((img) => img.getAttribute('alt')), ['첨부한 이미지 1/3', '첨부한 이미지 2/3', '첨부한 이미지 3/3']);
    for (const img of row.images) {
      for (const c of ['h-28', 'w-28', 'object-cover']) assert.ok(classes(img).has(c), `정사각 타일: ${c}`);
    }
    const grid = row.row.querySelector('[data-testid="user-message-images"]')!;
    assert.ok(classes(grid).has('flex-wrap'), '여러 장은 줄바꿈한다');
    assert.ok(row.bubble, '본문 말풍선이 있다');
    assert.equal(row.bubble.textContent, '이 세 장을 비교해줘');
    assert.ok(grid.compareDocumentPosition(row.bubble) & view.window.Node.DOCUMENT_POSITION_FOLLOWING, '썸네일이 본문 위에');
  });
});

test('이미지 없는 메시지는 종전 말풍선 그대로', async () => {
  await withMessageList(async (view) => {
    await show(view, [{ role: 'user', content: '그냥 질문' }, { role: 'user', content: '빈 배열', images: [] }]);
    const rows = userRows(view.window.document);
    assert.deepEqual(rows.map((r) => r.images.length), [0, 0]);
    assert.deepEqual(rows.map((r) => r.bubble?.textContent), ['그냥 질문', '빈 배열']);
    assert.equal(view.window.document.querySelector('[data-testid="user-message-images"]')?.outerHTML ?? null, null);
  });
});

test('다시 연 대화 — 서버가 돌려준 이미지는 그리고, 돌려주지 않으면(지금 서버) 종전 말풍선 그대로', async () => {
  const messages = {
    withImages: [{ id: 1, role: 'user', content: '', images: [PNG] }, { id: 2, role: 'assistant', content: '답' }],
    // 지금 서버(conversation_messages)는 채팅 이미지를 저장하지 않는다 — 이미지만 보낸 메시지는 본문 '' 만 온다
    asStoredToday: [{ id: 3, role: 'user', content: '' }, { id: 4, role: 'assistant', content: '답' }],
  };
  await withMessageList(async (view) => {
    assert.equal(await act(() => openChatSession('withImages')), 'opened');
    await view.settle();
    let [row] = userRows(view.window.document);
    assert.deepEqual(row.images.map((img) => img.getAttribute('src')), [PNG]);
    assert.equal(row.bubble?.outerHTML ?? null, null);

    assert.equal(await act(() => openChatSession('asStoredToday')), 'opened');
    await view.settle();
    [row] = userRows(view.window.document);
    assert.equal(row.images.length, 0);
    assert.ok(row.bubble, '그릴 이미지가 없으면 종전처럼 본문 말풍선을 그린다');
    assert.equal(row.bubble.textContent, '');
  }, {
    routes: {
      'GET /api/chat/sessions/withImages/messages': () => ok({ messages: messages.withImages }),
      'GET /api/chat/sessions/asStoredToday/messages': () => ok({ messages: messages.asStoredToday }),
    },
  });
});

test('data:image 와 같은 출처 경로만 그린다 — 외부 주소·다른 data 형식은 요청하지 않는다', async () => {
  await withMessageList(async (view) => {
    await show(view, [
      {
        role: 'user',
        content: '이거 봐줘',
        images: ['https://tracker.example/a.png', '//tracker.example/b.png', '/\\tracker.example/c.png', 'javascript:alert(1)', 'data:text/html,<b>x</b>', '/generated/ok.png'],
      },
      { role: 'user', content: '', images: ['https://tracker.example/only.png'] },
    ]);
    const [mixed, externalOnly] = userRows(view.window.document);
    assert.deepEqual(mixed.images.map((img) => img.getAttribute('src')), ['/generated/ok.png']);
    assert.equal(mixed.images[0].getAttribute('alt'), '첨부한 이미지', '그리는 장수로 번호를 센다');
    assert.equal(mixed.bubble?.textContent, '이거 봐줘');
    assert.equal(externalOnly.images.length, 0);
    assert.ok(externalOnly.bubble, '그릴 이미지가 하나도 없으면 종전 말풍선');
    assert.equal(view.window.document.querySelectorAll('img[src*="tracker.example"]').length, 0);
  });
});

for (const locale of Object.keys(locales) as (keyof typeof locales)[]) {
  test(`${locale}: 대체 문구가 번역되고 장마다 다르다`, async () => {
    await withMessageList(async (view) => {
      await show(view, [{ role: 'user', content: '', images: [PNG] }, { role: 'user', content: '', images: [PNG, JPG] }]);
      const [single, pair] = userRows(view.window.document);
      const one = single.images[0].getAttribute('alt')!;
      const alts = pair.images.map((img) => img.getAttribute('alt')!);
      for (const alt of [one, ...alts]) {
        assert.ok(alt.trim().length > 0, '대체 문구가 비지 않는다');
        assert.doesNotMatch(alt, /[{}]/, '자리표시자가 남지 않는다');
      }
      assert.doesNotMatch(one, /\d/, '한 장이면 번호 없이');
      assert.notEqual(alts[0], alts[1]);
      assert.match(alts[0], /1/);
      assert.match(alts[1], /2/);
    }, { locale });
  });
}

test('실제 컴포저로 이미지만 보내면 보낸 그 이미지가 말풍선에 보인다', async () => {
  await withComposer(async (h) => {
    const doc = h.view.window.document;
    h.view.window.HTMLElement.prototype.scrollIntoView = () => {};
    const host = doc.createElement('div');
    doc.body.appendChild(host);
    const list = createRoot(host);
    await act(async () => {
      list.render(<NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul"><MessageList /></NextIntlClientProvider>);
    });
    try {
      await act(async () => h.ws().open());
      await h.attach(h.file('photo.png', 'png-bytes', 'image/png'));
      await h.send();
      const [chat] = h.ws().chats();
      assert.equal(chat.message, '');
      const sent = (chat.images as string[])[0];
      assert.match(sent, /^data:image\/png;base64,/);

      await h.view.settle();
      const [row] = userRows(host);
      assert.ok(row, '사용자 말풍선 행이 있다');
      assert.deepEqual(row.images.map((img) => img.getAttribute('src')), [sent], '보낸 이미지가 썸네일로 보인다');
      assert.equal(row.images[0].getAttribute('alt'), '첨부한 이미지');
      assert.equal(row.bubble?.outerHTML ?? null, null, '빈 말풍선이 아니다');
      assert.equal(history().filter((m) => m.role === 'user').length, 1);
    } finally {
      await act(async () => list.unmount());
      host.remove();
    }
  });
});
