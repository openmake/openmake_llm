/**
 * 실제 컴포저에서 보낸 문장이 어디로 가는지 — 조사형 보고서 자동 위임의 낱말 일치를 좁힌 뒤(2026-12-06).
 *  - 조사·보고서 뜻이 아닌 문장(종전 오탐)은 채팅 WS 로 간다 — 에이전트 작업을 만들지 않는다.
 *  - "…를 조사해서 보고서로 만들어줘", "search … and write a report" 는 종전대로 POST /api/agent-tasks → execute(high-risk).
 * 상태는 라이브와 같다: Thinking 켬 · 에이전트 토글 꺼짐 · 가로채기 모드 없음 · 첨부 없음.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { act } from 'react';
import { useAppStore } from '../../apps/web/lib/store';
import { ok } from './install-harness';
import { history, withComposer } from './composer-socket-harness';

const TASK_ID = '00000000-0000-4000-8000-000000000001';
const routes = {
  'POST /api/agent-tasks': () => ok({ task: { id: TASK_ID, status: 'pending' } }),
  [`POST /api/agent-tasks/${TASK_ID}/execute`]: () => ok({ taskId: TASK_ID, queued: false }),
};

const TO_CHAT = [
  '알아보기 쉽게 HTML 보고서로 정리해줘',
  '조사하지 말고 아는 범위에서 보고서로 써줘',
  'Write a report on this research paper',
];
const TO_TASK = [
  'AI 반도체 시장을 조사해서 보고서로 만들어줘. max_turns는 4로 설정하세요.',
  '최대 4턴으로 AI 반도체 시장을 조사해서 보고서로 만들어줘',
  'AI 반도체 시장을 조사해서 보고서로 만들어줘',
  'Search the latest EV battery news and write a report',
];

for (const [text, expectTask] of [...TO_CHAT.map((t) => [t, false] as const), ...TO_TASK.map((t) => [t, true] as const)]) {
  test(`${expectTask ? '에이전트 작업' : '채팅'}: ${text}`, async () => {
    await withComposer(async (h) => {
      await act(async () => h.ws().open());
      assert.equal(useAppStore.getState().agentTaskMode, false);
      assert.equal(useAppStore.getState().activeChatMode, null);
      await h.type(text);
      await h.send();
      await h.view.settle(50);
      const posts = h.view.calls.filter((c) => c.method === 'POST' && c.path.startsWith('/api/agent-tasks'));
      const chats = h.ws().chats();
      if (expectTask) {
        assert.equal(chats.length, 0, '채팅 WS 로는 보내지 않는다');
        assert.deepEqual(posts.map((p) => p.path), ['/api/agent-tasks', `/api/agent-tasks/${TASK_ID}/execute`]);
        assert.equal(posts[0].body?.goal, text);
        assert.equal(posts[0].body?.maxTurns, text.includes('4') ? 4 : undefined);
        assert.deepEqual(posts[1].body, { approvalPolicy: 'high-risk' }, '자동 위임은 high-risk 로 실행한다');
        assert.ok(history().some((m) => m.taskId === TASK_ID && m.agentTask), '채팅 화면에 에이전트 작업 카드를 붙인다');
      } else {
        assert.equal(posts.length, 0, '에이전트 작업을 만들지 않는다');
        assert.match(String(chats[0].lane), /^t[a-f0-9]{15}$/);
        assert.deepEqual(chats.map((c) => c.message), [text]);
        assert.equal(history().filter((m) => m.role === 'user').length, 1, '사용자 말풍선은 하나');
      }
    }, routes);
  });
}

test('첨부 위임 지시는 한 번만 처리하고 원문·파일·턴 제한을 유지한다', async () => {
  const count = '이번 요청에 첨부한 CSV의 개수를 먼저 알려 주세요.';
  const delegate = '반드시 delegate_agent_task 도구로 백그라운드 에이전트 작업을 생성하세요.';
  const work = '목표는 uploads/sample-audit.csv 파일만 cat으로 한 번 읽고 code 값만 답하기입니다. max_turns는 4로 설정하세요. [OMQA65-A]';
  const original = [count, delegate, work].join(' ');
  await withComposer(async h => {
    await act(async () => h.ws().open());
    await h.attach(h.file('sample-audit.csv', 'code\nELM1761\n', 'text/csv'));
    await h.type(original);
    await h.send();
    await h.view.settle(60);
    const posts = h.view.calls.filter(c => c.method === 'POST' && c.path.startsWith('/api/agent-tasks'));
    assert.deepEqual(posts.map(p => p.path), ['/api/agent-tasks', `/api/agent-tasks/${TASK_ID}/execute`]);
    assert.equal(posts[0].body?.goal, [count, work].join(' '));
    assert.equal(posts[0].body?.maxTurns, 4);
    assert.equal(posts[1].body?.approvalPolicy, "high-risk");
    assert.equal((posts[0].body?.files as { name: string }[])[0].name, 'sample-audit.csv');
    assert.equal(history().find(m => m.role === 'user')?.content, original);
    assert.equal(history().find(m => m.taskId === TASK_ID)?.agentTask?.goal, original);
    assert.equal(h.ws().chats().length, 0);
  }, routes);
});
