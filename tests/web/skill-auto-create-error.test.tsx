/** 스킬 자동 생성의 실패 — 이벤트로 온 오류와 HTTP 로 거절된 오류가 모두 화면 언어의 글로 보인다. */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';

import en from '../../apps/web/messages/en.json';
import { SkillWorkspacePanel } from '../../apps/web/addons/skill-runtime/pages/skill-library-page';
import { fail, mount, ok } from './install-harness';

const router = { push() {}, replace() {}, refresh() {}, prefetch() {}, back() {}, forward() {} } as never;
const event = (data: unknown) => new Response(`event: error\ndata: ${JSON.stringify(data)}\n\n`, { headers: { 'content-type': 'text/event-stream' } });
const codes = en.serverErrors.codes;

test('자동 생성이 실패하면 코드로 옮긴 까닭을 보이고 응답 원문을 늘어놓지 않는다', async () => {
  const cases: [Response, string][] = [
    [event({ success: false, status: 429, error: { code: 'DRAFT_LIMIT_EXCEEDED', message: 'DRAFT_LIMIT_EXCEEDED: 20/20' } }), codes.DRAFT_LIMIT_EXCEEDED],
    [event({ success: false, status: 500, error: { code: 'INTERNAL_ERROR', message: 'boom' } }), 'boom'],
    [fail(403, 'FEATURE_ADMIN_ONLY', '현재 admin 만 사용 가능합니다.'), en.skillLibrary.failedStatus.replace('{status}', '403').replace('{error}', codes.FEATURE_ADMIN_ONLY)],
    [new Response('<html>502</html>', { status: 502 }), en.skillLibrary.failedStatus.replace('{status}', '502').replace('{error}', "The server couldn't handle the request (502). Try again shortly.")],
  ];
  for (const [answer, expected] of cases) {
    const v = await mount(
      <AppRouterContext.Provider value={router}><SkillWorkspacePanel view="create" query="" refreshKey={0} onRefresh={() => {}} onInstall={() => {}} onSelectItem={() => {}} /></AppRouterContext.Provider>,
      { 'GET /api/agents/skills': () => ok([]), 'POST /api/agents/skills/auto-create': () => answer },
      { locale: 'en', messages: en },
    );
    try {
      await v.click(v.button(en.skillLibrary.autoButton));
      const form = () => v.window.document.querySelector('form')!;
      await v.type(form().querySelector('textarea')!, 'purpose');
      await v.click(form().querySelector('button[type=submit]')!);
      await v.until(() => !!form().querySelector('.text-danger'), expected);
      assert.equal(form().querySelector('.text-danger')!.textContent, expected);
    } finally {
      await v.cleanup();
    }
  }
});
