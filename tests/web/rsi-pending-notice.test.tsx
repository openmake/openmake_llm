/**
 * /approvals 의 RSI 알림 — 관리자에게만 기다리는 건수와 링크를 보이고, 승인 단추는 두지 않는다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { fail, mount, ok, type Routes } from './install-harness';
import { BASE, frame, testId } from './rsi-fixtures';
import ApprovalsPage from '../../apps/web/app/(workspace)/approvals/page';
import { useAppStore } from '../../apps/web/lib/store';
import en from '../../apps/web/messages/en.json';
import ko from '../../apps/web/messages/ko.json';

const LIST = `GET ${BASE}/candidates`;
const waiting = (gated: number) => () => ok({ counts: { gated, draft: 9 }, candidates: [] });
const identity = (role: 'admin' | 'user') =>
  useAppStore.setState({ authResolved: true, auth: { currentUser: { id: '7', email: 'name@example.com', name: 'a', role }, isGuestMode: false } });
const open = (over: Routes, options = {}) => mount(frame(<ApprovalsPage />), {
  'GET /api/addons': () => ok({ addons: [] }), 'GET /api/agent-tasks/approvals/pending': () => ok({ pending: [] }), 'GET /api/agent-tasks/approvals/recent': () => ok({ decisions: [] }),
  'GET /api/users/me/agents/pending': () => ok({ agents: [] }), 'GET /api/agents/skills/drafts': () => ok({ drafts: [] }), 'GET /api/mcp/servers/drafts': () => ok([]), ...over,
}, options);

test('관리자: 기다리는 후보의 수와 /admin/rsi 링크만 보인다', async () => {
  identity('admin');
  const v = await open({ [LIST]: waiting(3) });
  try {
    await v.until(() => testId(v, 'rsi-pending') !== null, '알림');
    const notice = testId(v, 'rsi-pending')!;
    assert.ok(notice.textContent!.includes(ko.adminRsi.pending.notice.replace('{count}', '3')));
    assert.deepEqual([...notice.querySelectorAll('a')].map((a) => a.getAttribute('href')), ['/admin/rsi']);
    assert.equal(notice.querySelectorAll('button').length, 0, '승인은 여기서 하지 않는다');
  } finally { await v.cleanup(); }
  const english = await open({ [LIST]: waiting(1) }, { locale: 'en', messages: en });
  try {
    await english.until(() => testId(english, 'rsi-pending') !== null, '알림');
    assert.deepEqual(english.intlErrors, []);
  } finally { await english.cleanup(); }
});

test('기다리는 것이 없거나, 아직 없는 서버(404)거나, 읽지 못하면 아무것도 보이지 않는다', async () => {
  identity('admin');
  for (const reply of [waiting(0), () => fail(404, 'NOT_FOUND', 'x'), () => fail(500, 'INTERNAL', 'x')]) {
    const v = await open({ [LIST]: reply });
    try {
      await v.until(() => v.calls.some((c) => c.path === `${BASE}/candidates?status=gated&limit=1`), '물어봄');
      await v.settle();
      assert.equal(testId(v, 'rsi-pending'), null);
      assert.ok(v.text().includes(ko.approvals.title));
    } finally { await v.cleanup(); }
  }
});

test('관리자가 아니면 묻지도 보이지도 않는다', async () => {
  identity('user');
  const v = await open({ [LIST]: waiting(3) });
  try {
    await v.settle();
    assert.equal(testId(v, 'rsi-pending'), null);
    assert.deepEqual(v.calls.filter((c) => c.path.includes('rsi')), []);
  } finally { await v.cleanup(); }
});
