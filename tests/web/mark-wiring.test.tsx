/**
 * 캐릭터(Mark ① 코어)를 시안 v2 자리에 붙였다 — 답 머리 · 빈 화면 인사 · 에이전트 작업 활동 줄.
 * - 답 머리: 생성 중 thinking · 승인 대기 ask · 끝나면 done(이 자리에서 끝났으면 파동 한 번, 다시 연 대화는 파동 없이) · 끊긴 답 idle.
 *   누가 답했는지는 이미지 이름 "OpenMake" 로 알린다(종전 로고 대체 텍스트와 같은 이름).
 * - 반복 모션은 생성 중에만 — 쉬는·끝난 캐릭터에는 회전·숨·후광·깜빡임과 무한 파동이 없다.
 * - 빈 화면 인사 옆과 작업 활동 줄의 캐릭터는 장식(aria-hidden).
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MessageList } from '../../apps/web/components/chat/message-list';
import { TaskStepper } from '../../apps/web/components/agent-tasks/task-stepper';
import type { ApiTaskStatus, ApiTaskStep, PlanStep } from '../../apps/web/components/agent-tasks/task-model';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';
import { mount, ok, type View } from './install-harness';

const LOOPING = ['om-spin', 'om-spin-fast', 'om-spin-rev', 'om-halo', 'om-breath', 'om-look', 'om-blink'];

function assertNoRepeatingMotion(svg: Element, what: string) {
  for (const cls of LOOPING) assert.equal(svg.querySelector(`.${cls}`), null, `${what}: ${cls}`);
  for (const ping of svg.querySelectorAll('.om-ping')) assert.ok(ping.classList.contains('om-once'), `${what}: 끝없는 파동`);
}

const stateOf = (svg: Element | null | undefined) => [...(svg?.classList ?? [])].find((c) => c.startsWith('st-'))?.slice(3);

async function withList(fn: (view: View, doc: Document) => Promise<void>) {
  useAppStore.getState().clearChat();
  useAppStore.setState({ isGenerating: false, activeTool: null, turnToolCalls: [], pendingChatApprovals: [], activeAgent: null, activeSkills: [] });
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  const view = await mount(
    <QueryClientProvider client={client}><MessageList /></QueryClientProvider>,
    { 'GET /api/models': () => ok({ models: [] }) },
  );
  try {
    await fn(view, view.window.document);
    assert.deepEqual(view.intlErrors, []);
  } finally {
    await view.cleanup();
    client.clear();
    useAppStore.getState().clearChat();
    useAppStore.setState({ isGenerating: false, pendingChatApprovals: [] });
  }
}

async function set(view: View, patch: Partial<ReturnType<typeof useAppStore.getState>>) {
  await act(async () => useAppStore.setState(patch));
  await view.settle();
}

const answerMark = (doc: Document) =>
  doc.querySelector('[data-testid="answer-pending"] svg.om, [data-testid="assistant-message"] svg.om');

test('답 머리 — 생성 중 thinking · 승인 대기 ask · 이 자리에서 끝나면 done 파동 한 번', async () => {
  await withList(async (view, doc) => {
    await set(view, { chatHistory: [{ role: 'user', content: '질문' }], isGenerating: true, turnStartedAt: Date.now() });
    let mark = answerMark(doc)!;
    assert.equal(stateOf(mark), 'thinking');
    assert.ok(mark.querySelector('.om-spin'), '생성 중에는 돈다');
    assert.equal(mark.getAttribute('role'), 'img');
    assert.equal(mark.getAttribute('aria-label'), 'OpenMake');

    await set(view, {
      pendingChatApprovals: [{ approvalId: 'apv_chat:1', toolName: 'run_command', args: {}, riskClass: 'exec', expiresAt: Date.now() + 60_000 }],
    });
    assert.equal(stateOf(answerMark(doc)), 'ask', '승인을 기다리면 되묻는 얼굴');
    assertNoRepeatingMotion(answerMark(doc)!, 'ask');

    await set(view, { pendingChatApprovals: [], chatHistory: [{ role: 'user', content: '질문' }, { role: 'assistant', content: '부분 답', streaming: true }] });
    assert.equal(stateOf(answerMark(doc)), 'thinking');

    await set(view, { isGenerating: false, chatHistory: [{ role: 'user', content: '질문' }, { role: 'assistant', content: '다 쓴 답' }] });
    mark = answerMark(doc)!;
    assert.equal(stateOf(mark), 'done');
    assert.ok(mark.querySelector('.om-ping.om-once'), '방금 끝난 답은 완료 파동을 한 번 재생한다');
    assertNoRepeatingMotion(mark, '방금 끝난 답');
  });
});

test('답 머리 — 다시 연 대화의 답은 파동 없이 done, 끊긴 답은 idle', async () => {
  await withList(async (view, doc) => {
    await set(view, {
      chatHistory: [
        { role: 'user', content: '첫 질문' },
        { role: 'assistant', content: '첫 답' },
        { role: 'user', content: '둘째 질문' },
        { role: 'assistant', content: '받은 데까지' },
        { role: 'system', notice: true, noticeKind: 'stopped', content: ko.chatSocket.streamStopped },
        { role: 'user', content: '셋째 질문' },
        { role: 'system', notice: true, noticeKind: 'error', content: '오류: 끊김' },
      ],
    });
    const marks = [...doc.querySelectorAll('svg.om')].filter((svg) => svg.getAttribute('aria-label') === 'OpenMake');
    assert.deepEqual(marks.map(stateOf), ['done', 'idle', 'idle'], '끝난 답 · 멈춘 답 · 시작 전 오류');
    assert.equal(marks[0].querySelector('.om-ping'), null, '처음부터 끝나 있던 답은 파동이 없다');
    marks.forEach((svg, i) => assertNoRepeatingMotion(svg, `답 ${i + 1}`));
  });
});

test('빈 화면 — 인사 옆 캐릭터는 쉬는 얼굴의 장식이고 움직이지 않는다', async () => {
  await withList(async (_view, doc) => {
    const marks = [...doc.querySelectorAll('svg.om')];
    assert.equal(marks.length, 1);
    assert.equal(stateOf(marks[0]), 'idle');
    assert.equal(marks[0].getAttribute('aria-hidden'), 'true');
    assertNoRepeatingMotion(marks[0], '빈 화면');
  });
});

const PLAN: PlanStep[] = [
  { text: '회의록 모으기', status: 'completed' },
  { text: '보고서 초안 쓰기', status: 'in_progress' },
  { text: '요약 3줄', status: 'not_started' },
];
const STEPS: ApiTaskStep[] = [{ id: 's1', turn: 3, type: 'tool_call', tool_name: 'write_file', plan_step_index: 1 }];

async function stepper(status: ApiTaskStatus) {
  return mount(<div><TaskStepper plan={PLAN} steps={STEPS} status={status} approvals={null} /></div>);
}

test('에이전트 작업 — 지금 단계의 활동 줄은 실행 중에만 생각하는 캐릭터(장식)를 붙인다', async () => {
  const running = await stepper('running');
  try {
    const now = running.window.document.querySelector('[aria-current="step"]')!;
    const mark = now.querySelector('svg.om')!;
    assert.ok(mark, '실행 중 활동 줄의 캐릭터');
    assert.equal(stateOf(mark), 'thinking');
    assert.equal(mark.getAttribute('aria-hidden'), 'true');
    assert.equal(mark.getAttribute('width'), '16');
    assert.equal(now.querySelector('.animate-spin'), null, '회전 아이콘은 캐릭터로 바뀌었다');
    assert.equal(running.window.document.querySelectorAll('svg.om').length, 1, '지금 단계에만');
  } finally {
    await running.cleanup();
  }

  const paused = await stepper('paused');
  try {
    assert.equal(paused.window.document.querySelector('svg.om'), null, '멈춘 작업은 캐릭터를 붙이지 않는다');
  } finally {
    await paused.cleanup();
  }
});
