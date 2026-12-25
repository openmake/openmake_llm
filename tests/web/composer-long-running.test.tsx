/**
 * 작성창 에이전트 작업 메뉴의 "장시간 실행" 토글(장기 실행 체인 188) —
 * - 서버가 켜 두면(GET /api/agent-tasks/long-running/options → enabled) 승인·추론 옆에 켜기/끄기 단추가 보인다. 기본 꺼짐.
 *   단추 글자는 "꺼짐/켜짐" 뿐이라 접근성 이름은 이름표와 함께("장시간 실행: 켜짐") 읽힌다.
 *   켜면 한 줄 안내에 서버가 준 최대 토큰·시간·구간이 실린다(웹에 숫자를 박지 않는다).
 * - 켜고 보내면 작업 생성 본문에 longRunning: {} 만 실린다(예산 숫자 없음) — 일반 JSON·multipart payload·청크 업로드 뒤 JSON 세 경로 모두.
 * - 작업 하나를 보내면 꺼진다. 다음 작업에는 실리지 않는다.
 * - 서버가 꺼 두었거나(enabled:false) 경로가 없는 옛 서버(404)면 토글을 숨기고, store 에 켜짐이 남아 있어도 보내지 않는다.
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { act } from 'react';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';
import { withComposer, history, type Harness } from './composer-socket-harness';
import { fail, ok, type Routes } from './install-harness';

const TASK_ID = '00000000-0000-4000-8000-000000000188';
const OPTIONS = 'GET /api/agent-tasks/long-running/options';
const DEFAULTS = { maxDurationMs: 6 * 3_600_000, maxTotalTokens: 3_000_000, maxSegments: 9 };
const created: Routes = {
  'POST /api/agent-tasks': () => ok({ task: { id: TASK_ID, status: 'pending' } }),
  [`POST /api/agent-tasks/${TASK_ID}/execute`]: () => ok({ taskId: TASK_ID, queued: false }),
};
const serverOn: Routes = { ...created, [OPTIONS]: () => ok({ enabled: true, defaults: DEFAULTS }) };
const T = ko.composer.longRunning;

const doc = (h: Harness) => h.view.window.document;
const panel = (h: Harness) => doc(h).querySelector<HTMLElement>('[role="dialog"]');
/** aria-labelledby 가 가리키는 요소들의 글자를 이어 붙인 이름(접근성 이름 계산의 aria-labelledby 단계) */
const labelledName = (h: Harness, el: Element) =>
  (el.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean).map((id) => doc(h).getElementById(id)?.textContent?.trim() ?? '').join(' ');
const longGroup = (h: Harness) =>
  [...(panel(h)?.querySelectorAll<HTMLElement>('[role="group"][aria-labelledby]') ?? [])].find((g) => labelledName(h, g) === T.label) ?? null;
const longButton = (h: Harness) => longGroup(h)?.querySelector<HTMLButtonElement>('button') ?? null;
const creates = (h: Harness) => h.view.calls.filter((c) => c.method === 'POST' && c.path === '/api/agent-tasks');

/** 로그인 · 에이전트 모드 켬 → 모드 메뉴를 연다(에이전트 하위 행이 보인다) */
async function openAgentMenu(h: Harness) {
  await act(async () => h.ws().open());
  await act(async () => {
    useAppStore.setState({
      authResolved: true,
      auth: { currentUser: { id: 'u1', email: 'name@example.com', name: 'me', role: 'user' }, isGuestMode: false },
      agentTaskMode: true,
    });
  });
  await h.view.click(doc(h).querySelector<HTMLButtonElement>(`button[aria-label="${ko.composer.modeSelect}"]`)!);
  await h.view.until(() => !!panel(h)?.querySelector(`[role="group"][aria-label="${ko.composer.approvalMode.label}"]`), '에이전트 하위 행이 보인다');
  await h.view.settle(20);
}

async function sendTask(h: Harness, text: string) {
  await h.type(text);
  await h.send();
  await h.view.until(() => h.view.calls.some((c) => c.path === `/api/agent-tasks/${TASK_ID}/execute`), '작업을 만들고 실행한다');
}

function reset() {
  useAppStore.setState({ agentLongRunning: false, agentApprovalMode: 'all', agentThinkingLevel: 'off', agentLocalExecutor: false });
}

test('서버가 켜 두면 토글이 보이고, 켜고 보내면 longRunning: {} 만 실은 뒤 꺼진다 (일반 JSON)', async () => {
  reset();
  await withComposer(async (h) => {
    await openAgentMenu(h);
    await h.view.until(() => !!longButton(h), '장시간 실행 토글이 보인다');
    const btn = longButton(h)!;
    assert.equal(btn.getAttribute('aria-pressed'), 'false', '기본 꺼짐');
    assert.equal(btn.textContent, T.off);
    assert.equal(labelledName(h, btn), `${T.label} ${T.off}`, '단추 이름은 이름표와 함께 읽힌다("장시간 실행: 꺼짐")');
    assert.equal(useAppStore.getState().agentLongRunning, false);
    assert.equal(panel(h)!.textContent?.includes('3,000,000'), false, '꺼져 있으면 안내 없음');

    await h.view.click(btn);
    assert.equal(useAppStore.getState().agentLongRunning, true);
    assert.equal(longButton(h)!.getAttribute('aria-pressed'), 'true');
    assert.equal(longButton(h)!.textContent, T.on);
    assert.equal(labelledName(h, longButton(h)!), `${T.label} ${T.on}`);
    const hint = doc(h).getElementById(longButton(h)!.getAttribute('aria-describedby')!);
    assert.ok(hint, '켜면 안내가 단추에 연결된다');
    assert.match(hint!.textContent!, /최대 3,000,000 토큰 · 6시간 · 9구간까지/, '서버가 준 숫자');

    await sendTask(h, '긴 조사 작업');
    assert.deepEqual(creates(h)[0].body, { goal: '긴 조사 작업', longRunning: {} }, '예산 숫자 없이 {} 만');
    assert.equal(useAppStore.getState().agentLongRunning, false, '보내면 꺼진다');
    assert.equal(useAppStore.getState().agentApprovalMode, 'all', '다른 에이전트 옵션은 그대로');
    assert.ok(history().some((m) => m.taskId === TASK_ID && m.agentTask), '작업 카드');
  }, serverOn);
});

test('꺼 둔 채 보내면 longRunning 을 싣지 않는다', async () => {
  reset();
  await withComposer(async (h) => {
    await openAgentMenu(h);
    await h.view.until(() => !!longButton(h), '장시간 실행 토글이 보인다');
    await sendTask(h, '짧은 작업');
    assert.deepEqual(creates(h)[0].body, { goal: '짧은 작업' });
  }, serverOn);
});

test('multipart 경로(바이너리 첨부) — payload JSON 에 longRunning: {} 가 실린다', async () => {
  reset();
  const originalFormData = globalThis.FormData;
  let payload: Record<string, unknown> | null = null;
  try {
    await withComposer(async (h) => {
      const inner = globalThis.fetch;
      globalThis.fetch = async (input, init) => {
        const body = init?.body as FormData | undefined;
        if (body && typeof body.get === 'function') payload = JSON.parse(String(body.get('payload')));
        return inner(input, init);
      };
      await openAgentMenu(h);
      await h.view.until(() => !!longButton(h), '장시간 실행 토글이 보인다');
      await h.view.click(longButton(h)!);
      await h.attach(h.file('표.xlsx', 'PK', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'));
      await sendTask(h, '첨부 표 정리');
      assert.ok(payload, 'multipart 로 보냈다');
      assert.deepEqual(payload!.longRunning, {});
      assert.equal(payload!.goal, '첨부 표 정리');
      assert.equal(useAppStore.getState().agentLongRunning, false, '보내면 꺼진다');
    }, serverOn, { beforeRender: (w) => { globalThis.FormData = w.FormData as unknown as typeof FormData; } });
  } finally {
    globalThis.FormData = originalFormData;
  }
});

test('multipart 경로 — 서버가 글 없이 실패하면 상태와 함께 화면 언어로 알린다', async () => {
  reset();
  const originalFormData = globalThis.FormData;
  try {
    await withComposer(async (h) => {
      const inner = globalThis.fetch;
      globalThis.fetch = async (input, init) => (typeof (init?.body as FormData | undefined)?.get === 'function' ? new Response('<html>', { status: 502 }) : inner(input, init));
      await openAgentMenu(h);
      await h.attach(h.file('표.xlsx', 'PK', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet'));
      await h.type('첨부 표 정리');
      await h.send();
      const shown = ko.serverErrors.codes.REQUEST_FAILED.split('{status}')[0] + '502';
      await h.view.until(() => history().some((m) => m.content.includes(shown)), '실패한 까닭이 대화에 남는다');
    }, serverOn, { beforeRender: (w) => { globalThis.FormData = w.FormData as unknown as typeof FormData; } });
  } finally {
    globalThis.FormData = originalFormData;
  }
});

test('청크 업로드 경로(큰 첨부) — 업로드 뒤 작업 생성 JSON 에 longRunning: {} 가 실린다', async () => {
  reset();
  await withComposer(async (h) => {
    await openAgentMenu(h);
    await h.view.until(() => !!longButton(h), '장시간 실행 토글이 보인다');
    await h.view.click(longButton(h)!);
    const big = h.file('큰표.xlsx', 'PK', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    Object.defineProperty(big, 'size', { value: 61 * 1024 * 1024 }); // 청크 임계(60MB)를 넘는 것처럼
    await h.attach(big);
    await sendTask(h, '큰 표 정리');
    assert.ok(h.view.calls.some((c) => c.path === '/api/agent-task-uploads/up-188/complete'), '청크 업로드를 마쳤다');
    const body = creates(h)[0].body!;
    assert.deepEqual(body.longRunning, {});
    assert.deepEqual((body.files as { uploadId?: string }[]).map((f) => f.uploadId), ['up-188']);
    assert.equal(useAppStore.getState().agentLongRunning, false);
  }, { ...serverOn, 'POST /api/agent-task-uploads': () => ok({ uploadId: 'up-188' }) });
});

for (const [name, route] of [
  ['서버가 꺼 두면(enabled:false)', () => ok({ enabled: false })],
  ['경로가 없는 옛 서버(404)면', () => fail(404, 'NOT_FOUND', 'x')],
] as const) {
  test(`${name} 토글을 숨기고, store 에 켜짐이 남아 있어도 보내지 않는다`, async () => {
    reset();
    await withComposer(async (h) => {
      await openAgentMenu(h);
      await h.view.settle(50);
      assert.ok(h.view.calls.some((c) => c.method === 'GET' && c.path === '/api/agent-tasks/long-running/options'), '서버에 물었다');
      assert.ok(longGroup(h) === null, '토글 없음');
      assert.equal(panel(h)!.textContent?.includes(T.label), false);
      await act(async () => useAppStore.setState({ agentLongRunning: true }));
      await sendTask(h, '작업');
      assert.deepEqual(creates(h)[0].body, { goal: '작업' });
    }, { ...created, [OPTIONS]: route });
  });
}

test('에이전트 모드가 꺼져 있으면 서버에 묻지 않는다', async () => {
  reset();
  await withComposer(async (h) => {
    await act(async () => h.ws().open());
    await act(async () => {
      useAppStore.setState({ authResolved: true, auth: { currentUser: { id: 'u1', email: 'name@example.com', name: 'me', role: 'user' }, isGuestMode: false } });
    });
    await h.view.settle(30);
    assert.equal(h.view.calls.some((c) => c.path === '/api/agent-tasks/long-running/options'), false);
  }, serverOn);
});
