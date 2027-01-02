/**
 * MCP 인스턴스 이력의 사유 글 — crashed 행만 오류 색, 그 밖(starting·running·stopped)은 읽을 수 있는 보조 글씨(text-muted)로 그린다.
 * 백엔드가 스스로 고친 기록("runner cache repaired: npx=…")은 번역 문구로 보인다. 웹은 서버 파일을 import 하지 않으므로 서버 상수
 * (MCP_RUNNER_CACHE_REPAIRED_NOTE)와 그것을 남기는 형식을 소스로 읽어 웹 대응과 대조한다.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import test from 'node:test';
import { JSDOM } from 'jsdom';
import React, { act } from 'react';
import { createRoot } from 'react-dom/client';
import { NextIntlClientProvider } from 'next-intl';

import ko from '../../apps/web/messages/ko.json';
import en from '../../apps/web/messages/en.json';
import ja from '../../apps/web/messages/ja.json';
import zh from '../../apps/web/messages/zh.json';
import de from '../../apps/web/messages/de.json';
import { RUNNER_CACHE_REPAIRED_NOTE, failureCodeOf, instanceNoteView } from '../../apps/web/addons/mcp-runtime/instance-note';
import { McpInstancesPanel } from '../../apps/web/addons/mcp-runtime/components/mcp-instances-panel';

const API = join(process.cwd(), 'apps/api/src/addons/mcp-runtime'); // run-tests.mjs 가 저장소 루트를 cwd 로 준다

test('웹 머리말이 서버 상수와 같고, 서버는 "머리말: …" 형식으로 남긴다', () => {
  const constant = /export const MCP_RUNNER_CACHE_REPAIRED_NOTE\s*=\s*'([^']+)'/.exec(readFileSync(join(API, 'runner-cache-repair.ts'), 'utf8'))?.[1];
  assert.equal(constant, RUNNER_CACHE_REPAIRED_NOTE);
  const supervisor = readFileSync(join(API, 'lifecycle-supervisor.ts'), 'utf8');
  assert.match(supervisor, /`\$\{MCP_RUNNER_CACHE_REPAIRED_NOTE\}: /, '서버가 남기는 형식이 바뀌면 instanceNoteView 도 맞춘다');
});

test('instanceNoteView — crashed 만 오류, 고친 기록은 문구 열쇠', () => {
  assert.deepEqual(instanceNoteView('crashed', 'spawn ENOENT'), { error: true, messageKey: null });
  for (const status of ['starting', 'running', 'stopped']) {
    assert.deepEqual(instanceNoteView(status, 'orphaned by restart'), { error: false, messageKey: null });
    assert.deepEqual(instanceNoteView(status, `${RUNNER_CACHE_REPAIRED_NOTE}: npx=abc123`), { error: false, messageKey: 'runnerCacheRepaired' });
  }
  assert.equal(instanceNoteView('starting', RUNNER_CACHE_REPAIRED_NOTE).messageKey, 'runnerCacheRepaired');
  // 머리말로 시작하지만 다른 글(예: 오타·다른 사유)은 원문 그대로
  assert.equal(instanceNoteView('starting', `${RUNNER_CACHE_REPAIRED_NOTE}x`).messageKey, null);
  // crashed 행에 같은 글이 붙어도 오류 색은 유지한다(문구만 바꾼다)
  assert.deepEqual(instanceNoteView('crashed', `${RUNNER_CACHE_REPAIRED_NOTE}: npx=abc`), { error: true, messageKey: 'runnerCacheRepaired' });
});

test('failureCodeOf — 코드만 온 실패만 코드로 읽는다', () => {
  assert.equal(failureCodeOf('[process_exited]'), 'process_exited');
  for (const note of ['[timeout] too slow', 'exit code=1', '']) assert.equal(failureCodeOf(note), null);
});

test('5개 언어 모두 문구가 있다', () => {
  for (const [locale, m] of Object.entries({ ko, en, ja, zh, de })) {
    const ns = (m as Record<string, Record<string, string>>).mcpInstances;
    assert.ok(ns.runnerCacheRepaired?.trim(), `${locale} mcpInstances.runnerCacheRepaired`);
    assert.ok(ns.colError?.trim(), `${locale} mcpInstances.colError`);
  }
});

const instances = [
  { id: 1, mcp_server_id: 'mcp_a', user_id: 'u1', pid: 11, status: 'starting', started_at: '2026-12-20T00:00:00Z', stopped_at: null, last_error: `${RUNNER_CACHE_REPAIRED_NOTE}: npx=abc123` },
  { id: 2, mcp_server_id: 'mcp_a', user_id: 'u1', pid: null, status: 'stopped', started_at: '2026-12-19T00:00:00Z', stopped_at: '2026-12-19T01:00:00Z', last_error: 'orphaned by restart' },
  { id: 3, mcp_server_id: 'mcp_a', user_id: 'u1', pid: null, status: 'crashed', started_at: '2026-12-18T00:00:00Z', stopped_at: '2026-12-18T00:01:00Z', last_error: 'spawn ENOENT' },
  { id: 4, mcp_server_id: 'mcp_a', user_id: 'u1', pid: 12, status: 'running', started_at: '2026-12-17T00:00:00Z', stopped_at: null, last_error: null },
];

async function render() {
  const dom = new JSDOM('<div id="root"></div>', { url: 'http://localhost/settings' });
  Object.assign(globalThis, { window: dom.window, document: dom.window.document, IS_REACT_ACT_ENVIRONMENT: true });
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (input) => {
    const url = new URL(String(input), 'http://localhost');
    if (url.pathname.endsWith('/instances')) return Response.json({ success: true, data: { instances } });
    if (url.pathname.endsWith('/metrics')) return Response.json({ success: true, data: { metrics: null } });
    return Response.json({ success: true, data: {} });
  };
  const root = createRoot(document.getElementById('root')!);
  await act(async () => {
    root.render(
      <NextIntlClientProvider locale="ko" messages={ko} timeZone="Asia/Seoul">
        <McpInstancesPanel servers={[{ id: 'mcp_a', name: 'files' }]} />
      </NextIntlClientProvider>,
    );
  });
  const select = document.querySelector('select')!;
  await act(async () => {
    const setValue = Object.getOwnPropertyDescriptor(dom.window.HTMLSelectElement.prototype, 'value')!.set!;
    setValue.call(select, 'mcp_a');
    select.dispatchEvent(new dom.window.Event('change', { bubbles: true }));
  });
  await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
  const rows = [...document.querySelectorAll('tbody tr')];
  const noteOf = (index: number) => rows[index].querySelector('td:last-child span')!;
  return {
    rows,
    noteOf,
    cleanup: () => { act(() => root.unmount()); globalThis.fetch = originalFetch; dom.window.close(); },
  };
}

test('패널 — 고친 기록은 보조 글씨의 번역 문구(원문은 title), 정리 사유도 보조 글씨, crashed 만 오류 색', async () => {
  const v = await render();
  try {
    assert.equal(v.rows.length, 4);
    const repaired = v.noteOf(0);
    assert.equal(repaired.textContent, ko.mcpInstances.runnerCacheRepaired);
    assert.equal(repaired.getAttribute('title'), `${RUNNER_CACHE_REPAIRED_NOTE}: npx=abc123`);
    assert.ok(repaired.classList.contains('text-muted'));
    assert.ok(!repaired.classList.contains('text-danger'));
    assert.ok(!repaired.classList.contains('text-faint'), 'faint 는 글자 대비가 모자라 본문 글자에 쓰지 않는다');

    const stopped = v.noteOf(1);
    assert.equal(stopped.textContent, 'orphaned by restart');
    assert.ok(stopped.classList.contains('text-muted'));
    assert.ok(!stopped.classList.contains('text-danger'));

    const crashed = v.noteOf(2);
    assert.equal(crashed.textContent, 'spawn ENOENT');
    assert.ok(crashed.classList.contains('text-danger'));

    assert.equal(v.noteOf(3).textContent, '—'); // 사유 없는 행은 종전대로
  } finally { v.cleanup(); }
});
