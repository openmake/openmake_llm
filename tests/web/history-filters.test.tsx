/**
 * 대화 기록(시안 v2) — 종류·태그 거르개 칩, 폴더 레일, 본문 검색 발췌 강조.
 * 종류 칩은 받은 목록 안에서만 거르고(서버 조회 없음), 태그 칩은 종전 레일의 태그처럼 서버 ?tag= 로 다시 받는다.
 * 발췌 강조는 서버가 ?q= 응답에 발췌(snippet)를 줄 때만 — React 요소(<mark>)로 만든다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import HistoryPage from '../../apps/web/app/(workspace)/history/page';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';
import { mount, ok, type View } from './install-harness';

const h = ko.history;
const NOW = new Date().toISOString();
const CACHE = { id: 'c1', title: 'vLLM 프리픽스 캐싱 정리', updatedAt: NOW, messageCount: 4, model: 'qwen', folderId: 'f1', tags: ['work'] };
const INDEX = { id: 'c2', title: 'PostgreSQL 인덱스 점검', updatedAt: NOW, messageCount: 2, model: 'qwen', folderId: null, tags: [] };
const TASK = { id: 't1', goal: '주간 보고서 정리', status: 'running', updated_at: NOW };

async function view(extra: Parameters<typeof mount>[1] = {}): Promise<View> {
  useAppStore.setState({ authResolved: true, auth: { currentUser: { id: '7', email: 'a@test', name: 'a', role: 'user' }, isGuestMode: false } as never });
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  const client = new QueryClient({ defaultOptions: { queries: { gcTime: 0, retry: false } } });
  return mount(
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value="/history">
        <QueryClientProvider client={client}><HistoryPage /></QueryClientProvider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>,
    {
      'GET /api/addons': () => ok({ addons: [] }),
      'GET /api/chat/folders': () => ok({ folders: [{ id: 'f1', name: '리서치 메모', sessionCount: 1 }] }),
      'GET /api/agent-tasks': () => ok({ tasks: [TASK] }),
      'GET /api/chat/conversations': (call) => {
        const q = new URL(call.path, 'http://x').searchParams;
        if (q.get('q')) return ok({ sessions: [{ ...CACHE, snippet: '요청이 다시 오면 그 부분의 KV 캐시를 새로 계산하지 않고 캐시에서 읽는다' }] });
        if (q.get('tag') === 'work') return ok({ sessions: [CACHE] });
        return ok({ sessions: [CACHE, INDEX] });
      },
      ...extra,
    },
  );
}

test('대화 기록 머리 — 서버 총계가 오면 "대화 N · 에이전트 작업 N · 폴더 N"(폴더는 받은 폴더 수), 없으면 설명 문장(H3)', async () => {
  // 목록은 상한이 있어 2건뿐이어도 총계는 서버 집계를 쓴다
  const v = await view({ 'GET /api/chat/sessions/summary': () => ok({ conversations: 312, agentTasks: 28, folders: 9 }) });
  try {
    await v.until(() => v.text().includes('대화 312'), '총계');
    const header = v.window.document.querySelector('h1')!.parentElement!.parentElement!;
    assert.ok(header.textContent!.includes('대화 312 · 에이전트 작업 28 · 폴더 1'), header.textContent!);
    assert.ok(!v.text().includes(h.description), '설명 문장 대신 총계');
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }

  // 총계 응답이 없으면(이전 서버 · 실패) 설명 문장 그대로
  const old = await view();
  try {
    await old.until(() => old.text().includes(INDEX.title), '목록');
    assert.ok(old.text().includes(h.description));
    assert.doesNotMatch(old.text(), /에이전트 작업 \d+ · 폴더/, '가짜 숫자 없음');
  } finally { await old.cleanup(); }
});

const chip = (v: View, group: string, label: string) => {
  const g = v.window.document.querySelector(`[role="group"][aria-label="${group}"]`)!;
  return [...g.querySelectorAll('button')].find((b) => b.textContent!.startsWith(label))!;
};

test('대화 기록 — 종류 칩은 받은 목록을 거르고 개수를 보인다', async () => {
  const v = await view();
  try {
    await v.until(() => v.text().includes(TASK.goal) && v.text().includes(INDEX.title), '목록');
    assert.equal(chip(v, h.kind.label, h.kind.all).textContent, `${h.kind.all}3`);
    assert.equal(chip(v, h.kind.label, h.kind.chat).textContent, `${h.kind.chat}2`);
    assert.equal(chip(v, h.kind.label, h.kind.task).textContent, `${h.kind.task}1`);
    assert.equal(chip(v, h.kind.label, h.kind.all).getAttribute('aria-pressed'), 'true');

    const before = v.calls.length;
    await v.click(chip(v, h.kind.label, h.kind.task));
    assert.equal(chip(v, h.kind.label, h.kind.task).getAttribute('aria-pressed'), 'true');
    assert.ok(v.text().includes(TASK.goal));
    assert.ok(!v.text().includes(CACHE.title) && !v.text().includes(INDEX.title), '대화는 빠진다');
    assert.equal(v.calls.length, before, '종류 거르개는 서버를 다시 부르지 않는다');

    await v.click(chip(v, h.kind.label, h.kind.chat));
    assert.ok(!v.text().includes(TASK.goal) && v.text().includes(INDEX.title));
    // 폴더 레일은 폴더만 — 태그는 거르개 줄로 옮겼다
    const rail = v.window.document.querySelector(`nav[aria-label="${h.folders.railFolders}"]`)!;
    assert.ok(rail.textContent!.includes('리서치 메모'));
    assert.ok(!rail.textContent!.includes('#work'));
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('대화 기록 — 태그 칩은 서버 ?tag= 로 다시 받고, 다시 누르면 푼다', async () => {
  const v = await view();
  try {
    await v.until(() => v.text().includes(INDEX.title), '목록');
    const tag = chip(v, h.folders.tags, 'work');
    assert.equal(tag.getAttribute('aria-pressed'), 'false');
    await v.click(tag);
    await v.until(() => !v.text().includes(INDEX.title), '태그로 거른 목록');
    assert.ok(v.calls.some((c) => c.path.startsWith('/api/chat/conversations') && c.path.includes('&tag=work')));
    assert.equal(chip(v, h.folders.tags, 'work').getAttribute('aria-pressed'), 'true');
    assert.ok(!v.text().includes(TASK.goal), '태그 거르개 중엔 작업을 섞지 않는다(종전 규칙)');
    await v.click(chip(v, h.folders.tags, 'work'));
    await v.until(() => v.text().includes(INDEX.title), '태그를 풀면 전체 목록');
  } finally { await v.cleanup(); }
});

test('대화 기록 — 본문 검색 발췌가 있으면 검색어를 <mark> 로 강조하고, 지우기 버튼으로 검색을 푼다', async () => {
  const v = await view();
  try {
    await v.until(() => v.text().includes(INDEX.title), '목록');
    const input = v.window.document.querySelector<HTMLInputElement>(`input[aria-label="${h.searchPlaceholder}"]`)!;
    await v.type(input, '캐시');
    await v.until(() => !!v.window.document.querySelector('[data-testid="history-snippet"]'), '발췌');
    const snippet = v.window.document.querySelector('[data-testid="history-snippet"]')!;
    assert.deepEqual([...snippet.querySelectorAll('mark')].map((m) => m.textContent), ['캐시', '캐시']);
    assert.ok(snippet.textContent!.startsWith('요청이 다시 오면'));
    assert.ok(v.calls.some((c) => c.path.includes(`q=${encodeURIComponent('캐시')}`)), '서버 q= 검색');
    // 제목에도 본문에도 없는 대화는 빠진다
    assert.ok(!v.text().includes(INDEX.title));

    await v.click(v.window.document.querySelector(`button[aria-label="${h.clearSearch}"]`)!);
    await v.until(() => v.text().includes(INDEX.title), '검색을 지우면 전체 목록');
    assert.ok(v.window.document.querySelector('[data-testid="history-snippet"]') === null);
  } finally { await v.cleanup(); }
});
