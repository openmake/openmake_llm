/**
 * 다시 연 대화에 남은 아티팩트 태그 원문 — 원문 대신 "저장 안 됨" 카드로 그린다(2026-12-12).
 *
 * 서버가 오류로 끊긴 답을 받은 토큰 원문 그대로 저장해(이제는 태그를 걷어 내 저장한다), 예전 행을 다시 열면
 * `<artifact …>` 여는 태그와 끊긴 HTML 이 답 글로 보였다. DB 는 고치지 않으므로 화면이 나눈다:
 *  - 태그 원문 자리에 카드(제목 · "저장 안 됨"), 앞 글과 뒤 안내 인용(⚠️)은 그대로
 *  - 카드를 누르면 받은 본문이 패널에 열리고, 패널은 서버가 필요한 동작(공유 · 댓글 · 변환 내보내기)을 감추고 한 줄 안내를 둔다
 *  - 저장본 자리표시(`[[artifact:id]]`)와 태그 없는 답은 종전대로
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import ko from '../../apps/web/messages/ko.json';
import { ArtifactPanel } from '../../apps/web/components/chat/artifact-panel';
import { MessageList } from '../../apps/web/components/chat/message-list';
import { ApiClient } from '../../apps/web/lib/api-client';
import { openChatSession } from '../../apps/web/lib/open-chat-session';
import { splitRawArtifacts } from '../../apps/web/lib/raw-artifacts';
import { useAppStore } from '../../apps/web/lib/store';

const NOTICE = '오류로 응답이 중단되었습니다. 위 내용은 중단 시점까지의 부분 응답입니다.';
const OPEN = '<artifact id="q3-report" kind="html" title="3분기 보고서" lang="html">';
const BODY = '<!doctype html>\n<html lang="ko"><body><h1>3분기 보고서</h1><table><thead><tr><th>지역</th>';
/** 예전 서버 오류 경로가 저장한 꼴 — 받은 토큰 원문 + 안내 인용 */
const LEGACY_ERROR_ROW = `분기 보고서를 HTML 로 만들게요.\n\n${OPEN}\n${BODY}\n\n> ⚠️ ${NOTICE}`;

function stubServer(t: TestContext, messages: Array<{ id: number; role: string; content: string }>, artifacts: unknown[] = []) {
  return t.mock.method(ApiClient, 'get', async (url: string) => {
    if (url.includes('/api/chat/sessions/S/messages')) return { data: { messages } };
    if (url.includes('/api/sessions/S/artifacts')) return { data: { artifacts } };
    return { data: {} };
  });
}

async function mount() {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/', pretendToBeVisual: true });
  Object.assign(globalThis, {
    window: dom.window, self: dom.window, document: dom.window.document,
    getComputedStyle: dom.window.getComputedStyle.bind(dom.window),
    localStorage: dom.window.localStorage, IS_REACT_ACT_ENVIRONMENT: true,
  });
  dom.window.HTMLElement.prototype.scrollIntoView = () => {};
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const root = createRoot(document.getElementById('root')!);
  await act(async () => {
    root.render(
      <QueryClientProvider client={queryClient}>
        <NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul">
          <MessageList />
          <ArtifactPanel />
        </NextIntlClientProvider>
      </QueryClientProvider>,
    );
  });
  return async () => {
    await act(async () => root.unmount());
    queryClient.clear();
    dom.window.close();
  };
}

async function open() {
  useAppStore.setState(useAppStore.getInitialState(), true);
  await act(async () => { await openChatSession('S'); });
  await act(async () => {});
}

const chats = () => [...document.querySelectorAll('[data-chip-title]')]
  .filter((el) => !el.closest('aside'))
  .map((el) => ({ title: el.textContent?.trim() ?? '', meta: el.nextElementSibling?.textContent ?? '', button: el.closest('button')! }));
const listText = () => [...document.body.childNodes].map((n) => (n as HTMLElement).textContent ?? '').join('');
const panel = () => [...document.querySelectorAll('aside')].find((a) => a.querySelector('[role=tablist]')) ?? null;

test('splitRawArtifacts — 닫히지 않은 블록은 안내 인용 앞까지, 닫힌 블록은 닫는 태그까지, 태그 없으면 null', () => {
  const legacy = splitRawArtifacts(LEGACY_ERROR_ROW)!;
  assert.equal(legacy.length, 3);
  assert.deepEqual(legacy[0], { text: '분기 보고서를 HTML 로 만들게요.\n\n' });
  assert.ok('artifact' in legacy[1]);
  if ('artifact' in legacy[1]) {
    assert.deepEqual(
      { id: legacy[1].artifact.id, kind: legacy[1].artifact.kind, title: legacy[1].artifact.title, lang: legacy[1].artifact.lang, unsaved: legacy[1].artifact.unsaved },
      { id: 'q3-report', kind: 'html', title: '3분기 보고서', lang: 'html', unsaved: true },
    );
    assert.equal(legacy[1].artifact.content, BODY);
  }
  assert.deepEqual(legacy[2], { text: `\n\n> ⚠️ ${NOTICE}` });

  const closed = splitRawArtifacts(`앞 <artifact id=a kind='code' lang=py>print(1)</artifact> 뒤`)!;
  assert.deepEqual(closed.map((s) => ('artifact' in s ? `A:${s.artifact.id}:${s.artifact.lang}:${s.artifact.content}` : `T:${s.text}`)), ['T:앞 ', 'A:a:py:print(1)', 'T: 뒤']);

  // 닫는 태그 없이 끝난 답(출력 한도) — 끝까지가 본문
  const truncated = splitRawArtifacts(`${OPEN}${BODY}`)!;
  assert.equal(truncated.length, 1);
  assert.ok('artifact' in truncated[0] && truncated[0].artifact.content === BODY);

  assert.equal(splitRawArtifacts('태그 없는 답 — [[artifact:a1]] 와 a < b'), null);
  assert.equal(splitRawArtifacts('<artifact> 라는 낱말만'), null);
});

test('예전 오류 행 — 태그 원문 대신 "저장 안 됨" 카드, 앞 글과 안내는 그대로, 누르면 받은 본문이 패널에(서버 동작 감춤)', async (t) => {
  stubServer(t, [
    { id: 1, role: 'user', content: '분기 보고서를 HTML 로 만들어 줘' },
    { id: 2, role: 'assistant', content: LEGACY_ERROR_ROW },
  ]);
  const cleanup = await mount();
  try {
    await open();
    const text = listText();
    assert.ok(!text.includes('<artifact'), '여는 태그 원문이 보이지 않는다');
    assert.ok(!text.includes('<!doctype'), '끊긴 HTML 원문이 답 글로 보이지 않는다');
    assert.ok(text.includes('분기 보고서를 HTML 로 만들게요.'), '앞 글은 그대로');
    assert.ok(text.includes(NOTICE), '안내 인용은 그대로');
    const [chip, ...more] = chats();
    assert.equal(more.length, 0, '카드는 하나');
    assert.equal(chip.title, '3분기 보고서');
    assert.ok(chip.meta.includes(ko.artifacts.panel.unsaved), `카드에 "저장 안 됨": ${chip.meta}`);
    assert.equal(useAppStore.getState().artifacts.length, 0, '누르기 전에는 store 를 건드리지 않는다');

    await act(async () => { chip.button.click(); });
    await act(async () => {});
    const a = useAppStore.getState().artifacts.find((x) => x.id === 'q3-report');
    assert.ok(a?.unsaved, '받은 본문이 저장 안 됨으로 올라간다');
    assert.equal(a?.content, BODY);
    assert.ok(!a?.content.includes('⚠️'), '안내 인용은 본문에 섞이지 않는다');
    assert.ok(panel(), '패널이 열린다');
    assert.ok(document.querySelector('[data-testid="artifact-unsaved-notice"]'), '패널 한 줄 안내');
    const panelButtons = [...panel()!.querySelectorAll('button')];
    assert.ok(!panelButtons.some((b) => b.getAttribute('aria-label') === '공유'), '공유 없음');
    assert.ok(!panelButtons.some((b) => (b.textContent ?? '').trim().startsWith('댓글')), '댓글 없음');
  } finally {
    await cleanup();
  }
});

test('코드 펜스 · 인라인 코드 안 태그 예시는 글 그대로, 여는 태그 안에서 끊긴 행은 안내가 먹히지 않는다', async (t) => {
  stubServer(t, [
    { id: 1, role: 'user', content: '태그 쓰는 법' },
    { id: 2, role: 'assistant', content: '태그는 이렇게 써요.\n\n```xml\n<artifact id="demo" kind="html" title="예시">\n<p>안녕</p>\n</artifact>\n```\n\n인라인으로는 `<artifact id="x">` 처럼 적어요.' },
    { id: 3, role: 'user', content: '보고서' },
    { id: 4, role: 'assistant', content: `보고서를 만들게요.\n\n<artifact id="q3" ki\n\n> ⚠️ ${NOTICE}` },
  ]);
  const cleanup = await mount();
  try {
    await open();
    assert.equal(chats().length, 0, '예시도 잘린 여는 태그도 카드가 아니다');
    const code = [...document.querySelectorAll('pre')].map((el) => el.textContent ?? '').join('\n');
    assert.ok(code.includes('<artifact id="demo" kind="html" title="예시">'), `펜스 안 예시는 코드로 그대로: ${code}`);
    const text = listText();
    assert.ok(text.includes('<artifact id="x">'), '인라인 코드 예시도 그대로');
    assert.ok(text.includes('보고서를 만들게요.'), '끊긴 행의 앞 글은 그대로');
    assert.ok(text.includes(NOTICE), '안내 인용이 아티팩트 본문으로 먹히지 않는다');
    assert.ok(!text.includes('<artifact id="q3"'), '잘린 여는 태그 원문은 보이지 않는다');
  } finally {
    await cleanup();
  }
});

test('저장본 자리표시와 태그 없는 답은 종전대로 — 닫힌 태그 원문만 카드가 된다', async (t) => {
  stubServer(t, [
    { id: 1, role: 'user', content: '보고서' },
    { id: 2, role: 'assistant', content: '정리했어요.\n\n[[artifact:a1]]' },
    { id: 3, role: 'user', content: '설명' },
    { id: 4, role: 'assistant', content: '그냥 글로 된 답이에요. a < b 인 경우도 있어요.' },
    { id: 5, role: 'user', content: '코드' },
    { id: 6, role: 'assistant', content: `코드예요.\n\n<artifact id="snippet" kind="code" title="예제" lang="python">print(1)</artifact>\n\n끝.\n\n> ⚠️ ${NOTICE}` },
  ], [{ artifact_id: 'a1', kind: 'document', title: '분기 보고서 초안', language: null, content: '# 초안' }]);
  const cleanup = await mount();
  try {
    await open();
    const cards = chats();
    assert.deepEqual(cards.map((c) => c.title), ['분기 보고서 초안', '예제']);
    assert.ok(!cards[0].meta.includes(ko.artifacts.panel.unsaved), '저장본은 "저장 안 됨" 이 아니다');
    assert.ok(cards[1].meta.includes(ko.artifacts.panel.unsaved));
    const text = listText();
    assert.ok(text.includes('그냥 글로 된 답이에요. a < b 인 경우도 있어요.'), '태그 없는 답은 그대로');
    assert.ok(!text.includes('</artifact>') && !text.includes('print(1)'), '닫힌 태그 원문 · 본문이 글로 보이지 않는다');
    assert.ok(text.includes('끝.'), '닫는 태그 뒤 글은 그대로');
  } finally {
    await cleanup();
  }
});
