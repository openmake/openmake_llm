/**
 * 작업 검증 결과 뱃지(하네스 V1) — 종전 화면은 "완료" 만 보여 검증 없음·판정 불가가 검증 통과와 섞였다(완료 중 미실시 9·판정 불가 3).
 * 네 상태마다 다른 문구·색을 그리고, 값이 없으면(진행 중·이 값을 남기기 전의 작업) 그리지 않는다. 판정 불가는 완료(성공) 색을 쓰지 않는다.
 */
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
import { VerificationBadge } from '../../apps/web/components/agent-tasks/verification-badge';
import { verificationLabel } from '../../apps/web/lib/agent-task-verification';

async function render(status: string | null | undefined, messages: Record<string, unknown> = ko, locale = 'ko') {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/agent-tasks' });
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  const root = createRoot(document.getElementById('root')!);
  await act(async () => {
    root.render(<NextIntlClientProvider locale={locale} messages={messages} timeZone="Asia/Seoul"><VerificationBadge status={status} /></NextIntlClientProvider>);
  });
  const el = document.querySelector('[data-verification]') as HTMLElement | null;
  const out = { text: el?.textContent ?? null, className: el?.className ?? '', title: el?.getAttribute('title') ?? '' };
  await act(async () => root.unmount());
  return out;
}

test('네 상태는 서로 다른 문구로 그린다', async () => {
  const texts: Array<string | null> = [];
  // 한 번에 하나씩 — render 가 전역 document 를 바꾼다
  for (const s of ['passed', 'not_run', 'inconclusive', 'failed']) texts.push((await render(s)).text);
  assert.deepEqual(texts, ['검증 통과', '검증 없음', '판정 불가', '검증 실패']);
});

test('판정 불가는 성공 색이 아니라 주의 색, 실패는 위험 색', async () => {
  const inconclusive = await render('inconclusive');
  assert.match(inconclusive.className, /text-warn/);
  assert.doesNotMatch(inconclusive.className, /text-success/);
  assert.match((await render('failed')).className, /text-danger/);
  assert.match((await render('passed')).className, /text-success/);
  assert.match(inconclusive.title, /직접 확인/);
});

test('값이 없거나 모르는 값이면 그리지 않는다 — 옛 기록은 일괄 보정하지 않는다', async () => {
  assert.equal((await render(null)).text, null);
  assert.equal((await render(undefined)).text, null);
  assert.equal((await render('bogus')).text, null);
  assert.equal(verificationLabel('__proto__'), null);
});

test('모든 언어에 네 상태 문구와 설명이 있다', async () => {
  for (const [locale, messages] of Object.entries({ ko, en, ja, zh, de })) {
    const v = (messages as { agentTasks: { verification: Record<string, string> } }).agentTasks.verification;
    for (const k of ['passed', 'notRun', 'inconclusive', 'failed']) {
      assert.ok(v[k] && v[`${k}Hint`], `${locale}.${k}`);
    }
    assert.ok((await render('inconclusive', messages as Record<string, unknown>, locale)).text, locale);
  }
});
