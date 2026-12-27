import assert from 'node:assert/strict';
import test from 'node:test';
import React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { NextIntlClientProvider } from 'next-intl';

import messages from '../../apps/web/messages/ko.json';
import { skillRuntimeAddon } from '../../apps/web/addons/skill-runtime';

// 채팅의 `/이름` — 메뉴가 보여 주는 명령과 고르면 채워지는 글자가 같다. 이름이 겹치면 서버가 가른 명령을 쓴다.
const base = { description: '', category: 'general' };
const skills = [
  { ...base, id: 'a', name: 'witness', command: 'ruflo-core-witness' },
  { ...base, id: 'b', name: 'witness', command: 'ruflo-swarm-witness' },
  { ...base, id: 'c', name: 'Code Review' },
];

test('이름이 겹치는 스킬은 서버가 준 명령을, 나머지는 이름에서 만든 명령을 보이고 채운다', () => {
  const menu = skillRuntimeAddon.slashMenu!;
  const noop = () => {};
  const html = renderToStaticMarkup(
    <NextIntlClientProvider locale="ko" messages={messages} timeZone="Asia/Seoul">
      <menu.View items={skills} grouped={false} activeIndex={0} loading={false} onSelect={noop} onHover={noop} onViewAll={noop} />
    </NextIntlClientProvider>,
  );
  const shown = [...html.matchAll(/font-mono[^>]*>([^<]+)</g)].map((m) => m[1]);
  assert.deepEqual(shown, ['/ruflo-core-witness', '/ruflo-swarm-witness', '/code-review']);
  assert.deepEqual(skills.map((s) => menu.insertText(s)), shown.map((command) => `${command} `));
});
