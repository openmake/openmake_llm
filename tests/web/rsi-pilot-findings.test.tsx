/**
 * 관리자 평가 결과의 고칠 여지와 봉인을 열 조건 — 서버의 한국어 글 대신 조건의 이름과 수로 다섯 언어를 만들고,
 * 조건이 다 맞아도 열어도 된다고 적지 않는다. 고칠 여지가 없었던 것은 오류가 아니라 알림이다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { mount, type View } from './install-harness';
import { detail, frame, pilot, testId } from './rsi-fixtures';
import { EvaluationSection } from '../../apps/web/components/admin/rsi/evaluation-section';
import type { RsiEvaluation } from '../../apps/web/lib/rsi-admin';
import de from '../../apps/web/messages/de.json';
import en from '../../apps/web/messages/en.json';
import ja from '../../apps/web/messages/ja.json';
import ko from '../../apps/web/messages/ko.json';
import zh from '../../apps/web/messages/zh.json';

const LOCALES = { ko, en, ja, zh, de };
const t = ko.adminRsi.evaluation;
const FINAL_CHECK = '--stage check-open-conditions';
type Opening = NonNullable<RsiEvaluation['opening']>;

async function using(evaluations: RsiEvaluation[], run: (v: View) => void, locale: keyof typeof LOCALES = 'ko'): Promise<void> {
  const v = await mount(frame(<EvaluationSection evaluations={evaluations} input={null} />), {}, { locale, messages: LOCALES[locale] });
  try { run(v); assert.deepEqual(v.intlErrors, []); } finally { await v.cleanup(); }
}
const row = (v: View, name: string) => [...v.window.document.querySelectorAll('tbody tr')].map((r) => [...r.children].map((c) => c.textContent)).find(([first]) => first === name);
const condition = (v: View, id: string) => v.window.document.querySelector<HTMLElement>(`[data-opening="${id}"]`);
const opening = (over: Partial<Opening> = {}): Opening => ({ ...pilot().opening!, ...over });
const allMet = opening().conditions.map((c) => ({ ...c, met: true }));

test('표 — 고칠 여지는 끝낸 탐색의 열에만 수로 보이고, 없으면 줄을 더하지 않는다', async () => {
  await using([pilot(), ...detail().evaluations], (v) => {
    assert.deepEqual(row(v, t.baselineAccuracy), [t.baselineAccuracy, '70.8%', '—']);
    assert.deepEqual(row(v, t.baselineMissed), [t.baselineMissed, '5 / 12', '—']);
    assert.deepEqual(row(v, t.neededNetFixes), [t.neededNetFixes, '2', '—']);
    assert.ok(!testId(v, 'rsi-no-headroom'), '통과할 여지가 있었으면 알리지 않는다');
  });
  await using(detail().evaluations, (v) => {
    assert.ok(!row(v, t.baselineAccuracy) && !row(v, t.baselineMissed) && !row(v, t.neededNetFixes));
    assert.ok(!testId(v, 'rsi-opening') && !testId(v, 'rsi-no-headroom'));
  });
});

test('고칠 여지가 없었으면 글 탓이 아니라고 다섯 언어로 알린다 — 오류로 그리지 않는다', async () => {
  const none = pilot({ headroom: { cases: 12, fixable_cases: 1, baseline_accuracy: 0.97, needed_net_fixes: 2, reason: '서버가 한국어로 쓴 까닭' }, opening: undefined });
  for (const [locale, messages] of Object.entries(LOCALES)) {
    await using([none], (v) => {
      const note = testId(v, 'rsi-no-headroom')!;
      const { title, body } = messages.adminRsi.evaluation.noHeadroom;
      assert.ok(note.textContent!.includes(title.split('{time}')[1]), locale);
      assert.ok(note.textContent!.includes(body.replace('{fixable}', '1').replace('{needed}', '2')), locale);
      assert.equal(note.getAttribute('role'), 'note');
      assert.ok(!v.text().includes('서버가 한국어로 쓴 까닭'));
      assert.ok(!v.window.document.querySelector('[role="alert"]'));
    }, locale as keyof typeof LOCALES);
  }
});

test('조건은 서버의 글 대신 잰 값과 기준으로 적고, 어긋난 것이 있으면 열리지 않는다고 적는다', async () => {
  for (const [locale, messages] of Object.entries(LOCALES)) {
    await using([pilot()], (v) => {
      const m = messages.adminRsi.evaluation.opening;
      const box = testId(v, 'rsi-opening')!;
      assert.ok(!box.textContent!.includes('서버의 글'), locale);
      const passed = condition(v, 'pilot_passed')!;
      assert.ok(passed.textContent!.includes(`${m.detail.passed} ${m.detail.repeated.replace('{count}', '2')}`) && !passed.textContent!.includes(m.serverNote), locale);
      if (locale !== 'ko') assert.doesNotMatch(box.textContent!, /[가-힣]/, locale);
      for (const id of ['pilot_passed', 'baseline_accuracy', 'cost_growth', 'ring0'] as const) assert.ok(condition(v, id)!.textContent!.includes(m.conditions[id]), `${locale} ${id}`);
      assert.match(condition(v, 'baseline_accuracy')!.textContent!, /70[.,]8%.*85%/);
      assert.match(condition(v, 'cost_growth')!.textContent!, /\+4%.*\+10%.*[-−]2%.*\+10%/);
      assert.equal(condition(v, 'ring0')!.dataset.met, 'false');
      assert.ok(condition(v, 'ring0')!.textContent!.includes(m.unmet) && condition(v, 'ring0')!.textContent!.includes(m.detail.ring0Changed));
      assert.ok(box.textContent!.includes(m.someUnmet.replace('{count}', '1')) && !box.textContent!.includes(m.allMet));
      assert.ok(box.textContent!.includes(FINAL_CHECK));
    }, locale as keyof typeof LOCALES);
  }
});

test('조건이 다 맞아도 열어도 된다고 적지 않는다 — 모두 맞다고만 적고 최종 확인 명령을 보인다', async () => {
  await using([pilot({ opening: opening({ conditions: allMet }) })], (v) => {
    const box = testId(v, 'rsi-opening')!;
    const { allMet: all, samePlan, finalCheck, preflight } = t.opening;
    assert.ok(box.textContent!.endsWith(`${all}${samePlan}${finalCheck}npm run eval:rsi -- … ${FINAL_CHECK}${preflight}npm run eval:rsi -- … --stage preflight`));
    assert.equal(v.window.document.querySelectorAll('[data-opening][data-met="true"]').length, 4);
  });
  for (const { adminRsi } of Object.values(LOCALES)) assert.doesNotMatch(adminRsi.evaluation.opening.allMet, /봉인|seal|封|siegel/i, '봉인을 열 수 있다는 말로 읽히지 않는다');
});

const failed = opening().conditions.map((c) => ({ ...c, met: c.id !== 'pilot_passed', ...(c.id === 'pilot_passed' ? { detail: '순고침이 <b>1건</b>뿐이다' } : {}) }));

test('탐색을 통과하지 못한 까닭은 코드와 수로 다섯 언어로 적는다 — 서버의 글을 섞지 않는다', async () => {
  const stops: [string, number | null, number | null][] = [['not_finished', null, null], ['not_measured', null, null], ['safety_worse', 3, null], ['regressed', null, null], ['no_gain', null, null], ['too_few_net_fixes', 1, 2], ['weak_signal', 0.514, 1]];
  for (const [locale, messages] of Object.entries(LOCALES)) {
    for (const [code, measured, needed] of stops) {
      await using([pilot({ opening: opening({ conditions: failed, same_plan_pilots: 1, pilot_stop: { code, measured, needed } as Opening['pilot_stop'] }) })], (v) => {
        const m = messages.adminRsi.evaluation.opening;
        const shown = condition(v, 'pilot_passed')!.textContent!;
        const text = m.stop[code as keyof typeof m.stop].replace('{measured}', code === 'weak_signal' ? (locale === 'de' ? '0,51' : '0.51') : String(measured)).replace('{needed}', String(needed));
        assert.ok(shown.endsWith(text), `${locale} ${code}: ${shown}`);
        assert.ok(!shown.includes('순고침이 <b>'));
      }, locale as keyof typeof LOCALES);
    }
  }
});

test('까닭의 코드를 모르거나 주지 않는 서버면 서버의 글을 글자 그대로 보인다', async () => {
  for (const pilot_stop of [undefined, { code: 'brand_new', measured: null, needed: null } as unknown as Opening['pilot_stop']]) {
    await using([pilot({ opening: opening({ conditions: failed, pilot_stop }) })], (v) => {
      const shown = condition(v, 'pilot_passed')!.textContent!;
      assert.ok(shown.includes(t.opening.detail.notPassed) && shown.includes(`${t.opening.serverNote} 순고침이 <b>1건</b>뿐이다`));
      assert.ok(testId(v, 'rsi-opening')!.textContent!.includes(t.opening.someUnmet.replace('{count}', '1')));
    });
  }
  await using([pilot({ opening: opening({ same_plan_pilots: undefined }) })], (v) => assert.ok(condition(v, 'pilot_passed')!.textContent!.includes('두 번 가운데 마지막'), '잰 횟수를 주지 않는 서버'));
});

test('모르는 조건이 와도 이름과 서버의 글을 글자 그대로 보인다', async () => {
  const conditions = [...allMet, { id: 'new_rule', met: false, detail: '<b>새 조건</b>' }] as Opening['conditions'];
  await using([pilot({ opening: opening({ conditions }) })], (v) => {
    assert.ok(condition(v, 'new_rule')!.textContent!.includes('new_rule') && condition(v, 'new_rule')!.textContent!.includes('<b>새 조건</b>'));
  });
  await using([pilot({ opening: opening({ conditions: [] }) })], (v) => assert.ok(!testId(v, 'rsi-opening'), '본 조건이 없으면 "모두 맞음" 이라고 적지 않는다'));
});

test('비용을 재지 못한 탐색을 0% 로 적지 않는다 — 잰 것만 값으로 적는다', async () => {
  const conditions = opening().conditions.map((c) => ({ ...c, met: c.id !== 'cost_growth' }));
  const { tokens, latency, tokensUnknown, latencyUnknown } = t.opening.detail;
  const at = (text: string, value: string) => text.replace('{value}', value).replace('{limit}', '+10%');
  const metrics = { ...pilot().metrics!, tokens_delta: null, latency_delta: null };
  const cases: [RsiEvaluation['metrics'], string][] = [
    [metrics, `${tokensUnknown} · ${latencyUnknown}`], [null, `${tokensUnknown} · ${latencyUnknown}`],
    [{ ...metrics, tokens_delta: 0 }, `${at(tokens, '0%')} · ${latencyUnknown}`], [{ ...metrics, latency_delta: 0.1 }, `${tokensUnknown} · ${at(latency, '+10%')}`],
  ];
  for (const [measured, text] of cases) {
    await using([pilot({ metrics: measured, opening: opening({ conditions }) })], (v) => assert.ok(condition(v, 'cost_growth')!.textContent!.endsWith(text), `${text}: ${condition(v, 'cost_growth')!.textContent}`));
  }
  await using([pilot({ metrics })], (v) => assert.deepEqual([row(v, t.tokens)?.[1], row(v, t.latency)?.[1]], ['—', '—'], '표에서도'));
});

test('이름이 없는 조건도 무엇인지 모른다고 적고 서버의 글을 보인다', async () => {
  const conditions = [...allMet, { met: false, detail: '이름 없이 온 글' }] as Opening['conditions'];
  await using([pilot({ opening: opening({ conditions }) })], (v) => {
    const last = [...testId(v, 'rsi-opening')!.querySelectorAll('li')].at(-1)!.textContent!;
    assert.ok(last.includes(t.opening.unnamed) && last.includes('이름 없이 온 글') && !last.includes('—'), last);
  });
});

test('서버가 판정하지 못한 조건은 알 수 없음으로 보이고, 나머지가 다 맞아도 모두 맞는다고 적지 않는다', async () => {
  const three = allMet.filter((c) => c.id !== 'ring0');
  for (const [locale, messages] of Object.entries(LOCALES)) {
    const m = messages.adminRsi.evaluation.opening;
    await using([pilot({ opening: opening({ conditions: three, not_checked: ['ring0'] }) })], (v) => {
      const box = testId(v, 'rsi-opening')!;
      const ring0 = condition(v, 'ring0')!;
      assert.equal(box.querySelectorAll('li').length, 4);
      assert.equal(ring0.dataset.met, 'unknown');
      for (const text of [m.conditions.ring0, m.unknown, m.detail.notChecked]) assert.ok(ring0.textContent!.includes(text), `${locale} ${text}`);
      assert.ok(box.textContent!.includes(m.someUnknown.replace('{count}', '1')) && !box.textContent!.includes(m.allMet), locale);
    }, locale as keyof typeof LOCALES);
  }
  // 어긋난 것이 있으면 그것이 먼저다
  await using([pilot({ opening: opening({ conditions: three.map((c) => ({ ...c, met: c.id !== 'cost_growth' })), not_checked: ['ring0'] }) })], (v) => {
    assert.ok(testId(v, 'rsi-opening')!.textContent!.includes(t.opening.someUnmet.replace('{count}', '1')));
  });
});

test('어느 계획의 탐색인지 — 해시와 봉인을 잴 모델을 글자 그대로 보이고, 없는 것은 적지 않는다', async () => {
  const plan = (sealed_model: Opening['plan']['sealed_model']) => [pilot({ opening: opening({ plan: { protocol_hash: '0f3a9c21b7de', sealed_model } }) })];
  await using(plan({ id: '<b>model-b</b>', version: '3' }), (v) => {
    assert.equal(testId(v, 'rsi-opening-plan')!.textContent, `${t.opening.plan} 0f3a9c21b7de · ${t.opening.sealedModel} <b>model-b</b> · 3`);
  });
  await using(plan(null), (v) => { assert.equal(testId(v, 'rsi-opening-plan')!.textContent, `${t.opening.plan} 0f3a9c21b7de`); });
  await using([pilot({ opening: opening({ plan: undefined }) })], (v) => { assert.ok(!!testId(v, 'rsi-opening') && !testId(v, 'rsi-opening-plan')); });
});
