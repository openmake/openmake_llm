/**
 * 승인 카드의 "이 대화에서 이 서버 계속 허용"(2026-12-21) — 서버가 허락한 승인에만 선택지와 안내가 보이고, 고르면 승인 본문에
 * allowServerInChat 을 싣는다. 계속 허용한 서버의 도구 줄에는 "이 대화에서 허용됨" 이 붙고 펼쳐서 거둘 수 있다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { ToolCallCards } from '../../apps/web/components/chat/tool-call-cards';
import { useAppStore } from '../../apps/web/lib/store';
import { finishToolCall, startToolCall, type ToolCallView } from '../../apps/web/lib/tool-calls';
import ko from '../../apps/web/messages/ko.json';
import en from '../../apps/web/messages/en.json';
import ja from '../../apps/web/messages/ja.json';
import zh from '../../apps/web/messages/zh.json';
import de from '../../apps/web/messages/de.json';
import { withComposer, type Harness } from './composer-socket-harness';
import { fail, mount, ok, type Call, type Routes } from './install-harness';

const T = ko.chatApproval;
const C = ko.chat.toolCards;
const streamId = '3f2b9c1e-7d4a-4e21-9b6f-0c8d1e2f3a4b';
const approvalId = 'apv_chat:session_1';
const approveRoute = `POST /api/chat/approvals/${encodeURIComponent(approvalId)}/approve`;
const hint = T.allowServerHint.replace('{server}', 'crm');
const allowButton = (h: Harness) => h.view.byText('button', T.allowServer);

async function showApproval(h: Harness, extra: Record<string, unknown>) {
  await act(async () => h.ws().open());
  await h.type('질문');
  await h.send();
  await h.serverSays({ type: 'token', streamId, seq: 1, token: '부분 답변' });
  await h.serverSays({
    type: 'chat_approval_pending', streamId, seq: 2, approvalId, toolName: 'crm::search',
    args: {}, riskClass: 'network', expiresAt: Date.now() + 60_000, ...extra,
  });
}

test('서버가 허락한 승인 — 선택지와 "쓰기를 포함한 모든 도구" 안내가 보이고, 고르면 allowServerInChat 을 싣는다', async () => {
  const bodies: unknown[] = [];
  await withComposer(async (h) => {
    await showApproval(h, { serverName: 'crm', canAllowServer: true });
    assert.ok(h.view.text().includes(hint), '무엇을 허용하는지 서버 이름과 함께 알린다');
    assert.equal(allowButton(h)?.getAttribute('aria-describedby'), `allow-server-${approvalId}`);
    await h.view.click(h.view.button(T.allowServer));
    assert.deepEqual(bodies, [{ allowServerInChat: true }]);
    assert.equal(allowButton(h)?.disabled, true, '보낸 뒤에는 다시 누르지 못한다');
    await h.serverSays({ type: 'chat_approval_decided', streamId, seq: 3, approvalId, decision: 'approved' });
    assert.ok(!allowButton(h));
    assert.deepEqual(h.view.intlErrors, []);
  }, { [approveRoute]: (c: Call) => { bodies.push(c.body); return ok({ ok: true }); } } as Routes, { withMessages: true });
});

test('"승인" 은 이번만 — 본문에 허용을 싣지 않는다. 실패하면 다시 고를 수 있다', async () => {
  const bodies: unknown[] = [];
  await withComposer(async (h) => {
    await showApproval(h, { serverName: 'crm', canAllowServer: true });
    await h.view.click(h.view.button(T.allowServer));
    assert.equal(allowButton(h)?.disabled, false, '기록에 실패하면 카드가 남는다');
    await h.view.click(h.view.button(T.approve));
    assert.deepEqual(bodies, [{ allowServerInChat: true }, {}]);
  }, { [approveRoute]: (c: Call) => { bodies.push(c.body); return bodies.length === 1 ? fail(500, 'INTERNAL_ERROR', '일시 오류') : ok({ ok: true }); } } as Routes, { withMessages: true });
});

test('허락하지 않은 승인(정책이 모두 묻는 경우 · 내장 도구 · 옛 서버)에는 선택지도 안내도 없다', async () => {
  for (const extra of [{ serverName: 'crm' }, {}]) {
    await withComposer(async (h) => {
      await showApproval(h, extra);
      assert.ok(h.view.byText('button', T.approve));
      assert.ok(!allowButton(h));
      assert.ok(!h.view.text().includes(T.allowServerHint.slice(0, 10)));
    }, {}, { withMessages: true });
  }
});

const summary = { ok: true, durationMs: 1200, args: '{"q":"x"}', preview: '결과', allowedServerKey: 'srv-1', allowedServerName: 'crm' };
const allowedCall = (): ToolCallView => finishToolCall(startToolCall([], 'crm::search'), 'crm::search', summary)[0];
const revokeRoute = 'DELETE /api/chat/approvals/allowed/s1/srv-1';

test('요약의 허용 서버가 도구 호출에 남고, 없으면 붙지 않는다', () => {
  assert.deepEqual(allowedCall().allowedServer, { key: 'srv-1', name: 'crm' });
  const plain = finishToolCall([], 'crm::search', { ok: true, durationMs: 1 });
  assert.ok(!('allowedServer' in plain[0]));
});

test('허용한 서버의 도구 줄 — 표시가 붙고, 펼쳐서 거두면 취소 안내로 바뀐다. 이미 거뒀으면(404) 같은 안내다', async () => {
  for (const respond of [() => ok({ ok: true }), () => fail(404, 'NOT_FOUND', '없음')]) {
    useAppStore.setState({ currentSessionId: 's1' });
    let sent = 0;
    const view = await mount(<ToolCallCards calls={[allowedCall(), { toolName: 'bash', status: 'done', durationMs: 5 }]} />, { [revokeRoute]: () => { sent += 1; return respond(); } });
    try {
      const lines = [...view.window.document.querySelectorAll('li')].map((li) => li.textContent ?? '');
      assert.ok(lines[0].includes(C.serverAllowed));
      assert.ok(!lines[1].includes(C.serverAllowed));
      await view.click(view.button(C.serverAllowUndo));
      assert.equal(sent, 1);
      assert.ok(view.text().includes(C.serverAllowUndone.replace('{server}', 'crm')));
      assert.ok(!view.byText('button', C.serverAllowUndo));
      assert.deepEqual(view.intlErrors, []);
    } finally {
      await view.cleanup();
      useAppStore.setState({ currentSessionId: null });
    }
  }
});

test('취소에 실패하면 까닭을 보이고 다시 누를 수 있다', async () => {
  useAppStore.setState({ currentSessionId: 's1' });
  const view = await mount(<ToolCallCards calls={[allowedCall()]} />, { [revokeRoute]: () => fail(500, 'INTERNAL_ERROR', '일시 오류') });
  try {
    await view.click(view.button(C.serverAllowUndo));
    assert.ok(view.text().includes(C.serverAllowUndoFailed.replace('{error}', '일시 오류')));
    assert.equal(view.button(C.serverAllowUndo).disabled, false);
  } finally {
    await view.cleanup();
    useAppStore.setState({ currentSessionId: null });
  }
});

test('다섯 언어 모두 — 안내에 서버 이름 자리가 있고 빈 문구가 없다', () => {
  for (const m of [ko, en, ja, zh, de]) {
    assert.ok(m.chatApproval.allowServer);
    assert.ok(m.chatApproval.allowServerHint.includes('{server}'));
    for (const k of ['serverAllowedNote', 'serverAllowUndone'] as const) assert.ok(m.chat.toolCards[k].includes('{server}'));
    assert.ok(m.chat.toolCards.serverAllowUndoFailed.includes('{error}'));
    assert.ok(m.chat.toolCards.serverAllowed && m.chat.toolCards.serverAllowUndo);
  }
});
