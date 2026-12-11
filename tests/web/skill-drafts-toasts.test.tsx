/**
 * 스킬 초안 승인함의 알림 — 알림창(window.alert)이 아니라 토스트다(시안 v2 "window.alert → Toast").
 * 실패는 오류 토스트(첫 줄 무엇이 실패했는지, 둘째 줄 원인), 일괄 처리의 부분 성공은 안내 토스트.
 * 거부·일괄 처리는 앱 확인 대화상자(ConfirmHost)를 거친다 — 시험은 그 대화상자에서 확인을 누른다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { SkillDrafts } from '../../apps/web/addons/skill-runtime/components/skill-drafts';
import { ConfirmHost } from '../../apps/web/components/confirm-host';
import { connectToastHost, type ToastRequest } from '../../apps/web/lib/toast';
import ko from '../../apps/web/messages/ko.json';
import { answerConfirm } from './confirm-test-helpers';
import { fail, mount, ok, type Routes } from './install-harness';

const d = ko.skillLibrary.draft;
const DRAFTS = [
  { id: 'sk1', name: 'review', description: '코드 리뷰', category: 'general' },
  { id: 'sk2', name: 'summary', description: '요약', category: 'general' },
];

async function drafts(routes: Routes) {
  const v = await mount(<><SkillDrafts /><ConfirmHost /></>, { 'GET /api/agents/skills/drafts?target=user': () => ok({ drafts: DRAFTS }), ...routes });
  const toasts: ToastRequest[] = [];
  const release = connectToastHost((request) => { toasts.push(request); });
  await v.until(() => v.text().includes('review'), '초안 목록');
  return { v, toasts, release };
}

test('승인이 거절되면 오류 토스트 — 첫 줄 "승인 실패", 둘째 줄 서버가 준 원인', async () => {
  const { v, toasts, release } = await drafts({
    'POST /api/agents/skills/sk1/approve': () => fail(409, 'SKILL_NOT_DRAFT', '이미 처리된 스킬입니다'),
  });
  try {
    await v.click(v.byText('button', d.approve)!);
    await v.until(() => toasts.length > 0, '토스트');
    assert.deepEqual(toasts, [{ tone: 'error', message: d.approveFailed, detail: '이미 처리된 스킬입니다' }]);
    assert.deepEqual(v.intlErrors, []);
  } finally { release(); await v.cleanup(); }
});

test('거부가 실패해도 오류 토스트', async () => {
  const { v, toasts, release } = await drafts({
    'POST /api/agents/skills/sk1/reject': () => fail(403, 'FORBIDDEN', '권한이 없습니다'),
  });
  try {
    await v.click(v.byText('button', d.reject)!);
    await answerConfirm(v.window, true);
    await v.until(() => toasts.length > 0, '토스트');
    assert.deepEqual(toasts, [{ tone: 'error', message: d.rejectFailed, detail: '권한이 없습니다' }]);
  } finally { release(); await v.cleanup(); }
});

test('일괄 처리 — 실패는 오류 토스트, 일부만 처리되면 몇 개인지 안내 토스트', async () => {
  for (const [answer, expected] of [
    [() => fail(500, 'INTERNAL_ERROR', '일시적인 오류'), { tone: 'error', message: d.bulk.failed, detail: '일시적인 오류' }],
    [() => ok({ succeeded: 1, requested: 2 }), { tone: 'info', message: d.bulk.partial.replace('{total}', '2').replace('{ok}', '1') }],
  ] as const) {
    const { v, toasts, release } = await drafts({ 'POST /api/agents/skills/drafts/bulk': answer });
    try {
      const selectAll = v.window.document.querySelector<HTMLInputElement>('input[type="checkbox"]')!;
      await v.click(selectAll);
      await v.until(() => !v.byText('button', d.bulk.approve)!.disabled, '선택 승인 단추');
      await v.click(v.byText('button', d.bulk.approve)!);
      await answerConfirm(v.window, true);
      await v.until(() => toasts.length > 0, '토스트');
      assert.deepEqual(toasts, [expected]);
      assert.deepEqual(v.calls.filter((c) => c.method === 'POST').map((c) => c.body), [{ skillIds: ['sk1', 'sk2'], action: 'approve' }]);
      assert.deepEqual(v.intlErrors, []);
    } finally { release(); await v.cleanup(); }
  }
});
