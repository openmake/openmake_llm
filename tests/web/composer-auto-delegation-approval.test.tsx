/**
 * 자동 위임(에이전트 토글 꺼짐 — 첨부 파일 가공·조사형 보고서)의 승인 정책.
 *  - 작성창 "승인:"을 직접 골랐으면 그 값을 그대로 보낸다 — "수동"(all)이면 위임 작업도 all(종전엔 high-risk 로 느슨해졌다).
 *  - 고른 적이 없으면 종전대로 high-risk. 작성창 기본값 all 은 고른 것이 아니고 새로 고침에 남지도 않아, 기본값을 그대로 보내면
 *    고른 적 없는 모든 사용자의 위임 작업이 첫 파일 읽기부터 승인 대기로 멈춘다(#332 가 high-risk 로 정한 까닭).
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { act } from 'react';
import { useAppStore } from '../../apps/web/lib/store';
import { autoDelegationApprovalPolicy } from '../../apps/web/lib/auto-delegation-approval';
import { ok } from './install-harness';
import { withComposer, type Harness } from './composer-socket-harness';

const TASK_ID = '00000000-0000-4000-8000-000000002020';
const EXECUTE = `/api/agent-tasks/${TASK_ID}/execute`;
const routes = {
  'POST /api/agent-tasks': () => ok({ task: { id: TASK_ID, status: 'pending' } }),
  [`POST ${EXECUTE}`]: () => ok({ taskId: TASK_ID, queued: false }),
};

const REPORT = 'AI 반도체 시장을 조사해서 보고서로 만들어줘';
const FILE = '원본은 수정하지 말고 복사본으로 정렬해서 저장해줘';

type Mode = 'all' | 'high-risk' | 'none';

/** 그 경로로 자동 위임시키고 execute 본문을 돌려준다 — 에이전트 토글은 꺼진 채(라이브와 같다). */
async function delegatedBody(path: 'report' | 'file', setup: () => void): Promise<unknown> {
  useAppStore.setState({ agentApprovalMode: 'all', agentApprovalModeChosen: false, agentThinkingLevel: 'off', agentLocalExecutor: false });
  setup();
  let body: unknown;
  await withComposer(async (h: Harness) => {
    await act(async () => h.ws().open());
    assert.equal(useAppStore.getState().agentTaskMode, false, '에이전트 토글은 꺼져 있다');
    if (path === 'file') await h.attach(h.file('sales.csv', 'a,b\n2,1\n', 'text/csv'));
    await h.type(path === 'file' ? FILE : REPORT);
    await h.send();
    await h.view.until(() => h.view.calls.some((c) => c.path === EXECUTE), '자동 위임해 실행한다');
    body = h.view.calls.find((c) => c.method === 'POST' && c.path === EXECUTE)!.body;
    assert.equal(h.ws().chats().length, 0, '채팅 WS 로는 보내지 않는다');
  }, routes);
  return body;
}

for (const path of ['report', 'file'] as const) {
  test(`자동 위임(${path}) — 승인 모드를 고른 적 없으면(기본값 all) 종전대로 high-risk`, async () => {
    assert.deepEqual(await delegatedBody(path, () => {}), { approvalPolicy: 'high-risk' });
  });
  for (const mode of ['all', 'high-risk', 'none'] as const) {
    test(`자동 위임(${path}) — 작성창 "승인:"에서 ${mode} 를 고르면 그 값 그대로`, async () => {
      // 작성창의 세 모드 단추가 부르는 바로 그 함수(ModeSegmented onChange → setAgentApprovalMode)
      assert.deepEqual(await delegatedBody(path, () => useAppStore.getState().setAgentApprovalMode(mode)), { approvalPolicy: mode });
    });
  }
}

test('setAgentApprovalMode 는 "고른 적 있음"을 남긴다 — 이미 골라진 값을 다시 눌러도', () => {
  useAppStore.setState({ agentApprovalMode: 'all', agentApprovalModeChosen: false });
  useAppStore.getState().setAgentApprovalMode('all');
  assert.equal(useAppStore.getState().agentApprovalModeChosen, true);
});

test('autoDelegationApprovalPolicy — 고른 값은 그대로, 고른 적 없으면 none 만 존중하고 나머지는 high-risk', () => {
  const cases: Array<[Mode, boolean, Mode]> = [
    ['all', true, 'all'], ['high-risk', true, 'high-risk'], ['none', true, 'none'],
    ['all', false, 'high-risk'], ['high-risk', false, 'high-risk'], ['none', false, 'none'],
  ];
  for (const [mode, chosen, expected] of cases) assert.equal(autoDelegationApprovalPolicy(mode, chosen), expected, `${mode}/${chosen}`);
});
