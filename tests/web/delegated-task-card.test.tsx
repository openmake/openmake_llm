/**
 * 문서 파일 제작 요청의 채팅 화면.
 *  - 이미지만 붙인 제작 요청은 웹이 정하지 않고 채팅으로 보낸다 — 서버가 로그인·샌드박스까지 보고 작업으로 맡긴다.
 *  - "채팅으로 다시 보내기" 는 위임 도구를 끄고 보낸다 — 서버가 같은 요청을 다시 위임하지 않게.
 *  - 서버가 맡긴 작업(system_event agent_task_started)도 답변이 끝나면 카드가 열리고, 승인·결과 파일이 카드에서 보인다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { act } from 'react';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';
import { ok, type Routes } from './install-harness';
import { history, withComposer, type Harness } from './composer-socket-harness';

const TASK_ID = '00000000-0000-4000-8000-0000000000bb';
const GOAL = '첨부한 표를 16:9 파워포인트(.pptx) 파일로 만들어줘';
const TASK = `/api/agent-tasks/${TASK_ID}`;
const APPROVAL = { approvalId: 'apv_1', taskId: TASK_ID, toolName: 'bash', args: { command: 'ls' } };

const png = (h: Harness) => h.file('table.png', 'x', 'image/png');
const cards = () => history().filter((m) => m.taskId === TASK_ID);
const posts = (h: Harness, path: string) => h.view.calls.filter((c) => c.method === 'POST' && c.path === path);

/** 작업 조회 응답 — status 를 바꿔 가며 쓴다 */
function server(task: Record<string, unknown>, over: Routes = {}): Routes {
  return {
    'POST /api/agent-tasks': () => ok({ task: { id: TASK_ID, status: 'pending' } }),
    [`POST ${TASK}/execute`]: () => ok({ taskId: TASK_ID, queued: false }),
    [`POST ${TASK}/cancel`]: () => ok({ taskId: TASK_ID }),
    [`GET ${TASK}`]: () => ok({ task: { progress: 10, current_turn: 1, ...task }, steps: [] }),
    [`GET ${TASK}/files`]: () => ok({ files: ['deck.pptx'] }),
    'GET /api/agent-tasks/approvals/pending': () => ok({ pending: [APPROVAL, { ...APPROVAL, approvalId: 'other', taskId: 'other' }] }),
    ...over,
  };
}

async function open(h: Harness) {
  await act(async () => h.ws().open());
}

/** 채팅으로 물어 답변이 흐르는 상태에서 서버가 작업을 맡겼다고 알린다 */
async function askAndStart(h: Harness) {
  await open(h);
  await h.type('위 내용으로 정리해줘');
  await h.send();
  await h.view.until(() => h.ws().chats().length === 1, '채팅으로 보낸다');
  await h.serverSays({ type: 'system_event', payload: { type: 'agent_task_started', message: '', metadata: { taskId: TASK_ID, goal: GOAL, status: 'pending' } } });
  await h.serverSays({ type: 'token', token: '작업을 맡겼습니다.' });
}

test('이미지만 붙인 파일 제작 요청 — 웹이 작업을 만들지 않고 이미지를 실어 채팅으로 보내, 서버가 맡길지 정한다', async () => {
  await withComposer(async (h) => {
    await open(h);
    await h.attach(png(h));
    await h.type(GOAL);
    await h.send();
    await h.view.until(() => h.ws().chats().length === 1, '채팅으로 보낸다');
    const chat = h.ws().chats()[0] as { message?: string; images?: string[]; taskCards?: boolean; enabledTools?: Record<string, boolean> };
    assert.equal(chat.message, GOAL);
    assert.match(chat.images?.[0] ?? '', /^data:image\/png;base64,/, '서버가 작업 입력으로 넘길 이미지를 싣는다');
    assert.equal(chat.taskCards, true, '카드를 그린다고 알려야 서버가 바로 맡긴다');
    assert.notEqual(chat.enabledTools?.delegate_agent_task, false);
    assert.equal(posts(h, '/api/agent-tasks').length, 0, '웹이 작업을 만들지 않는다 — 게스트나 샌드박스 없는 서버에서 오류로 끝나지 않게');
    assert.equal(history().find((m) => m.role === 'user')?.images?.length, 1, '말풍선에 붙인 이미지가 남는다');
  }, server({ status: 'running' }));
});

test('작성창에서 승인 모드를 직접 골랐을 때만 그 값을 보낸다 — 고른 적 없으면 서버 기본값을 따른다', async () => {
  const policyAfter = async (choose?: 'all' | 'high-risk' | 'none') => {
    let sent: unknown;
    await withComposer(async (h) => {
      await open(h);
      useAppStore.setState({ agentApprovalMode: 'all', agentApprovalModeChosen: false });
      if (choose) useAppStore.getState().setAgentApprovalMode(choose);
      await h.attach(png(h));
      await h.type(GOAL);
      await h.send();
      await h.view.until(() => h.ws().chats().length === 1, '채팅으로 보낸다');
      sent = h.ws().chats()[0].taskApprovalPolicy;
    }, server({ status: 'running' }));
    return sent;
  };
  try {
    assert.equal(await policyAfter(), undefined);
    for (const mode of ['all', 'high-risk', 'none'] as const) assert.equal(await policyAfter(mode), mode);
  } finally {
    useAppStore.setState({ agentApprovalMode: 'all', agentApprovalModeChosen: false });
  }
});

test('이미지를 붙였어도 파일을 만들어 달라는 말이 아니면 채팅으로 간다', async () => {
  await withComposer(async (h) => {
    await open(h);
    await h.attach(png(h));
    await h.type('이 사진 분석해줘');
    await h.send();
    await h.view.until(() => h.ws().chats().length === 1, '채팅으로 보낸다');
    assert.equal(posts(h, '/api/agent-tasks').length, 0);
    assert.notEqual((h.ws().chats()[0].enabledTools as Record<string, boolean> | undefined)?.delegate_agent_task, false, '보통 턴은 위임 도구를 끄지 않는다');
    assert.equal(h.ws().chats()[0].taskCards, true, '작업 카드를 그린다고 알린다 — 없으면 서버가 파일 제작 요청을 바로 맡기지 않는다');
  }, server({ status: 'running' }));
});

test('"채팅으로 다시 보내기" — 이미지를 그대로 싣고 위임 도구를 끈다', async () => {
  await withComposer(async (h) => {
    await open(h);
    await h.attach(png(h), h.file('table.csv', 'a,b\n1,2', 'text/csv')); // 파일이 있어야 웹이 직접 맡긴다
    await h.type(GOAL);
    await h.send();
    await h.view.until(() => posts(h, `${TASK}/execute`).length === 1 && cards().length === 1, '자동 위임한다');
    await h.view.settle(10);
    await h.view.click(h.view.byText('button', ko.chat.agentTask.rerouteToChat)!);
    await h.view.until(() => h.ws().chats().length === 1, '채팅으로 다시 보낸다');
    const chat = h.ws().chats()[0] as { enabledTools?: Record<string, boolean>; images?: string[] };
    assert.equal(chat.enabledTools?.delegate_agent_task, false);
    assert.equal(chat.images?.length, 1);
    assert.equal(posts(h, '/api/agent-tasks').length, 1, '다시 위임하지 않는다');
  }, server({ status: 'running' }), { withMessages: true });
});

test('서버가 맡긴 작업 — 답변이 끝난 뒤 그 아래에 카드 하나를 열고, 끝나면 결과 파일을 내려받을 수 있다', async () => {
  const task = { status: 'running' };
  await withComposer(async (h) => {
    await askAndStart(h);
    assert.equal(cards().length, 0, '답변이 흐르는 중에는 끼워 넣지 않는다');
    await h.serverSays({ type: 'token', token: ' 진행은 카드에서 보입니다.' });
    await h.serverSays({ type: 'done' });
    await h.view.until(() => cards()[0]?.agentTask?.status === 'running', '카드를 열고 지금 상태를 읽는다');
    const shown = history().filter((m) => m.role === 'assistant');
    assert.equal(shown[0].content, '작업을 맡겼습니다. 진행은 카드에서 보입니다.', '답변이 갈라지지 않는다');
    assert.equal(shown[1].taskId, TASK_ID);
    assert.ok(h.view.text().includes(GOAL), '맡긴 일을 보인다');

    // 같은 알림이 다시 와도 카드는 하나
    await h.serverSays({ type: 'system_event', payload: { type: 'agent_task_started', message: '', metadata: { taskId: TASK_ID, goal: GOAL, status: 'pending' } } });
    await h.view.settle(20);
    assert.equal(cards().length, 1);

    task.status = 'completed';
    await h.serverSays({ type: 'agent_task_progress', taskId: TASK_ID, status: 'completed', progress: 100, currentTurn: 3 });
    await h.view.until(() => !!h.view.byText('button', 'deck.pptx'), '결과 파일 내려받기 버튼');
    assert.deepEqual(h.view.intlErrors, []);
  }, { ...server({}), [`GET ${TASK}`]: () => ok({ task: { progress: 10, current_turn: 1, ...task }, steps: [] }) }, { withMessages: true });
});

test('카드가 열리기 전에 승인 대기로 멈춘 작업 — 카드에 그 작업의 승인만 보이고 바로 승인할 수 있다', async () => {
  await withComposer(async (h) => {
    await askAndStart(h);
    await h.serverSays({ type: 'done' });
    await h.view.until(() => cards()[0]?.approvals?.length === 1, '승인 대기를 읽어 온다');
    assert.equal(cards()[0].approvals?.[0].approvalId, APPROVAL.approvalId);
    assert.ok(h.view.text().includes(ko.chat.status.paused), '승인 대기 상태를 보인다');
    assert.equal(h.view.window.document.querySelector('[data-task-parked]'), null, '아직 주차되지 않았다');
    assert.ok(h.view.byText('button', ko.chat.approvals.autoApprove), '이 작업 계속 허용');
    await h.view.click(h.view.byText('button', ko.chat.approvals.approve)!);
    await h.view.until(() => posts(h, `/api/agent-tasks/approvals/${APPROVAL.approvalId}/approve`).length === 1, '카드에서 승인한다');
  }, server({ status: 'paused' }, { [`POST /api/agent-tasks/approvals/${APPROVAL.approvalId}/approve`]: () => ok({ resumed: false }) }), { withMessages: true });
});

test('승인을 기다리다 주차된 작업 — 멈춘 까닭과 이어서 하는 방법, 승인 버튼을 함께 보인다', async () => {
  await withComposer(async (h) => {
    await askAndStart(h);
    await h.serverSays({ type: 'done' });
    await h.view.until(() => cards()[0]?.agentTask?.waitReason === 'hitl_parked', '주차 사유를 읽어 온다');
    assert.ok(h.view.text().includes(ko.chat.agentTask.parkedHint));
    assert.ok(h.view.byText('button', ko.chat.approvals.approve), '주차된 뒤에도 승인할 수 있다');
    // 다시 돌기 시작하면 안내가 사라진다
    await h.serverSays({ type: 'agent_task_progress', taskId: TASK_ID, status: 'running', progress: 20, currentTurn: 2 });
    await h.view.settle(20);
    assert.ok(!h.view.text().includes(ko.chat.agentTask.parkedHint));
  }, server({ status: 'paused', waitReason: 'hitl_parked' }), { withMessages: true });
});
