/** 다운로드 화면의 터미널 CLI 안내 — 데스크톱 앱의 게시본이 없는 서버에서도 최신 릴리스로 보낸다. */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { fail, mount } from './install-harness';
import ko from '../../apps/web/messages/ko.json';
import DesktopAppPage from '../../apps/web/app/(workspace)/desktop-app/page';

test('게시본이 없어도 CLI 의 최신 릴리스를 새 탭으로 연다', async () => {
  const v = await mount(<QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } })}><DesktopAppPage /></QueryClientProvider>, { 'GET /api/desktop/latest': () => fail(404, 'NOT_FOUND', 'x') });
  try {
    await v.until(() => v.text().includes(ko.desktopApp.notPublished), '게시본 없음');
    const link = [...v.window.document.querySelectorAll('a')].find((a) => a.textContent === ko.desktopApp.cli.open);
    assert.ok(link, 'CLI 링크');
    assert.deepEqual([link.getAttribute('href'), link.target, link.rel], ['https://github.com/openmake/openmake_code/releases/latest', '_blank', 'noopener noreferrer']);
    assert.ok(v.text().includes(ko.desktopApp.cli.description));
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});
