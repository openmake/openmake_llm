/**
 * 실시간 작업 화면 — 작업이 끝나 공유 브라우저가 정리된 뒤에는 "아직 브라우저를 쓰지 않았어요"가 아니라
 * "작업이 끝나 브라우저를 닫았어요"라고 안내한다. 브라우저를 열지 않고 끝난 작업은 "쓰지 않았어요"로 따로 안내한다.
 * 진행 중이거나 browserControl 이 없으면(이전 서버) 예전 안내 그대로.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { LiveView } from '../../apps/web/components/agent-tasks/live-view';
import { liveNoFrameKey } from '../../apps/web/lib/live-view';
import en from '../../apps/web/messages/en.json';
import ja from '../../apps/web/messages/ja.json';
import zh from '../../apps/web/messages/zh.json';
import de from '../../apps/web/messages/de.json';
import { lv, settle, setup, useFakeClock } from './browser-takeover-test-helpers';

const LIVE = '/api/agent-tasks/t1/live';

/** 끝난(또는 진행 중인) 작업을 한 번 그려 화면 탭의 글을 돌려준다 */
async function screenText(status: string, browserControl: string | undefined, browser: object | null = null): Promise<string> {
  const restore = useFakeClock();
  const reply = { eligible: true, status, browser, terminal: null, ...(browserControl ? { browserControl } : {}) };
  const env = setup((c) => (c.pathname === LIVE ? reply : {}), { visible: true });
  try {
    await env.render(<LiveView taskId="t1" status={status} />);
    await settle();
    return document.querySelector('[role="tabpanel"]')?.textContent ?? '';
  } finally {
    await env.cleanup();
    restore();
  }
}

test('끝난 작업 — 브라우저를 썼으면 "끝나 닫았다", 쓰지 않았으면 "쓰지 않았다"', async () => {
  for (const status of ['completed', 'failed', 'cancelled']) {
    assert.equal(await screenText(status, 'agent'), lv.browserClosed, `${status} + 브라우저를 쓴 작업`);
    assert.equal(await screenText(status, 'none'), lv.browserUnused, `${status} + 브라우저를 쓰지 않은 작업`);
  }
});

test('진행 중이거나 browserControl 이 없으면(이전 서버) 예전 안내 그대로', async () => {
  assert.equal(await screenText('running', 'agent'), lv.noFrame);
  assert.equal(await screenText('running', 'none'), lv.noFrame);
  assert.equal(await screenText('completed', undefined), lv.noFrame);
});

test('세 안내는 다섯 언어 모두 있고 서로 다르다', () => {
  assert.equal(liveNoFrameKey({ status: 'paused', browserControl: 'agent' }), 'noFrame');
  for (const [locale, m] of Object.entries({ ko: { agentTasks: { live: lv } }, en, ja, zh, de })) {
    const live = m.agentTasks.live as Record<string, string>;
    const texts = [live.noFrame, live.browserClosed, live.browserUnused];
    assert.ok(texts.every(Boolean), `${locale}: 빈 문구`);
    assert.equal(new Set(texts).size, 3, `${locale}: 문구가 겹친다`);
  }
});

test('종료 직후 정리 전의 마지막 화면과 인계 상태가 종료 안내를 가리지 않는다', async () => {
  const frame = { at: 123, image: 'YWJj', url: 'https://example.org', title: '마지막 화면' };
  assert.equal(await screenText('completed', 'agent', frame), lv.browserClosed);
  assert.equal(await screenText('cancelled', 'user'), lv.browserClosed);
  assert.equal(await screenText('failed', 'handing_over'), lv.browserClosed);
});
