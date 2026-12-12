/**
 * 물결표 취소선 — 범위를 적은 물결표("3~5개 … 10~20분") 둘 사이가 취소선으로 그려지던 결함(2026-12-01 보고).
 * remark-gfm 기본값이 `~한 개~` 도 취소선으로 보기 때문이다. 웹의 마크다운 렌더러 셋(본문·사고 패널·공유 문서)
 * 모두 `~~두 개~~` 만 취소선으로 그린다.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';
import ko from '../../apps/web/messages/ko.json';
import { Markdown } from '../../apps/web/components/chat/markdown';
import { ThinkingMarkdown } from '../../apps/web/components/chat/thinking-markdown';
import { ConversationShareDocumentView } from '../../apps/web/components/chat/conversation-share-document';

const intl = (node: React.ReactNode) => renderToStaticMarkup(
  <NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul">{node}</NextIntlClientProvider>,
);

const RENDERERS: Record<string, (text: string) => string> = {
  '본문(Markdown)': (text) => intl(<Markdown content={text} />),
  '사고 패널(ThinkingMarkdown)': (text) => renderToStaticMarkup(<ThinkingMarkdown text={text} />),
  '공유 문서(ConversationShareDocumentView)': (text) => intl(
    <ConversationShareDocumentView document={{ schemaVersion: 1, title: '제목', messages: [{ role: 'assistant', content: text }] }} />,
  ),
};

for (const [name, render] of Object.entries(RENDERERS)) {
  test(`${name} — 범위를 적은 물결표는 취소선이 아니라 글자 그대로 보인다`, () => {
    const out = render('하루 3~5개, 한 번에 10~20분 정도');
    assert.doesNotMatch(out, /<del/);
    assert.match(out, /하루 3~5개, 한 번에 10~20분 정도/);
  });

  test(`${name} — 물결표 한 개로 감싼 글도 취소선이 아니다`, () => {
    const out = render('약 ~5분~ 걸린다');
    assert.doesNotMatch(out, /<del/);
    assert.match(out, /약 ~5분~ 걸린다/);
  });

  test(`${name} — 물결표 두 개로 감싼 글은 취소선으로 그린다`, () => {
    const out = render('가격 ~~1만 원~~ 8천 원, 3~5일 배송');
    assert.match(out, /<del>1만 원<\/del>/);
    assert.match(out, /8천 원, 3~5일 배송/);
    assert.doesNotMatch(out, /~~/);
  });
}

test('chat preserves soft breaks without doubling explicit breaks', () => {
  const html = intl(<Markdown content={'701\n702  \n703'} />);
  assert.equal(html.match(/<br\s*\/?>/g)?.length, 2);
});
