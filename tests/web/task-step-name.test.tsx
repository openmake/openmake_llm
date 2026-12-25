/**
 * 에이전트 작업 단계의 이름 — 서버가 저장하는 종류는 모두 다섯 언어의 말로 보인다(빠진 종류가 없는지는 apps/api 의 task-step-names.test.ts).
 * 앞으로 생길 종류는 서버의 글 그대로이고, 문구 열쇠가 없다고 깨지지 않는다.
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
import { SharePanel } from '../../apps/web/components/agent-tasks/share-panel';
import { SubagentPanel } from '../../apps/web/components/agent-tasks/subagent-panel';
import { StepEntry } from '../../apps/web/components/agent-tasks/task-outputs';
import { TaskStepper } from '../../apps/web/components/agent-tasks/task-stepper';
import type { ApiTaskStep, PlanStep } from '../../apps/web/components/agent-tasks/task-model';
import { NAMED_SUBAGENT_STEPS, NAMED_TASK_STEPS } from '../../apps/web/lib/task-step-name';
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
const RAW = ['rsi_model', 'later_kind', 'final_turn.x', 'constructor', '__proto__', 'Final_Turn'];

const step = (step_type: string, i: number): ApiTaskStep => ({ id: `s${i}`, turn: i, step_type, content: `본문 ${i}` });

test('작업 화면 — 코드 에이전트와 같은 두 이름을 쓰고, 모르는 종류는 그대로 보인다', async () => {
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

test('이름이 있는 종류는 다섯 언어 모두 서로 다른 말이고, 코드가 그대로 보이지 않는다', async () => {
  for (const [locale, messages] of NAMES) {
    assert.deepEqual(Object.keys(messages.agentTasks.stepNames).sort(), [...NAMED_TASK_STEPS].sort(), locale);
    const v = await mount(<TaskStepper plan={[]} steps={NAMED_TASK_STEPS.map(step)} status="completed" approvals={null} />, {}, { locale: locale as 'ko', messages });
    try {
      const rows = [...v.window.document.querySelectorAll('li')].map((li) => li.textContent!);
      const names = NAMED_TASK_STEPS.map((type) => messages.agentTasks.stepNames[type]);
      assert.equal(new Set(names).size, names.length, `${locale}: ${names.join(' / ')}`);
      for (const [i, type] of NAMED_TASK_STEPS.entries()) {
        const row = rows.find((text) => text.endsWith(`본문 ${i}`));
        assert.ok(row?.includes(names[i]!), `${locale} ${type}: ${row}`);
        // 변경분은 내려받을 파일의 확장자(.diff)도 보인다
        if (type !== 'diff') assert.ok(!row.includes(type), `${locale}: ${row}`);
      }
      assert.deepEqual(v.intlErrors, []);
    } finally { await v.cleanup(); }
  }
});

test('다른 화면에 이미 있는 말은 그대로 쓴다', () => {
  for (const [locale, { agentTasks, adminAgentTaskMetrics, modelAssignments }] of NAMES) {
    const { stepNames } = agentTasks;
    assert.equal(stepNames.context_trim, adminAgentTaskMetrics.stabilitySignals.context_trim, locale);
    assert.equal(stepNames.output_repetition, adminAgentTaskMetrics.stabilitySignals.output_repetition, locale);
    assert.equal(stepNames.judge, modelAssignments.slots.judge.title, locale);
    assert.equal(stepNames.sandbox_unavailable, agentTasks.errorReason.sandbox_unavailable, locale);
  }
});

test('계획의 "최근 활동" 줄도 같은 이름이고, 도구를 부른 단계는 도구의 이름이다', async () => {
  const plan: PlanStep[] = [{ text: '정리', status: 'in_progress' }];
  for (const [last, name] of [
    [step('final_turn', 1), '마무리'], [step('deliver_first', 1), '산출물부터 만들기'], [step('later_kind', 1), 'later_kind'], [step('steering', 1), '새 지시'],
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

test('병렬 에이전트의 활동도 다섯 언어의 말로 보인다 — 도구가 있으면 도구 이름, 모르는 종류는 그대로', async () => {
  for (const [locale, messages] of NAMES) {
    const kinds = [...NAMED_SUBAGENT_STEPS, 'later_kind'];
    const steps = [...kinds.map((type, seq) => ({ seq, type, tool: null, content: `본문 ${seq}`, at: '2026-12-26T00:00:00.000Z' })), { seq: 20, type: 'tool_call', tool: 'web_search', content: '본문 20', at: '2026-12-26T00:00:00.000Z' }];
    const trace = { traceId: 'a', origin: 'delegate', subIndex: 0, label: '조사', status: 'completed' as const, startedAt: '2026-12-26T00:00:00.000Z', finishedAt: null, steps };
    const v = await mount(<SubagentPanel traces={[trace]} />, {}, { locale: locale as 'ko', messages });
    try {
      await v.click(v.window.document.querySelector('button')!);
      const label = (i: number) => [...v.window.document.querySelectorAll('span')].find((s) => s.textContent === `본문 ${i}`)?.parentElement;
      const names = messages.agentTasks.subagentSteps;
      assert.equal(new Set(Object.values(names)).size, NAMED_SUBAGENT_STEPS.length, locale);
      for (const [i, type] of kinds.entries()) assert.ok(label(i)?.textContent?.includes(type === 'later_kind' ? type : names[type as keyof typeof names]), `${locale} ${type}: ${label(i)?.textContent}`);
      assert.ok(label(20)?.textContent?.includes('web_search'));
      assert.deepEqual(v.intlErrors, []);
    } finally { await v.cleanup(); }
  }
});

test('공유 미리보기의 도구 없는 단계와, 종류가 없거나 빈 단계도 코드가 아니라 말로 보인다. 글자 수의 단위도 그 언어다', async () => {
  for (const [locale, messages] of NAMES) {
    const m = messages.agentTasks;
    const preview = { goal: '목표', status: 'completed', steps: [{ n: 1, type: 'judge', text: '글 1' }, { n: 2, type: 'tool_result', tool: 'web_search', text: '글 2' }], artifacts: [{ id: 'a1', title: '산출물', kind: 'markdown', body: '가나다라마' }], diffs: [] };
    const v = await mount(<><SharePanel taskId={TASK_ID} />{[undefined, ''].map((step_type, i) => <section key={i} data-nameless=""><StepEntry as="div" step={{ id: `x${i}`, turn: 1, step_type, content: '종류 없는 본문' } as unknown as ApiTaskStep} /></section>)}</>, {
      [`GET /api/agent-tasks/${TASK_ID}/share`]: () => ok({ share: null }),
      [`POST /api/agent-tasks/${TASK_ID}/share/preview`]: () => ok({ preview }),
    }, { locale: locale as 'ko', messages });
    const press = async (name: string) => {
      const button = () => [...v.window.document.querySelectorAll('button')].find((b) => b.textContent!.includes(name) && !b.disabled);
      await v.until(() => button() !== undefined, `${locale} ${name}`);
      await v.click(button()!);
    };
    try {
      const nameless = [...v.window.document.querySelectorAll('[data-nameless]')].map((e) => e.textContent!);
      assert.equal(nameless.length, 2);
      for (const text of nameless) assert.ok(text.includes(m.stepUnnamed), `${locale}: ${text}`);
      await press(m.share.title);
      await press(m.share.previewBtn);
      await v.until(() => v.text().includes('글 2'), `${locale} 미리보기`);
      assert.ok(v.text().includes(`${m.stepNames.judge}: 글 1`), v.text());
      assert.ok(v.text().includes('web_search: 글 2'));
      assert.ok(v.text().includes(`(markdown, ${m.artifactSize.replace('{chars}', '5')})`), `${locale} 글자 수: ${v.text()}`);
      assert.deepEqual(v.intlErrors, []);
    } finally { await v.cleanup(); }
  }
});

test('채팅 작업 카드의 "현재 단계" 줄도 같은 이름이다', async () => {
  await withComposer(async (h) => {
    await act(async () => h.ws().open());
    useAppStore.setState({ agentTaskMode: true });
    await h.type('보고서를 만들어 줘');
    await h.send();
    await h.view.until(() => h.view.calls.some((c: Call) => c.method === 'POST' && c.path === `/api/agent-tasks/${TASK_ID}/execute`), '작업을 시작한다');
    for (const [stepType, name] of [['deliver_first', '산출물부터 만들기'], ['later_kind', 'later_kind'], ['assistant', '답변'], ['final_turn', '마무리']]) {
      await h.serverSays({ type: 'agent_task_progress', taskId: TASK_ID, status: 'running', progress: 80, currentTurn: 9, step: { stepType, preview: `미리보기 ${stepType}` } });
      const line = () => [...h.view.window.document.querySelectorAll('p')].find((p) => p.textContent!.includes(`미리보기 ${stepType}`))?.textContent;
      await h.view.until(() => line() !== undefined, stepType!);
      assert.ok(line()!.startsWith(name!), line());
    }
    assert.deepEqual(h.view.intlErrors, []);
  }, ROUTES, { withMessages: true });
});
