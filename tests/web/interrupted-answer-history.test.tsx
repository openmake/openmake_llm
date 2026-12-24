/** 다시 연 대화의 중단된 답 — 받은 데까지의 글 뒤에 "멈춤" 안내를 붙이고, 받은 글이 없으면 안내만 남긴다. 생각은 답으로 올리지 않는다. */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { act } from 'react';
import ko from '../../apps/web/messages/ko.json';
import { openChatSession } from '../../apps/web/lib/open-chat-session';
import { mergeSavedAnswer, withStoppedNotice } from '../../apps/web/lib/saved-answer';
import { toWireHistory } from '../../apps/web/lib/chat-history-wire';
import { ok } from './install-harness';
import { history, withComposer } from './composer-socket-harness';

const SID = 'sess-interrupted';
const STOPPED = ko.chatSocket.streamStopped;

test('withStoppedNotice — 중단된 답에만 안내를 붙인다', () => {
  const shown = (content: string, reasoning?: string) => ({ role: 'assistant', content, reasoning });
  const roles = (saved: { role: string; interrupted?: boolean }, m: ReturnType<typeof shown>) =>
    withStoppedNotice(saved, m).map((x) => ('noticeKind' in x ? x.noticeKind : x.role));
  assert.deepEqual(roles({ role: 'assistant' }, shown('답')), ['assistant']);
  assert.deepEqual(roles({ role: 'assistant', interrupted: true }, shown('앞부분')), ['assistant', 'stopped']);
  assert.deepEqual(roles({ role: 'assistant', interrupted: true }, shown('', '생각')), ['assistant', 'stopped']);
  assert.deepEqual(roles({ role: 'assistant', interrupted: true }, shown('')), ['stopped']);
  assert.deepEqual(roles({ role: 'user', interrupted: true }, shown('질문')), ['assistant'], '사용자 메시지는 그대로');
});

test('다시 연 대화 — 중단된 턴이 "멈춤" 안내로 보이고 다음 요청에 빈 답을 싣지 않는다', async () => {
  const messages = [
    { id: 1, role: 'user', content: '첫 질문' },
    { id: 2, role: 'assistant', content: '앞부분만 받은 답', interrupted: true },
    { id: 3, role: 'user', content: '둘째 질문' },
    { id: 4, role: 'assistant', content: '', thinking: '생각만 했다', interrupted: true },
    { id: 5, role: 'user', content: '셋째 질문' },
    { id: 6, role: 'assistant', content: '', interrupted: true },
  ];
  await withComposer(async (h) => {
    await act(async () => { assert.equal(await openChatSession(SID), 'opened'); });
    await h.view.settle(20);
    assert.deepEqual(history().map((m) => m.noticeKind ?? m.role), ['user', 'assistant', 'stopped', 'user', 'assistant', 'stopped', 'user', 'stopped']);
    assert.equal(history()[4].content, '', '생각을 답으로 올리지 않는다');
    const notes = [...h.view.window.document.querySelectorAll('[data-testid="answer-stopped"]')];
    assert.equal(notes.length, 3);
    for (const note of notes) assert.ok(note.textContent?.includes(STOPPED), '화면 언어의 문구가 보인다');
    assert.deepEqual(toWireHistory(history(), 0).map((m) => m.content), ['첫 질문', '앞부분만 받은 답', '둘째 질문', '셋째 질문']);
    assert.deepEqual(h.view.intlErrors, []);
  }, { [`GET /api/chat/sessions/${SID}/messages`]: () => ok({ messages }) }, { withMessages: true });
});

test('끊긴 답을 저장본으로 맞출 때도 중단된 답이면 안내를 붙인다', () => {
  const local = [{ role: 'user', content: '질문' }, { role: 'assistant', content: '앞', streaming: true }];
  const merged = mergeSavedAnswer(local, [{ id: 1, role: 'user', content: '질문' }, { id: 2, role: 'assistant', content: '앞부분', interrupted: true }] as never);
  assert.deepEqual(merged?.map((m) => [m.role, m.content]), [['user', '질문'], ['assistant', '앞부분'], ['system', '']]);
});
