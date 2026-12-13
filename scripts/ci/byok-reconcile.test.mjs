// scripts/ops/byok-reconcile.cjs — 판정(judge)·인자(parseArgs) 회귀. DB 없이 집계 행 픽스처로 본다.
// 핵심: 실패 호출만 있는 모델(사용량 표 토큰 0, 원장 행 없음)을 불일치로 보던 오탐(종전 종료 코드 3)이 없어야 한다.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const SCRIPT = new URL('../ops/byok-reconcile.cjs', import.meta.url);
const { judge, parseArgs, SQL } = require('../ops/byok-reconcile.cjs');

// pg 는 합계를 문자열로(원장 수량은 NUMERIC 이라 소수 6자리), FULL JOIN 의 빈 쪽을 null 로 준다 — 운영 출력 모양 그대로
const priced = { model: 'hasa:qwen4-35b-a3b', calls: '31', tokens: '105216', errors: '0', ledger_tokens: '105216.000000', unpriced_rows: '0', unknown_rows: '0', missing_or_duplicate_ids: '0', sources: ['db_exact'] };
const unpriced = { ...priced, model: 'gemini:gemini-2.5-flash', tokens: '106834', ledger_tokens: '106834', unpriced_rows: '14', sources: ['unpriced'] };
const failedOnly = { model: 'hasa:qwen3-coder', calls: '2', tokens: '0', errors: '2', ledger_tokens: null, unpriced_rows: null, unknown_rows: null, missing_or_duplicate_ids: null, sources: null };

test('실패 호출만 있는 모델은 일치 — 종전 오탐(종료 코드 3)이 없다', () => {
    const v = judge([priced, failedOnly]);
    assert.equal(v.exitCode, 0);
    assert.equal(v.rows.find((r) => r.model === failedOnly.model).totals_match, true);
});

test('실패 호출만 있는 모델이 있어도 다른 모델의 미등록 근거는 그대로 4', () => {
    assert.equal(judge([unpriced, failedOnly]).exitCode, 4);
});

test('사용량 표에 토큰이 있는데 원장이 없으면 불일치 3', () => {
    assert.equal(judge([{ ...failedOnly, tokens: '120', errors: '1' }]).exitCode, 3);
});

test('원장에만 있는 모델(사용량 표 행 없음)은 불일치 3', () => {
    assert.equal(judge([{ model: 'hasa:x', calls: null, tokens: null, errors: null, ledger_tokens: '50', unpriced_rows: '0', unknown_rows: '0', missing_or_duplicate_ids: '0', sources: ['db_exact'] }]).exitCode, 3);
});

test('토큰 합계가 다르거나 멱등 키가 중복이면 3', () => {
    assert.equal(judge([{ ...priced, ledger_tokens: '105215' }]).exitCode, 3);
    assert.equal(judge([{ ...priced, missing_or_duplicate_ids: '1' }]).exitCode, 3);
});

test('근거 미기록(rateSource 없음) 행은 4, 전부 근거가 있고 일치하면 0', () => {
    assert.equal(judge([{ ...priced, unknown_rows: '2' }]).exitCode, 4);
    assert.equal(judge([priced]).exitCode, 0);
});

test('구간에 행이 없으면 종전처럼 3(대조할 수 없음)', () => {
    assert.equal(judge([]).exitCode, 3);
});

test('인자 — 시간대가 붙은 지난 시각 두 개, 앞이 이르다', () => {
    const now = Date.parse('2026-12-13T12:00:00Z');
    assert.deepEqual(parseArgs(['2026-12-13T15:04:40+09:00', '2026-12-13T19:05:00+09:00'], now), { from: '2026-12-13T15:04:40+09:00', until: '2026-12-13T19:05:00+09:00' });
    assert.equal(parseArgs(['2026-12-13T15:04:40', '2026-12-13T19:05:00+09:00'], now), null);
    assert.equal(parseArgs(['2026-12-13T19:05:00+09:00', '2026-12-13T15:04:40+09:00'], now), null);
    assert.equal(parseArgs(['2026-12-13T10:00:00Z', '2026-12-13T13:00:00Z'], now), null); // 끝이 미래
    assert.equal(parseArgs(['2026-12-13T10:00:00Z'], now), null);
});

test('SQL 은 판정을 하지 않고(NULL 비교 오탐의 원인) 읽기 전용이다', () => {
    assert.doesNotMatch(SQL, /totals_match|coalesce\(tokens\s*=\s*ledger_tokens/i);
    const src = readFileSync(SCRIPT, 'utf8');
    assert.match(src, /BEGIN READ ONLY/);
    assert.doesNotMatch(SQL, /\b(INSERT|UPDATE|DELETE|TRUNCATE|ALTER|DROP)\b/i);
});

test('표준 입력(node -)으로 실행해도 진입한다 — 인자 없으면 종료 코드 2', () => {
    const r = spawnSync(process.execPath, ['-'], { input: readFileSync(SCRIPT), env: { PATH: process.env.PATH }, encoding: 'utf8' });
    assert.equal(r.status, 2);
    assert.match(r.stderr, /two ordered past timestamps/);
});

test('require 로 불러오면 조회하지 않는다(시험이 DB 에 붙지 않는다)', () => {
    const r = spawnSync(process.execPath, ['-e', `require(${JSON.stringify(fileURLToPath(SCRIPT))}); console.log('loaded')`], { env: { PATH: process.env.PATH }, encoding: 'utf8' });
    assert.equal(r.status, 0);
    assert.equal(r.stdout.trim(), 'loaded');
});
