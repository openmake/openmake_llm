/**
 * 요청 하나를 보내는 화면의 오류 글 — 서버가 거절했거나 닿지 못했을 때만 그 까닭을 말한다.
 * 화면 코드의 오류(`TypeError` 등)는 영어 원문이라, 화면의 글로 알린다.
 */
import { fail, mount, ok } from './install-harness';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import en from '../../apps/web/messages/en.json';
import ApiAccessPage from '../../apps/web/app/(workspace)/api-access/page';
import ArtifactsGalleryPage from '../../apps/web/app/(workspace)/artifacts/page';
import LoginPage from '../../apps/web/app/login/page';
import RegisterPage from '../../apps/web/app/register/page';
import SetupPage from '../../apps/web/app/setup/page';
import { ArtifactShareModal } from '../../apps/web/components/chat/artifact-share-modal';
import { PasswordForm } from '../../apps/web/components/settings/password-form';
import { connectToastHost } from '../../apps/web/lib/toast';

const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {}, bfcacheId: 'request' };
const RAW = "Cannot read properties of undefined (reading 'x')";
const artifact = { sessionId: 's', artifactId: 'a', kind: 'html', lang: null, title: 'Chart', version: 1, createdAt: '2026-01-01T00:00:00Z', published: true, publicationId: 'p', visibility: 'link', icon: null };

/** [화면, 오류가 나는 요청, 단추(없으면 그리면서 부른다), 화면의 글] */
const SCREENS: [string, ReactNode, string, string | null, string][] = [
  ['로그인', <LoginPage />, 'POST /api/auth/login', 'button[type="submit"]', en.auth.login.loginFailed],
  ['가입', <RegisterPage />, 'POST /api/auth/register', 'button[type="submit"]', en.auth.register.registerFailed],
  ['첫 실행 설정', <SetupPage />, 'POST /api/setup', 'button[type="submit"]', en.setup.failed],
  ['비밀번호 변경', <PasswordForm />, 'PUT /api/auth/password', en.settings.passwordChange.title, en.settings.password.changeFailed],
  ['API 접근', <ApiAccessPage />, 'GET /api/api-keys', null, en.apiAccess.loadFailed],
  ['공유', <ArtifactShareModal sessionId="s" artifactId="a" onCloseAction={() => {}} />, 'POST /api/sessions/s/artifacts/a/publish', en.artifacts.share.publish, en.artifacts.share.publishFailed],
  ['보관함', <ArtifactsGalleryPage />, 'GET /api/artifacts/pub/p/open', en.artifacts.page.openViewer, en.artifacts.page.viewerOpenFailed],
];

/** 요청이 그렇게 끝나면 화면이나 토스트에 `expected` 가 나온다 — 나온 뒤의 글을 돌려준다 */
async function shown([name, page, request, button]: (typeof SCREENS)[number], answer: () => Response, expected: string): Promise<string> {
  const queryClient = new QueryClient();
  const toasts: string[] = [];
  const disconnect = connectToastHost(({ message, detail }) => toasts.push(`${message} ${detail ?? ''}`));
  const v = await mount(
    <AppRouterContext.Provider value={router as never}><QueryClientProvider client={queryClient}>{page}</QueryClientProvider></AppRouterContext.Provider>,
    {
      'GET /api/setup/status': () => ok({ setupNeeded: request.endsWith('/setup') }),
      'GET /api/auth/providers': () => ok({ providers: [] }),
      'GET /api/auth/password': () => ok({ currentPasswordRequired: true, recentOAuthLogin: false }),
      'GET /api/artifacts/gallery': () => ok({ items: [artifact] }),
      [request]: answer,
    },
    { locale: 'en', messages: en },
  );
  try {
    const doc = v.window.document;
    await v.settle(30);
    for (const el of doc.querySelectorAll<HTMLInputElement>('input[required],input[type="password"]')) await v.type(el, { email: 'u@example.com', date: '2000-01-01' }[el.type] ?? 'Pass@12345');
    for (const el of doc.querySelectorAll('input[type="checkbox"]')) await v.click(el);
    if (button) await v.click(doc.querySelector('button[type="submit"]') ?? [...doc.querySelectorAll('button')].find((b) => b.textContent?.trim() === button || b.getAttribute('aria-label') === button)!);
    const text = () => v.text() + toasts.join();
    await v.until(() => text().includes(expected), `${name} 의 글 "${expected}"`);
    return text();
  } finally {
    disconnect();
    await v.cleanup();
    queryClient.clear();
  }
}

test('화면 코드의 오류는 화면의 글로 알리고, 서버가 거절한 까닭과 끊긴 연결은 그대로 말한다', async () => {
  for (const screen of SCREENS) {
    const broken = await shown(screen, () => { throw new TypeError(RAW); }, screen[4]);
    assert.ok(!broken.includes(RAW), `${screen[0]}: ${broken.slice(-300)}`);
    await shown(screen, () => fail(400, 'BAD_REQUEST', 'Reason from the server'), 'Reason from the server');
    await shown(screen, () => { throw new TypeError('Failed to fetch'); }, en.toast.networkFailure);
  }
});
