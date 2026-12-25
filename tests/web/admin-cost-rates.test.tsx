/** 비용 단가표 — 표의 머리글과 입력 칸의 이름이 DB 의 칸 이름(`rate_key` 등)이 아니라 그 언어의 말이다 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { mount, ok } from './install-harness';
import { frame } from './rsi-fixtures';
import CostRatesPage from '../../apps/web/app/(workspace)/admin/cost-rates/page';
import de from '../../apps/web/messages/de.json';
import en from '../../apps/web/messages/en.json';
import ja from '../../apps/web/messages/ja.json';
import ko from '../../apps/web/messages/ko.json';
import zh from '../../apps/web/messages/zh.json';

test('단가표의 머리글·입력 칸·설명이 다섯 언어의 말이다', async () => {
  for (const [locale, messages] of Object.entries({ ko, en, ja, zh, de })) {
    const m = messages.adminCostRates;
    const rate = { kind: 'llm', rate_key: 'model-a', unit: 'token_in', usd_micros_per_unit: 3, note: null, updated_at: '2026-12-25T00:00:00.000Z' };
    const v = await mount(frame(<CostRatesPage />), { 'GET /api/admin/cost-rates': () => ok({ rates: [rate], kinds: [{ kind: 'llm', units: ['token_in'] }] }) }, { locale: locale as 'ko', messages });
    try {
      await v.until(() => v.window.document.querySelector('th') !== null, `${locale} 표`);
      const head = [...v.window.document.querySelectorAll('th')].map((e) => e.textContent);
      assert.deepEqual(head, [m.kind, m.rateKey, m.unit, m.value, m.note, ''], locale);
      const names = [...v.window.document.querySelectorAll('select, input')].map((e) => e.getAttribute('aria-label'));
      assert.deepEqual(names, [m.kind, m.rateKey, m.unit, m.value, m.note], locale);
      const placeholders = [...v.window.document.querySelectorAll('input')].map((e) => e.placeholder).join();
      assert.ok(!`${v.text()} ${placeholders}`.includes('rate_key'), `${locale}: ${v.text()}`);
      assert.deepEqual(v.intlErrors, []);
    } finally { await v.cleanup(); }
  }
});
