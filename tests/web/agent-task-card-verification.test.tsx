/**
 * 채팅 작업 카드의 검증 결과 뱃지(하네스 V1) — 실제 컴포저 + 메시지 목록.
 * 작업이 끝나면 종료 재조회가 받은 `verification_status` 를 카드에 실어 검증 통과·검증 없음·판정 불가·검증 실패를 보인다.
 * 진행 중이거나(다시 실행 중이면 지난 값이 남아 있어도) 값이 없으면(옛 서버·옛 기록) 그리지 않는다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { act } from 'react';
import ko from '../../apps/web/messages/ko.json';
import { useAppStore } from '../../apps/web/lib/store';
import { ok, type Call, type Routes } from './install-harness';
import { history, withComposer, type Harness } from './composer-socket-harness';

const TASK_ID = '00000000-0000-4000-8000-0000000000bb';
const V = ko.agentTasks.verification;

function routes(task: Record<string, unknown>): Routes {
  return {
    'POST /api/agent-tasks': () => ok({ task: { id: TASK_ID, status: 'pending' } }),
    [`POST /api/agent-tasks/${TASK_ID}/execute`]: () => ok({ taskId: TASK_ID, queued: false }),
    [`GET /api/agent-tasks/${TASK_ID}`]: () => ok({ task: { result: '끝난 결과', ...task }, steps: [] }),
    [`GET /api/agent-tasks/${TASK_ID}/files`]: () => ok({ files: [] }),
  };
}

const card = () => history().find((m) => m.taskId === TASK_ID && m.agentTask);
const badge = (h: Harness) => h.view.window.document.querySelector<HTMLElement>('[data-verification]');

async function start(h: Harness) {
  await act(async () => h.ws().open());
  useAppStore.setState({ agentTaskMode: true });
  await h.type('분기 매출 자료를 표로 정리해줘');
  await h.send();
  await h.view.until(() => !!card() && h.view.calls.some((c: Call) => c.method === 'POST' && c.path === `/api/agent-tasks/${TASK_ID}/execute`), '작업 카드가 붙는다');
}

async function progress(h: Harness, status: string) {
  await h.serverSays({ type: 'agent_task_progress', taskId: TASK_ID, status, progress: status === 'completed' ? 100 : 40, currentTurn: 3 });
  await h.view.settle(20);
}

test('끝난 작업 카드에 판정 불가 뱃지 — 성공 색이 아니다', async () => {
  await withComposer(async (h) => {
    await start(h);
    await progress(h, 'running');
    assert.equal(badge(h), null, '진행 중에는 그리지 않는다');
    await progress(h, 'completed');
    await h.view.until(() => !!badge(h), '종료 재조회 뒤 뱃지');
    assert.equal(badge(h)!.textContent, V.inconclusive);
    assert.match(badge(h)!.className, /text-warn/);
    assert.doesNotMatch(badge(h)!.className, /text-success/);
    assert.deepEqual(h.view.intlErrors, []);
  }, routes({ status: 'completed', verification_status: 'inconclusive' }), { withMessages: true });
});

test('검증 통과·검증 실패도 그대로 보이고, 다시 실행 중이면 지난 값을 그리지 않는다', async () => {
  await withComposer(async (h) => {
    await start(h);
    await progress(h, 'completed');
    await h.view.until(() => !!badge(h), '종료 재조회 뒤 뱃지');
    assert.equal(badge(h)!.textContent, V.passed);
    await progress(h, 'running');
    assert.equal(badge(h), null, '재실행 중 — 지난 실행의 값은 숨긴다');
  }, routes({ status: 'completed', verification_status: 'passed' }), { withMessages: true });
  await withComposer(async (h) => {
    await start(h);
    await progress(h, 'failed');
    await h.view.until(() => !!badge(h), '종료 재조회 뒤 뱃지');
    assert.equal(badge(h)!.textContent, V.failed);
  }, routes({ status: 'failed', error: 'goal_incomplete', verification_status: 'failed' }), { withMessages: true });
});

test('응답에 값이 없으면(옛 서버·옛 기록) 뱃지를 그리지 않는다', async () => {
  for (const task of [{ status: 'completed' }, { status: 'completed', verification_status: null }]) {
    await withComposer(async (h) => {
      await start(h);
      await progress(h, 'completed');
      await h.view.until(() => card()?.agentTask?.result === '끝난 결과', '종료 재조회가 끝난다');
      assert.equal(badge(h), null);
    }, routes(task), { withMessages: true });
  }
});
