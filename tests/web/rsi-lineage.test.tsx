/**
 * RSI 계보 — 서버가 준 간선을 나온 곳 → 후보 → 거친 단계의 순서로 그린다. 후보 상세와 계보 화면이 같은 그림을 쓴다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { mount, ok, type View } from './install-harness';
import { BASE, byLabel, candidate, choose, detail, emptyMetrics, frame, lineageEdges, promoted, queue, routes, testId } from './rsi-fixtures';
import { CandidateDetail } from '../../apps/web/components/admin/rsi/candidate-detail';
import { LineageView } from '../../apps/web/components/admin/rsi/lineage-view';
import type { RsiLineageEdge } from '../../apps/web/lib/rsi-admin';
import en from '../../apps/web/messages/en.json';
import ko from '../../apps/web/messages/ko.json';

const t = ko.adminRsi;
const DETAIL = `GET ${BASE}/candidates/12`;
const LIST = `GET ${BASE}/candidates`;
const withEdges = (edges: RsiLineageEdge[]) => ({ lineage: { ...detail().lineage!, edges } });
/** 그림의 칸들 — 위에서 아래로 */
const levels = (v: View) => [...testId(v, 'rsi-lineage')!.children].map((li) => li.textContent!);

test('후보 상세: 나온 곳 → 이 후보 → 거친 단계를 순서대로 그리고, 같은 루브릭의 다른 후보로 이어 준다', async () => {
  const v = await mount(frame(<CandidateDetail id="12" />), routes({ [DETAIL]: () => ok(promoted(withEdges(lineageEdges()))) }));
  try {
    const [origin, self, ...steps] = levels(v);
    for (const part of [`${t.detail.rubric} #4 · ${t.rubricStatuses.accepted}`, `${t.lineage.nodes.skill_version} writer@3f9a`, t.lineage.siblings]) assert.ok(origin.includes(part), `${part} — ${origin}`);
    assert.equal(origin.split(`${t.detail.rubric} #4`).length, 2, '같은 루브릭은 한 번만');
    const siblings = [...testId(v, 'rsi-lineage-siblings')!.querySelectorAll('li')];
    assert.deepEqual(siblings.map((li) => [li.textContent, li.querySelector('a')!.getAttribute('href')]), [[`#11${t.statuses.rejected}`, '/admin/rsi?candidate=11']], '이 후보는 빼고');
    assert.equal(self, `이 후보 #12 ${t.statuses.demoted}`);
    assert.equal(testId(v, 'rsi-lineage')!.querySelectorAll('[aria-current="true"]').length, 1);
    assert.equal(steps.length, 6);
    // 단계 이름만으로 모자란 만료 연장·일시 중지·재개에만 종류를 붙인다
    const names = [...testId(v, 'rsi-lineage')!.children].slice(2).map((li) => li.querySelector('p')!.textContent);
    assert.deepEqual(names, [t.steps.approved, t.steps.canary_admin, ...(['renewed', 'paused', 'resumed'] as const).map((kind) => `${t.steps.canary_admin} · ${t.lineage.kinds[kind]}`), t.steps.demoted]);
    assert.deepEqual(steps.map((text) => text.endsWith(` · ${t.actorSystem}`)), [false, false, true, true, false, true]);
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('후보 상세: 간선을 주지 않는 서버면 그림만 뺀다', async () => {
  const v = await mount(frame(<CandidateDetail id="12" />), routes());
  try {
    assert.equal(testId(v, 'rsi-lineage'), null);
    assert.ok(v.text().includes(t.detail.budgetUsed), '나머지 출처는 그대로');
  } finally { await v.cleanup(); }
});

test('계보 화면: 첫 후보를 보이고, 고른 후보의 계보로 바꾼다', async () => {
  const other: RsiLineageEdge = { ...lineageEdges()[1], from: { type: 'rubric', id: '9', status: 'accepted' }, to: { type: 'candidate', id: '15', status: 'gated' } };
  const v = await mount(frame(<LineageView />), routes({
    [LIST]: () => ok(queue([candidate('12'), candidate('15', { hypothesis: '다른 제안' })])),
    [DETAIL]: () => ok(detail(withEdges(lineageEdges()))),
    [`${DETAIL.slice(0, -2)}15`]: () => ok(detail(withEdges([other]), { id: '15' })),
  }));
  try {
    await v.until(() => testId(v, 'rsi-lineage') !== null, '첫 후보');
    assert.ok(levels(v)[0].includes('#4'));
    await choose(v, byLabel(v, 'select', t.lineage.pick), '15');
    await v.until(() => testId(v, 'rsi-lineage')?.textContent!.includes('#9') ?? false, '고른 후보');
    assert.deepEqual([levels(v).length, levels(v)[1]], [2, `이 후보 #15 ${t.statuses.gated}`], '승인 전이면 단계가 없다');
    assert.ok(v.text().includes('다른 제안'));
    assert.equal([...v.window.document.querySelectorAll('a')].find((a) => a.textContent === t.lineage.open)!.getAttribute('href'), '/admin/rsi?candidate=15');
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('계보 화면: 후보가 없으면 빈 상태, 간선을 주지 않는 서버면 그렇다고 적는다 — 영어 문구도 빠짐없다', async () => {
  const empty = await mount(frame(<LineageView />), routes({ [LIST]: () => ok(queue([])), [`GET ${BASE}/metrics`]: () => ok(emptyMetrics()) }));
  try { assert.ok(empty.text().includes(t.queue.empty)); } finally { await empty.cleanup(); }
  const v = await mount(frame(<LineageView />), routes(), { locale: 'en', messages: en });
  try {
    await v.until(() => v.text().includes(en.adminRsi.lineage.none), '없다고 알림');
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('계보의 이름은 글자로만 그리고, 모르는 종류도 코드 그대로 보인다', async () => {
  const [, proposed, revised, approved] = lineageEdges();
  const edges = [proposed, { ...revised, from: { type: 'skill_version', id: '<b>w\u202Eriter</b>@3f', status: null } }, { ...approved, kind: 'brand_new', to: { ...approved.to, status: 'new:step' } }];
  const v = await mount(frame(<CandidateDetail id="12" />), routes({ [DETAIL]: () => ok(detail(withEdges(edges))) }));
  try {
    const graph = testId(v, 'rsi-lineage')!;
    assert.equal(graph.querySelector('b'), null);
    assert.equal(graph.querySelector('[data-hidden-char]')!.textContent, 'U+202E');
    assert.ok(levels(v)[2].includes('new:step · brand_new'), levels(v)[2]);
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});
