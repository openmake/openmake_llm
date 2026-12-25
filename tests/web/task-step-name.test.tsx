/**
 * 에이전트 작업 단계의 이름 — 한도에 가까워져 방향이 바뀐 두 종류(deliver_first·final_turn)만 사람이 읽을 말로 보인다.
 * 그 밖의 종류와 앞으로 생길 종류는 서버의 글 그대로이고, 문구 열쇠가 없다고 깨지지 않는다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { act } from 'react';
import ko from '../../apps/web/messages/ko.json';
import en from '../../apps/web/messages/en.json';
import ja from '../../apps/web/messages/ja.json';
import zh from '../../apps/web/messages/zh.json';
import de from '../../apps/web/messages/de.json';
import { TaskStepper } from '../../apps/web/components/agent-tasks/task-stepper';
import type { ApiTaskStep, PlanStep } from '../../apps/web/components/agent-tasks/task-model';
import { useAppStore } from '../../apps/web/lib/store';
import { mount, ok, type Call, type Routes } from './install-harness';
import { withComposer } from './composer-socket-harness';

type Messages = typeof ko;
/** 코드 에이전트(openmake_code)의 `tasks.step.*` 와 같은 말 */
const NAMES: Array<[string, Messages, string, string]> = [
  ['ko', ko, '산출물부터 만들기', '마무리'],
  ['en', en as Messages, 'Output files first', 'Wrapping up'],
  ['ja', ja as Messages, '成果物を先に作成', '仕上げ'],
  ['zh', zh as Messages, '先生成成果文件', '收尾'],
  ['de', de as Messages, 'Zuerst Ergebnisdateien', 'Abschluss'],
];
/** 이름을 붙이지 않은 종류, 아직 없는 종류, 문구 열쇠나 객체의 이름으로 읽힐 수 있는 글 */
const RAW = ['steering', 'later_kind', 'final_turn.x', 'constructor', '__proto__', 'Final_Turn'];

const step = (step_type: string, i: number): ApiTaskStep => ({ id: `s${i}`, turn: i, step_type, content: `본문 ${i}` });

test('작업 화면 — 두 종류는 다섯 언어의 이름으로, 나머지는 그대로 보인다', async () => {
  for (const [locale, messages, deliver, final] of NAMES) {
    const steps = ['deliver_first', 'final_turn', ...RAW].map(step);
    const v = await mount(<TaskStepper plan={[]} steps={steps} status="completed" approvals={null} />, {}, { locale: locale as 'ko', messages });
    try {
      const rows = [...v.window.document.querySelectorAll('li')].map((li) => li.textContent!);
      for (const [i, name] of [deliver, final, ...RAW].entries()) {
        const row = rows.find((text) => text.includes(`본문 ${i}`));
        assert.ok(row?.includes(name), `${locale} ${name}: ${row}`);
      }
      assert.ok(!rows.some((text) => text.includes('deliver_first')), locale);
      assert.deepEqual(v.intlErrors, []);
    } finally { await v.cleanup(); }
  }
});

test('계획의 "최근 활동" 줄도 같은 이름이고, 도구를 부른 단계는 도구의 이름이다', async () => {
  const plan: PlanStep[] = [{ text: '정리', status: 'in_progress' }];
  for (const [last, name] of [
    [step('final_turn', 1), '마무리'], [step('deliver_first', 1), '산출물부터 만들기'], [step('later_kind', 1), 'later_kind'],
    [{ ...step('final_turn', 1), tool_name: 'web_search' }, 'web_search'],
  ] as const) {
    const v = await mount(<TaskStepper plan={plan} steps={[{ ...last, plan_step_index: 0 }]} status="running" approvals={null} />, {});
    try {
      const lines = [...v.window.document.querySelectorAll('p')].map((p) => p.textContent);
      assert.ok(lines.includes(`최근 활동 · ${name}`), `${name}: ${lines.join(' / ')}`);
      assert.deepEqual(v.intlErrors, []);
    } finally { await v.cleanup(); }
  }
  // 종류를 모르는 옛 기록이면 줄을 그리지 않는다
  const v = await mount(<TaskStepper plan={plan} steps={[{ id: 's', turn: 1, content: '본문', plan_step_index: 0 }]} status="running" approvals={null} />, {});
  try { assert.ok(!v.window.document.body.textContent!.includes('최근 활동')); } finally { await v.cleanup(); }
});

const TASK_ID = '00000000-0000-4000-8000-0000000000de';
const ROUTES: Routes = {
  'POST /api/agent-tasks': () => ok({ task: { id: TASK_ID, status: 'pending' } }),
  [`POST /api/agent-tasks/${TASK_ID}/execute`]: () => ok({ taskId: TASK_ID, queued: false }),
  [`GET /api/agent-tasks/${TASK_ID}`]: () => ok({ task: { id: TASK_ID, status: 'running' }, steps: [] }),
  [`GET /api/agent-tasks/${TASK_ID}/files`]: () => ok({ files: [] }),
};

test('채팅 작업 카드의 "현재 단계" 줄도 같은 이름이다', async () => {
  await withComposer(async (h) => {
    await act(async () => h.ws().open());
    useAppStore.setState({ agentTaskMode: true });
    await h.type('보고서를 만들어 줘');
    await h.send();
    await h.view.until(() => h.view.calls.some((c: Call) => c.method === 'POST' && c.path === `/api/agent-tasks/${TASK_ID}/execute`), '작업을 시작한다');
    for (const [stepType, name] of [['deliver_first', '산출물부터 만들기'], ['later_kind', 'later_kind'], ['final_turn', '마무리']]) {
      await h.serverSays({ type: 'agent_task_progress', taskId: TASK_ID, status: 'running', progress: 80, currentTurn: 9, step: { stepType, preview: `미리보기 ${stepType}` } });
      const line = () => [...h.view.window.document.querySelectorAll('p')].find((p) => p.textContent!.includes(`미리보기 ${stepType}`))?.textContent;
      await h.view.until(() => line() !== undefined, stepType!);
      assert.ok(line()!.startsWith(name!), line());
    }
    assert.deepEqual(h.view.intlErrors, []);
  }, ROUTES, { withMessages: true });
});
