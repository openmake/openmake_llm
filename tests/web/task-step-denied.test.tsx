/**
 * 작업 스텝의 "거절됨 · 사유"(2026-12-19) — 서버가 거절한 자리에서 실은 표지(step.denial)만 본다.
 * 작업 화면의 스텝 줄(계획 없는 작업)·실행 기록(계획 단계 안 상세), 채팅 안 작업 카드의 "현재 단계" 줄이 채팅 도구 카드와 같은
 * 문구 키(chat.toolCards.*)를 warn 색으로 보인다. 일반 실패(글이 거절처럼 보여도)·옛 스텝(칸 없음·NULL)은 종전 그대로다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { act } from 'react';
import type { AgentTaskStepDenial } from '@openmake/shared-types';
import ko from '../../apps/web/messages/ko.json';
import en from '../../apps/web/messages/en.json';
import ja from '../../apps/web/messages/ja.json';
import zh from '../../apps/web/messages/zh.json';
import de from '../../apps/web/messages/de.json';
import { TaskStepper } from '../../apps/web/components/agent-tasks/task-stepper';
import type { ApiTaskStep, PlanStep } from '../../apps/web/components/agent-tasks/task-model';
import { DENIED_POLICY_KEYS, DENIED_REASON_KEYS, deniedReasonKey } from '../../apps/web/lib/tool-denial-labels';
import { useAppStore } from '../../apps/web/lib/store';
import { mount, ok, type Call, type Routes } from './install-harness';
import { history, withComposer, type Harness } from './composer-socket-harness';

type Messages = typeof ko;
const LOCALES: Array<[string, Messages]> = [['ko', ko], ['en', en as Messages], ['ja', ja as Messages], ['zh', zh as Messages], ['de', de as Messages]];
const card = (m: Messages) => m.chat.toolCards as Record<string, string>;
const label = (m: Messages, key: string) => `${card(m).denied} · ${card(m)[key]}`;

const step = (id: string, extra: Partial<ApiTaskStep>): ApiTaskStep =>
  ({ id, turn: 1, step_type: 'tool_result', tool_name: 'web_search', content: 'Error: 실행하지 않음', ...extra });
const STEPS: ApiTaskStep[] = [
  step('s1', { tool_name: 'srv::create_item', denial: { deniedReason: 'user' } }),
  step('s2', { tool_name: 'browser', denial: { deniedPolicy: 'ssrf' } }),
  // 글은 거절처럼 보이지만 외부 API 의 403 — 서버가 표지를 싣지 않았다
  step('s3', { content: 'Error: HTTP 403 Forbidden — 권한이 거절되었습니다' }),
  step('s4', { denial: null }),
  step('s5', { content: '검색 결과 3건' }),
];

const deniedBadges = (doc: Document) => [...doc.querySelectorAll<HTMLElement>('[data-step-denied]')];
const rowOf = (el: Element) => el.closest('li');

test('작업 화면 스텝 줄 — 거절 스텝만 "거절됨 · 사유"(warn), 일반 실패·옛 스텝·성공은 종전 그대로', async () => {
  const v = await mount(<div><TaskStepper plan={[]} steps={STEPS} status="completed" approvals={null} /></div>);
  try {
    const doc = v.window.document;
    const badges = deniedBadges(doc);
    assert.deepEqual(badges.map((b) => b.textContent), [label(ko, 'deniedUser'), label(ko, 'deniedSsrf')]);
    for (const b of badges) {
      assert.match(b.className, /\btext-warn\b/, `warn 색: ${b.className}`);
      assert.doesNotMatch(b.className, /danger/, '실패 색이 아니다');
    }
    const rows = [...doc.querySelectorAll(`ol[aria-label] > li`)];
    assert.equal(rows.length, 5);
    assert.deepEqual(badges.map((b) => rows.indexOf(rowOf(b)!)), [0, 1], '거절 스텝 줄에만');
    // 본문은 종전 그대로(거절 표지는 본문 글을 바꾸지 않는다)
    assert.ok(rows[0].textContent!.includes('Error: 실행하지 않음'));
    assert.ok(rows[2].textContent!.includes('HTTP 403'), '일반 실패 본문 그대로');
    assert.ok(!rows[2].textContent!.includes(card(ko).denied), '일반 실패에 "거절됨" 없음');
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('작업 화면 실행 기록(계획 단계 안 상세) — 같은 표시', async () => {
  const plan: PlanStep[] = [{ text: '자료 찾기', status: 'in_progress' }];
  const steps = [step('p1', { plan_step_index: 0, denial: { deniedPolicy: 'hook' } }), step('p2', { plan_step_index: 0 })];
  const v = await mount(<div><TaskStepper plan={plan} steps={steps} status="running" approvals={null} /></div>);
  try {
    const badges = deniedBadges(v.window.document);
    assert.deepEqual(badges.map((b) => b.textContent), [label(ko, 'deniedHook')]);
    assert.ok(badges[0].closest('details'), '접힌 실행 기록 안');
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('5개 언어 — 모든 거절 사유·종류의 문구가 있고 화면이 그 언어로 그린다', async () => {
  const keys = [...Object.values(DENIED_REASON_KEYS).filter((k): k is string => !!k), ...Object.values(DENIED_POLICY_KEYS)];
  for (const [locale, m] of LOCALES) {
    for (const k of ['denied', ...keys]) assert.ok(card(m)[k]?.trim(), `${locale}: chat.toolCards.${k}`);
    const v = await mount(<div><TaskStepper plan={[]} steps={[STEPS[0], STEPS[1]]} status="completed" approvals={null} /></div>, {}, { locale, messages: m });
    try {
      assert.deepEqual(deniedBadges(v.window.document).map((b) => b.textContent), [label(m, 'deniedUser'), label(m, 'deniedSsrf')], locale);
      assert.deepEqual(v.intlErrors, [], locale);
    } finally { await v.cleanup(); }
  }
});

test('사유 → 문구 키 — 채팅 도구 카드와 같은 표, 모르는 값·중단은 "거절됨"만', () => {
  const all: Array<[AgentTaskStepDenial, string | null]> = [
    [{ deniedReason: 'user' }, 'deniedUser'], [{ deniedReason: 'timeout' }, 'deniedTimeout'], [{ deniedReason: 'parked' }, 'deniedTimeout'],
    [{ deniedReason: 'unattended' }, 'deniedNoChannel'], [{ deniedReason: 'policy_floor' }, 'deniedPolicy'], [{ deniedReason: 'abort' }, null],
    [{ deniedPolicy: 'role' }, 'deniedRole'], [{ deniedPolicy: 'hook' }, 'deniedHook'], [{ deniedPolicy: 'egress' }, 'deniedEgress'],
    [{ deniedPolicy: 'args' }, 'deniedArgs'], [{ deniedPolicy: 'ssrf' }, 'deniedSsrf'],
    [{ deniedPolicy: 'later' } as unknown as AgentTaskStepDenial, null],
  ];
  for (const [mark, key] of all) assert.equal(deniedReasonKey(mark), key, JSON.stringify(mark));
  assert.equal(deniedReasonKey({}), null);
});

// ── 채팅 안 작업 카드 — "현재 단계" 줄 ──
const TASK_ID = '00000000-0000-4000-8000-0000000000dd';
const ROUTES: Routes = {
  'POST /api/agent-tasks': () => ok({ task: { id: TASK_ID, status: 'pending' } }),
  [`POST /api/agent-tasks/${TASK_ID}/execute`]: () => ok({ taskId: TASK_ID, queued: false }),
  [`GET /api/agent-tasks/${TASK_ID}`]: () => ok({ task: { id: TASK_ID, status: 'running' }, steps: [] }),
  [`GET /api/agent-tasks/${TASK_ID}/files`]: () => ok({ files: [] }),
};
const taskCard = () => history().find((m) => m.taskId === TASK_ID && m.agentTask);
const liveDenied = (h: Harness) => h.view.window.document.querySelector<HTMLElement>('[data-step-denied]');

async function start(h: Harness) {
  await act(async () => h.ws().open());
  useAppStore.setState({ agentTaskMode: true });
  await h.type('사내 상태 페이지를 확인해 줘');
  await h.send();
  await h.view.until(() => !!taskCard() && h.view.calls.some((c: Call) => c.method === 'POST' && c.path === `/api/agent-tasks/${TASK_ID}/execute`), '작업 카드가 붙는다');
}
async function stepSays(h: Harness, s: Record<string, unknown>) {
  await h.serverSays({ type: 'agent_task_progress', taskId: TASK_ID, status: 'running', progress: 40, currentTurn: 2, step: s });
  await h.view.settle(20);
}

test('채팅 작업 카드 — 거절 스텝이면 "현재 단계" 줄에 "거절됨 · 사유"(warn), 일반 실패·표지 없는 스텝은 종전 그대로', async () => {
  await withComposer(async (h) => {
    await start(h);
    await stepSays(h, { stepType: 'tool_result', toolName: 'browser', preview: 'Error: 주소 차단', denial: { deniedPolicy: 'ssrf' } });
    await h.view.until(() => !!liveDenied(h), '거절 표시');
    assert.equal(liveDenied(h)!.textContent, ` · ${label(ko, 'deniedSsrf')}`);
    assert.match(liveDenied(h)!.className, /\btext-warn\b/);
    assert.ok(liveDenied(h)!.parentElement!.textContent!.includes('Error: 주소 차단'), '미리보기 글 그대로');

    await stepSays(h, { stepType: 'tool_result', toolName: 'web_search', preview: 'Error: HTTP 403 Forbidden' });
    await h.view.until(() => !liveDenied(h), '다음 스텝(일반 실패)에는 거절 표시가 없다');
    const line = [...h.view.window.document.querySelectorAll('p')].find((p) => p.textContent!.includes('HTTP 403'));
    assert.ok(line && !line.textContent!.includes(ko.chat.toolCards.denied), '일반 실패 줄 종전 그대로');
    assert.deepEqual(h.view.intlErrors, []);
  }, ROUTES, { withMessages: true });
});
