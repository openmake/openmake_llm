/** 관리자 대화 화면의 딥 리서치 상세 — 단계의 종류를 다섯 언어의 이름으로 보이고, 모르는 종류는 서버의 글 그대로다. */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import AdminConversationsPage from '../../apps/web/app/(workspace)/admin/conversations/page';
import de from '../../apps/web/messages/de.json';
import en from '../../apps/web/messages/en.json';
import ja from '../../apps/web/messages/ja.json';
import ko from '../../apps/web/messages/ko.json';
import zh from '../../apps/web/messages/zh.json';
import { mount, ok } from './install-harness';
import { frame } from './rsi-fixtures';

const NAMED = ['decompose', 'search', 'synthesize', 'report'] as const;
const RAW = ['later_kind', 'constructor', 'report.x'];

test('단계 이름', async () => {
  const steps = [...NAMED, ...RAW].map((step_type, i) => ({ step_number: i, step_type, result: `본문 ${i}` }));
  for (const [locale, messages] of [['ko', ko], ['en', en], ['ja', ja], ['zh', zh], ['de', de]] as const) {
    const t = messages.adminConversations;
    const v = await mount(frame(<AdminConversationsPage />), {
      'GET /api/research/sessions': () => ok({ sessions: [{ id: 'r1', topic: '주제', status: 'completed' }] }),
      'GET /api/research/sessions/r1': () => ok({ session: { id: 'r1', topic: '주제', status: 'completed' }, steps }),
      'GET /api/agent-tasks': () => ok({ tasks: [] }),
      'GET /api/admin/users': () => ok({ users: [] }),
      'GET /api/chat/conversations': () => ok({ sessions: [], total: 0 }),
      'GET /api/debug-queue': () => ok({ items: [] }),
    }, { locale, messages });
    try {
      await v.click(v.byText('button', t.tabs.research)!);
      await v.until(() => Boolean(v.byText('td', '주제')), '목록');
      await v.click(v.byText('td', '주제')!);
      await v.until(() => v.window.document.body.textContent!.includes('본문 6'), '단계');
      const names = [...v.window.document.querySelectorAll('[role="dialog"] span + span')].map((el) => el.textContent);
      assert.deepEqual(names, [...NAMED.map((name) => t.researchDetail.types[name]), ...RAW], locale);
      assert.deepEqual(v.intlErrors, []);
    } finally { await v.cleanup(); }
  }
});
