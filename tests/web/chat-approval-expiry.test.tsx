import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { act } from 'react';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';
import { history, withComposer, type Harness } from './composer-socket-harness';
import { fail, ok } from './install-harness';

const streamId = '3f2b9c1e-7d4a-4e21-9b6f-0c8d1e2f3a4b';
const approvalId = 'apv_chat:session_1';
const approveRoute = `POST /api/chat/approvals/${encodeURIComponent(approvalId)}/approve`;
const approveButton = (h: Harness) => h.view.byText('button', ko.chatApproval.approve);

async function showApproval(h: Harness) {
  await act(async () => h.ws().open());
  await h.type('질문');
  await h.send();
  await h.serverSays({ type: 'token', streamId, seq: 1, token: '부분 답변' });
  await h.serverSays({
    type: 'chat_approval_pending', streamId, seq: 2, approvalId, toolName: 'run_command',
    args: {}, riskClass: 'exec', expiresAt: Date.now() + 60_000,
  });
  assert.ok(approveButton(h), '대기 승인 카드가 표시된다');
}

test('대체된 스트림은 승인 카드를 닫고 안내를 한 번만 표시한다', async () => {
  await withComposer(async (h) => {
    await showApproval(h);
    const event = { type: 'aborted', streamId, seq: 3, abortReason: 'superseded' };
    await h.serverSays(event);
    await h.serverSays(event);

    assert.ok(!approveButton(h), '승인 버튼이 사라진다');
    assert.deepEqual(useAppStore.getState().pendingChatApprovals, []);
    assert.equal(useAppStore.getState().isGenerating, false);
    assert.ok(h.view.text().includes(ko.chatSocket.streamSuperseded));
    assert.deepEqual(history().filter((m) => m.notice).map((m) => m.content), [ko.chatSocket.streamSuperseded]);
    assert.deepEqual(h.view.intlErrors, []);
  }, {}, { withMessages: true });
});

test('결정 응답 404는 승인 카드를 만료로 닫고 진행 중인 답변을 보존한다', async () => {
  await withComposer(async (h) => {
    await showApproval(h);
    await h.view.click(h.view.button(ko.chatApproval.approve));

    assert.ok(!approveButton(h), '승인 버튼이 사라진다');
    assert.ok(!h.view.byText('button', ko.chatApproval.reject), '거절 버튼이 사라진다');
    assert.deepEqual(useAppStore.getState().pendingChatApprovals, []);
    assert.ok(h.view.text().includes(ko.chatApproval.expired));
    assert.ok(!h.view.text().includes('누락 응답'));

    await h.serverSays({ type: 'token', streamId, seq: 3, token: ' 계속' });
    await h.serverSays({ type: 'done', streamId, seq: 4 });
    assert.deepEqual(history().filter((m) => m.role === 'assistant').map((m) => [m.content, m.streaming]), [['부분 답변 계속', false]]);
    assert.deepEqual(h.view.intlErrors, []);
  }, { [approveRoute]: () => fail(404, 'NOT_FOUND', '누락 응답') }, { withMessages: true });
});

test('결정 응답 500은 실패를 표시하고 같은 승인을 다시 보낼 수 있다', async () => {
  let tries = 0;
  await withComposer(async (h) => {
    await showApproval(h);
    await h.view.click(h.view.button(ko.chatApproval.approve));

    assert.ok(h.view.text().includes(ko.chat.approvals.processFailed.replace('{error}', '일시 오류')));
    assert.equal(approveButton(h)?.disabled, false);
    await h.view.click(h.view.button(ko.chatApproval.approve));
    assert.equal(tries, 2);
    assert.equal(approveButton(h)?.disabled, true);
    await h.serverSays({ type: 'chat_approval_decided', streamId, seq: 3, approvalId, decision: 'approved' });
    assert.ok(!approveButton(h), '결정 이벤트가 승인 카드를 닫는다');
  }, { [approveRoute]: () => ++tries === 1 ? fail(500, 'INTERNAL_ERROR', '일시 오류') : ok({ ok: true }) }, { withMessages: true });
});
