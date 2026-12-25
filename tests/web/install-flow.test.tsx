/**
 * 설치 흐름(components/install/install-flow) — 주소 → 확인 → 적용 → 결과. 여기서 그리는 것은 모두 실제 컴포넌트다.
 */
import { ADDRESS, PLAN_ID, PLAN_ID_2, appliedPlan, connection, fail, fastPolling, mcp, mount, ok, readyPlan, skill, type Call, type View } from './install-harness';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { act } from 'react';
import ko from '../../apps/web/messages/ko.json';
import en from '../../apps/web/messages/en.json';
import ja from '../../apps/web/messages/ja.json';
import zh from '../../apps/web/messages/zh.json';
import de from '../../apps/web/messages/de.json';
import { InstallDialog } from '../../apps/web/components/install/install-dialog';
import { InstallFlow } from '../../apps/web/components/install/install-flow';
import { InstallPage } from '../../apps/web/components/install/install-page';
import type { ReadyPlan } from '../../apps/web/lib/install-plan';
import { useAppStore } from '../../apps/web/lib/store';

// 설치 페이지는 로그인한 사용자에게만 흐름을 보인다
useAppStore.setState({ auth: { currentUser: { id: 'u1', email: 'name@example.com', name: '유저', role: 'user' }, isGuestMode: false } });

const m = ko.install;
const PLANS = '/api/install/plans';
const areaOf = (v: View) => v.window.document.querySelector('textarea')!;
const submitOf = (v: View) => v.window.document.querySelector<HTMLButtonElement>('button[type="submit"]')!;
const boxOf = (v: View, name: string) => {
  const label = [...v.window.document.querySelectorAll('label')].find((l) => l.textContent === name)!;
  return v.window.document.getElementById(label.htmlFor) as HTMLInputElement;
};
const field = (v: View, key: string) => {
  const label = [...v.window.document.querySelectorAll('label')].find((l) => l.textContent?.startsWith(key))!;
  return v.window.document.getElementById(label.htmlFor) as HTMLInputElement;
};
const apiCalls = (v: View, method: string, path: string): Call[] => v.calls.filter((c) => c.method === method && c.path === path);
/** 주소를 넣고 Enter */
const check = async (v: View, address = ADDRESS) => {
  await v.type(areaOf(v), address);
  await v.press(areaOf(v), 'Enter');
};

test('주소 → 확인 → 설치 → 연결: 고른 것과 채운 값만 보내고, 연결될 때까지 상태를 다시 읽는다', async () => {
  const restore = fastPolling(50);
  let reads = 0;
  const applied: string[] = [];
  const v = await mount(<InstallFlow onApplied={(p) => applied.push(p.id)} />, {
    [`POST ${PLANS}`]: () => ok({ plan: readyPlan() }),
    [`POST ${PLANS}/${PLAN_ID}/apply`]: () => ok({ plan: appliedPlan([connection({ state: 'connecting', toolCount: undefined })]) }),
    [`GET ${PLANS}/${PLAN_ID}`]: () => ok({ plan: appliedPlan([++reads < 3 ? connection({ state: 'connecting' }) : connection()]) }),
  });
  try {
    assert.equal(submitOf(v).disabled, true, '주소가 비어 있으면 누를 수 없다');
    await check(v, `  ${ADDRESS}\n`);
    assert.deepEqual(apiCalls(v, 'POST', PLANS).map((c) => c.body), [{ address: ADDRESS }]);

    // 확인 — 무엇이 깔리는지(이름·원본·실행 명령)를 보여 준다
    for (const s of ['acme-tools', '1.2.0', ADDRESS, '0123456', 'npx -y search@1.0.0', m.component.runsHere]) assert.ok(v.text().includes(s), s);
    assert.equal(v.byText('button', m.apply.install)!.disabled, true, '필수 값이 비면 설치할 수 없다');
    assert.ok(v.text().includes(m.fillRequired.replace('{keys}', 'API_KEY')));
    assert.equal(field(v, 'API_KEY').type, 'password');
    await v.type(field(v, 'API_KEY'), ' secret ');
    await v.click(v.button(m.apply.install));

    assert.deepEqual(apiCalls(v, 'POST', `${PLANS}/${PLAN_ID}/apply`).map((c) => c.body), [
      { select: ['skill:review', 'mcp:search'], env: { 'mcp:search': { API_KEY: 'secret' } } },
    ]);
    assert.ok(v.text().includes(m.done.install.replace('{name}', 'acme-tools')));
    await v.until(() => v.text().includes(m.connection.state.connected), '연결됨');
    assert.ok(v.text().includes(m.connection.tools.replace('{count}', '3')));
    await v.settle(60);
    assert.equal(reads, 3, '연결되면 더 읽지 않는다');
    assert.deepEqual(applied, [PLAN_ID], '상태를 다시 읽은 것은 설치가 아니다');
    assert.ok(!v.window.document.body.innerHTML.includes('secret'), '입력한 값은 결과에 남지 않는다');
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); restore(); }
});

test('Shift+Enter 와 한글 조합 중의 Enter 는 보내지 않는다', async () => {
  const v = await mount(<InstallFlow />, { [`POST ${PLANS}`]: () => ok({ plan: readyPlan() }) });
  try {
    await v.type(areaOf(v), ADDRESS);
    await v.press(areaOf(v), 'Enter', { shiftKey: true });
    await v.press(areaOf(v), 'Enter', { isComposing: true });
    assert.equal(v.calls.length, 0);
  } finally { await v.cleanup(); }
});

test('막힌 구성요소는 사유와 함께 고를 수 없고, 아무것도 고르지 않으면 설치할 수 없다', async () => {
  const blocked = mcp('danger', { selected: false, blocked: { code: 'CONVENTION_BLOCKED', message: 'curl 로 받은 스크립트를 바로 실행합니다.' } });
  const v = await mount(<InstallFlow target={{ address: ADDRESS }} />, {
    [`POST ${PLANS}`]: () => ok({ plan: readyPlan({ components: [skill('review'), blocked], notices: [{ code: 'SKILLS_TRUNCATED', message: '스킬 40개 중 30개만 보입니다.' }] }) }),
  });
  try {
    assert.equal(boxOf(v, 'danger').disabled, true);
    assert.equal(boxOf(v, 'danger').checked, false);
    assert.ok(v.text().includes('curl 로 받은 스크립트를 바로 실행합니다.'));
    assert.ok(v.text().includes('스킬 40개 중 30개만 보입니다.'));
    assert.equal(submitOf(v).disabled, false);
    await v.click(boxOf(v, 'review'));
    assert.equal(submitOf(v).disabled, true);
    assert.ok(v.text().includes(m.pickOne));
  } finally { await v.cleanup(); }
});

test('한 번에 고를 수 있는 수를 넘으면 설치할 수 없고, 모두 선택은 그 수까지만 고른다', async () => {
  const v = await mount(<InstallFlow target={{ address: ADDRESS }} />, {
    [`POST ${PLANS}`]: () => ok({ plan: readyPlan({ components: ['a', 'b', 'c'].map((n) => skill(n)), maxSelected: { skill: 2, agent: 10, mcp: 10 } }) }),
  });
  try {
    assert.equal(submitOf(v).disabled, true);
    assert.ok(v.text().includes('한 번에 2개까지'));
    await v.click(v.button(m.selectNone));
    await v.click(v.button(m.selectAll));
    assert.deepEqual(['a', 'b', 'c'].map((n) => boxOf(v, n).checked), [true, true, false]);
    assert.equal(submitOf(v).disabled, false);
  } finally { await v.cleanup(); }
});

test('업데이트: 바뀐 점을 보여 주고, 저장된 값은 비워도 되며, 선택을 풀면 제거된다고 알린다', async () => {
  const plan = readyPlan({
    mode: 'update', existing: { extensionId: 'ext1', version: '1.1.0', commit: 'fedcba9876543210fedcba9876543210fedcba98' },
    components: [
      skill('review', { change: 'same' }), skill('extra'), skill('left-out', { selected: false }),
      mcp('search', { change: 'changed', inputs: [{ key: 'API_KEY', sensitive: true, required: true, satisfied: true }] }),
    ],
  });
  const v = await mount(<InstallFlow target={{ extensionId: 'ext1' }} />, {
    [`POST ${PLANS}`]: () => ok({ plan }),
    [`POST ${PLANS}/${PLAN_ID}/apply`]: () => {
      const applied = appliedPlan([connection()]);
      return ok({ plan: { ...applied, result: { ...applied.result, mode: 'update', removed: [{ kind: 'skill', name: 'review' }], skills: [{ id: 's2', name: 'extra', change: 'new' }] } } });
    },
  });
  try {
    assert.deepEqual(apiCalls(v, 'POST', PLANS).map((c) => c.body), [{ extensionId: 'ext1' }]);
    for (const s of ['fedcba9 → 0123456', ...Object.values(m.component.change)]) assert.ok(v.text().includes(s), s);
    const row = (name: string) => boxOf(v, name).closest('li')!.textContent!;
    assert.ok(row('extra').includes(m.component.change.new) && row('left-out').includes(m.component.change.absent), '전에 뺀 것은 새로 생긴 것이 아니다');
    assert.equal(field(v, 'API_KEY').placeholder, m.inputs.saved);
    assert.equal(v.byText('button', m.apply.update)!.disabled, false, '저장된 값이 있으면 비워도 된다');
    await v.click(boxOf(v, 'review'));
    assert.ok(v.text().includes(m.willRemove.replace('{names}', 'review')));
    await v.click(v.button(m.apply.update));
    assert.deepEqual(apiCalls(v, 'POST', `${PLANS}/${PLAN_ID}/apply`).map((c) => c.body), [{ select: ['skill:extra', 'mcp:search'], env: {} }]);
    assert.ok(v.text().includes(m.removed.replace('{names}', 'review')));
  } finally { await v.cleanup(); }
});

test('같은 판이어도 설치된 내용이 원본과 다르면 최신이라고 하지 않는다', async () => {
  const note = async (components: ReadyPlan['components']) => {
    const v = await mount(<InstallFlow plan={readyPlan({ mode: 'current', components })} />);
    try { return [m.mode.current, m.mode.differs, m.currentNote, m.currentChangedNote].filter((s) => v.text().includes(s)); } finally { await v.cleanup(); }
  };
  assert.deepEqual(await note([skill('a', { change: 'same' }), skill('left', { change: 'changed', selected: false })]), [m.mode.current, m.currentNote]);
  assert.deepEqual(await note([skill('a', { change: 'same' }), skill('b', { change: 'changed' })]), [m.mode.differs, m.currentChangedNote]);
});

test('설치할 것이 여럿이면 고른다 — 경로가 있으면 경로로, 없으면 이름으로 다시 부른다', async () => {
  const v = await mount(<InstallFlow target={{ catalogId: 'c1' }} />, {
    [`POST ${PLANS}`]: (call) => (call.body?.path || call.body?.choice
      ? ok({ plan: readyPlan() })
      : ok({ choices: { name: 'acme', choices: [{ name: 'alpha', description: '첫째' }, { name: 'beta', path: 'plugins/beta' }] } })),
  });
  try {
    assert.ok(v.text().includes('첫째'));
    await v.click(v.window.document.querySelectorAll('ul button')[1]);
    assert.deepEqual(apiCalls(v, 'POST', PLANS).map((c) => c.body), [{ catalogId: 'c1' }, { catalogId: 'c1', path: 'plugins/beta' }]);
    assert.ok(v.text().includes('acme-tools'));
  } finally { await v.cleanup(); }

  const w = await mount(<InstallFlow target={{ catalogId: 'c1' }} />, {
    [`POST ${PLANS}`]: (call) => (call.body?.choice ? ok({ plan: readyPlan() }) : ok({ choices: { name: 'acme', choices: [{ name: 'alpha' }, { name: 'beta' }] } })),
  });
  try {
    await w.click(w.window.document.querySelectorAll('ul button')[0]);
    assert.deepEqual(apiCalls(w, 'POST', PLANS)[1].body, { catalogId: 'c1', choice: 'alpha' });
  } finally { await w.cleanup(); }
});

test('확인한 뒤 설치 상태가 바뀌었으면 다시 확인한다 — 새 계획으로 넘어간다', async () => {
  let made = 0;
  const v = await mount(<InstallFlow />, {
    [`POST ${PLANS}`]: () => ok({ plan: readyPlan(++made === 1 ? { components: [skill('old')] } : { id: PLAN_ID_2, components: [skill('fresh')] }) }),
    [`POST ${PLANS}/${PLAN_ID}/apply`]: () => fail(409, 'INSTALL_PLAN_STALE', '그새 바뀌었습니다.'),
    [`POST ${PLANS}/${PLAN_ID_2}/apply`]: () => ok({ plan: appliedPlan([]) }),
  });
  try {
    await check(v);
    await v.click(v.button(m.apply.install));
    assert.ok(v.text().includes('그새 바뀌었습니다.'));
    await v.click(v.button(m.replan));
    assert.deepEqual(apiCalls(v, 'POST', PLANS).map((c) => c.body), [{ address: ADDRESS }, { address: ADDRESS }]);
    assert.ok(!v.text().includes('old'));
    await v.click(v.button(m.apply.install));
    assert.deepEqual(apiCalls(v, 'POST', `${PLANS}/${PLAN_ID_2}/apply`)[0].body, { select: ['skill:fresh'], env: {} });
  } finally { await v.cleanup(); }
});

test('다른 창에서 이미 설치했으면 그 결과를 보여 준다', async () => {
  for (const applied of [true, false]) {
    let reads = 0;
    const v = await mount(<InstallFlow planId={PLAN_ID} />, {
      [`GET ${PLANS}/${PLAN_ID}`]: () => ok({ plan: reads++ > 0 && applied ? appliedPlan([]) : readyPlan({ components: [skill('review')] }) }),
      [`POST ${PLANS}/${PLAN_ID}/apply`]: () => fail(409, 'INSTALL_PLAN_APPLIED', '이미 적용했습니다.'),
    });
    try {
      await v.click(v.button(m.apply.install));
      // 다시 읽어도 적용된 것이 아니면 조용히 넘어가지 않고 사유를 보인다
      assert.equal(v.text().includes(m.done.install.replace('{name}', 'acme-tools')), applied);
      assert.equal(v.text().includes('이미 적용했습니다.'), !applied);
    } finally { await v.cleanup(); }
  }
});

test('서버가 빈 필수 칸을 되돌려 주면 그 칸을 표시한다', async () => {
  const v = await mount(<InstallFlow target={{ address: ADDRESS }} />, {
    [`POST ${PLANS}`]: () => ok({ plan: readyPlan({ components: [mcp('search', { inputs: [{ key: 'REGION', sensitive: false, required: false, satisfied: false }] })] }) }),
    [`POST ${PLANS}/${PLAN_ID}/apply`]: () => fail(422, 'REQUIRED_INPUT_MISSING', '값이 필요합니다.', { missing: [{ componentId: 'mcp:search', key: 'REGION' }] }),
  });
  try {
    await v.click(v.button(m.apply.install));
    assert.ok(v.text().includes('값이 필요합니다.'));
    assert.equal(field(v, 'REGION').getAttribute('aria-invalid'), 'true');
    assert.equal(field(v, 'REGION').type, 'text');
    assert.equal(field(v, 'REGION').closest('details')!.open, true, '접힌 칸이면 펼친다');
    assert.ok(v.byText('button', m.replan) === undefined, '다시 만들 일이 아니다');
  } finally { await v.cleanup(); }
});

test('선택 값은 접어 두고, 채우면 보낸다', async () => {
  const inputs = [
    { key: 'API_KEY', title: 'API_KEY', sensitive: true, required: true, satisfied: false },
    ...['A', 'B', 'C'].map((key) => ({ key: `OPT_${key}`, sensitive: false, required: false, satisfied: false })),
  ];
  const v = await mount(<InstallFlow target={{ address: ADDRESS }} />, {
    [`POST ${PLANS}`]: () => ok({ plan: readyPlan({ components: [mcp('search', { inputs })] }) }),
    [`POST ${PLANS}/${PLAN_ID}/apply`]: () => ok({ plan: appliedPlan([connection()]) }),
  });
  try {
    const details = v.window.document.querySelector('details')!;
    assert.equal(details.open, false);
    assert.equal(details.querySelector('summary')!.textContent, m.inputs.optionalCount.replace('{count}', '3'));
    assert.ok(!details.contains(field(v, 'API_KEY')), '필수 칸은 펼쳐져 있다');
    assert.equal(field(v, 'API_KEY').labels![0].textContent, `API_KEY${m.inputs.required}`, '이름이 키와 같으면 한 번만 적는다');
    assert.ok(details.contains(field(v, 'OPT_B')));
    await v.type(field(v, 'API_KEY'), 'k');
    await v.type(field(v, 'OPT_B'), 'b');
    await v.click(v.button(m.apply.install));
    assert.deepEqual(apiCalls(v, 'POST', `${PLANS}/${PLAN_ID}/apply`)[0].body, { select: ['mcp:search'], env: { 'mcp:search': { API_KEY: 'k', OPT_B: 'b' } } });
  } finally { await v.cleanup(); }
});

test('비공개일 수 있는 오류면 토큰 칸이 열리고, 토큰은 그 요청에만 실린다', async () => {
  const v = await mount(<InstallFlow />, {
    [`POST ${PLANS}`]: (call) => (call.body?.accessToken ? ok({ plan: readyPlan() }) : fail(404, 'REPO_NOT_FOUND', '저장소를 찾지 못했습니다.')),
  });
  try {
    assert.ok(v.window.document.querySelector('input[type="password"]') === null);
    await check(v);
    assert.ok(v.text().includes('저장소를 찾지 못했습니다.'));
    assert.equal(areaOf(v).value, ADDRESS, '주소는 그대로 남아 있다');
    const token = v.window.document.querySelector<HTMLInputElement>('input[type="password"]')!;
    await v.type(token, 'ghp_x');
    await v.click(v.button(m.address.submit));
    assert.deepEqual(apiCalls(v, 'POST', PLANS).map((c) => c.body), [{ address: ADDRESS }, { address: ADDRESS, accessToken: 'ghp_x' }]);
    assert.ok(v.text().includes('acme-tools'));
  } finally { await v.cleanup(); }
});

test('주소를 못 알아보면 서버 문구를 보이고, 영어 화면에서는 아는 코드를 번역한다', async () => {
  const routes = { [`POST ${PLANS}`]: () => fail(400, 'DIRECTORY_PAGE', '소개 페이지 주소입니다(서버).') };
  const v = await mount(<InstallFlow target={{ address: ADDRESS }} />, routes);
  try { assert.ok(v.text().includes('소개 페이지 주소입니다(서버).')); } finally { await v.cleanup(); }
  const w = await mount(<InstallFlow target={{ address: ADDRESS }} />, routes, { locale: 'en', messages: en });
  try {
    assert.ok(w.text().includes(en.install.codes.DIRECTORY_PAGE));
    assert.ok(!w.text().includes('서버'));
  } finally { await w.cleanup(); }
  // 네트워크 실패 — 원문(영어) 대신 일반 문구
  const x = await mount(<InstallFlow target={{ address: ADDRESS }} />, { [`POST ${PLANS}`]: () => { throw new TypeError('Failed to fetch'); } });
  try {
    assert.ok(x.text().includes(m.requestFailed));
    assert.ok(!x.text().includes('Failed to fetch'));
  } finally { await x.cleanup(); }
  // 앞단 프록시의 오류 화면(HTML) — 서버의 답이 아니므로 화면 언어의 일반 문구
  const page = () => new Response('<html><body>502 Bad Gateway</body></html>', { status: 502, headers: { 'content-type': 'text/html' } });
  for (const [locale, messages] of [['ko', ko], ['en', en]] as const) {
    const p = await mount(<InstallFlow target={{ address: ADDRESS }} />, { [`POST ${PLANS}`]: page }, { locale, messages });
    try {
      assert.equal(p.window.document.querySelector('[role="alert"] p')?.textContent, messages.install.requestFailed);
    } finally { await p.cleanup(); }
  }
});

test('실패 사유는 문장일 때만 서버 문구를 쓴다 — 원본 조회가 남긴 조각은 번역된 안내로 바꾼다', async () => {
  const cases: [string, string, string][] = [
    ['OCI_AUTH_FAILED', '토큰 교환 403', m.codes.OCI_AUTH_FAILED],
    ['UPSTREAM_FETCH_FAIL', '500 /repos/acme/tools', m.codes.UPSTREAM_FETCH_FAIL],
    ['GITHUB_RATE_LIMITED', 'GitHub 조회 한도를 넘었습니다. 약 37분 뒤에 다시 시도하거나 접근 토큰을 넣어 주세요.', '약 37분 뒤에 다시 시도하거나'],
    // 문구 앞의 코드는 보이지 않는다
    ['EXTENSION_SOURCE_BLOCKED', 'EXTENSION_SOURCE_BLOCKED: 허용 목록에 없는 원본입니다 (원본 github.com/acme, 전역 정책)', '허용 목록에 없는 원본입니다 (원본 github.com/acme, 전역 정책)'],
    // 모르는 코드는 조각이라도 사유를 보인다
    ['NEVER_HEARD', '알 수 없는 조각', '알 수 없는 조각'],
  ];
  for (const [code, message, shownText] of cases) {
    const routes = { [`POST ${PLANS}`]: () => fail(400, code, message) };
    const v = await mount(<InstallFlow target={{ address: ADDRESS }} />, routes);
    try {
      const alert = v.window.document.querySelector('[role="alert"]')?.textContent ?? '';
      assert.ok(alert.includes(shownText), `${code}: ${alert}`);
      assert.ok(!alert.includes(code), alert);
    } finally { await v.cleanup(); }
  }
});

test('취소하면 이 화면이 만든 계획만 버린다', async () => {
  let closed = 0;
  const routes = { [`POST ${PLANS}`]: () => ok({ plan: readyPlan() }), [`GET ${PLANS}/${PLAN_ID}`]: () => ok({ plan: readyPlan() }) };
  const v = await mount(<InstallFlow target={{ address: ADDRESS }} onClose={() => closed++} />, routes);
  try {
    await v.click(v.button(m.cancel));
    assert.equal(apiCalls(v, 'DELETE', `${PLANS}/${PLAN_ID}`).length, 1);
    assert.equal(closed, 1);
  } finally { await v.cleanup(); }
  const w = await mount(<InstallFlow planId={PLAN_ID} onClose={() => closed++} />, routes);
  try {
    await w.click(w.button(m.cancel));
    assert.equal(apiCalls(w, 'DELETE', `${PLANS}/${PLAN_ID}`).length, 0, '채팅이 만든 계획은 남긴다');
    assert.equal(closed, 2);
  } finally { await w.cleanup(); }
});

test('본문 보기 — 설치하기 전에 스킬 내용과 딸린 파일을 읽는다', async () => {
  const v = await mount(<InstallFlow target={{ address: ADDRESS }} />, {
    [`POST ${PLANS}`]: () => ok({ plan: readyPlan({ components: [skill('review', { assets: ['a.md'] })] }) }),
    [`GET ${PLANS}/${PLAN_ID}/component`]: (call) => {
      assert.equal(call.path, `${PLANS}/${PLAN_ID}/component?componentId=skill%3Areview`);
      return ok({ component: { id: 'skill:review', kind: 'skill', name: 'review', content: '# 검토 <img src=x>', assets: [{ relPath: 'a.md', content: '딸린 내용' }] } });
    },
  });
  try {
    await v.click(v.button(m.component.showContent));
    assert.ok(v.text().includes('# 검토 <img src=x>'), '글자 그대로 보인다');
    assert.ok(v.window.document.querySelector('img') === null);
    assert.ok(v.text().includes('딸린 내용'));
    await v.click(v.button(m.component.hideContent));
    assert.ok(!v.text().includes('딸린 내용'));
  } finally { await v.cleanup(); }
});

test('로그인이 필요하면 로그인 주소로 보내고, 실패하면 사유와 다시 연결을 보인다', async () => {
  const v = await mount(<InstallFlow planId={PLAN_ID} />, {
    [`GET ${PLANS}/${PLAN_ID}`]: () => ok({
      plan: appliedPlan([
        connection({ id: 'a', name: 'notion', state: 'needs_sign_in', toolCount: undefined, signInPath: '/api/mcp/servers/a/oauth/start' }),
        connection({ id: 'b', name: 'broken', state: 'failed', toolCount: undefined, error: '패키지를 찾지 못했습니다.' }),
      ]),
    }),
    // 같은 문서의 해시 이동 — JSDOM 이 실제로 옮겨 주는 유일한 이동이라 호출을 확인할 수 있다
    'POST /api/mcp/servers/a/oauth/start': () => ok({ authorized: false, authorizationUrl: 'http://localhost/#sign-in' }),
    [`POST ${PLANS}/${PLAN_ID}/reconnect`]: () => ok({ plan: appliedPlan([connection({ id: 'a', name: 'notion' }), connection({ id: 'b', name: 'broken' })]) }),
  });
  try {
    assert.ok(v.text().includes('패키지를 찾지 못했습니다.'));
    await v.click(v.button(m.connection.signIn));
    assert.equal(apiCalls(v, 'POST', '/api/mcp/servers/a/oauth/start').length, 1);
    assert.equal(v.window.location.hash, '#sign-in');
    await v.click(v.button(m.connection.reconnect));
    assert.equal(apiCalls(v, 'POST', `${PLANS}/${PLAN_ID}/reconnect`).length, 1);
    assert.ok(!v.text().includes('패키지를 찾지 못했습니다.'));
    assert.ok(v.byText('button', m.connection.reconnect) === undefined);
  } finally { await v.cleanup(); }
});

test('연결하지 못한 사유는 화면 언어로 보이고, 서버가 남긴 원문을 덧붙인다', async () => {
  const cases: [Partial<Parameters<typeof connection>[0]>, (c: typeof en.install.connection) => string[]][] = [
    [{ errorCode: 'unreachable', error: 'fetch failed' }, (c) => [c.reason.unreachable, 'fetch failed']],
    // 분류하지 못한 것은 원문만
    [{ errorCode: 'unknown', error: 'MCP error -32000' }, () => ['MCP error -32000']],
    [{ errorCode: 'unknown', error: '' }, (c) => [c.failedUnknown]],
    [{ errorCode: 'timeout' }, (c) => [c.reason.timeout]],
    // 이 화면이 모르는 사유
    [{ errorCode: 'never_heard', error: 'boom' }, () => ['boom']],
  ];
  for (const [over, expected] of cases) {
    for (const [locale, messages] of [['ko', ko], ['en', en]] as const) {
      const plan = appliedPlan([connection({ id: 'a', name: 'docs', state: 'failed', toolCount: undefined, ...over })]);
      const v = await mount(<InstallFlow planId={PLAN_ID} />, { [`GET ${PLANS}/${PLAN_ID}`]: () => ok({ plan }) }, { locale, messages });
      try {
        const shown = [...v.window.document.querySelectorAll('li p')].map((p) => p.textContent);
        assert.deepEqual(shown, expected(messages.install.connection));
        assert.deepEqual(v.intlErrors, []);
      } finally { await v.cleanup(); }
    }
  }
});

test('로그인을 시작하지 못하면 화면 언어로 사유를 보인다', async () => {
  const routes = {
    [`GET ${PLANS}/${PLAN_ID}`]: () => ok({ plan: appliedPlan([connection({ id: 'a', name: 'docs', state: 'needs_sign_in', toolCount: undefined, signInPath: '/api/mcp/servers/a/oauth/start' })]) }),
    'POST /api/mcp/servers/a/oauth/start': () => fail(424, 'MCP_SIGN_IN_UNSUPPORTED', '이 서버는 브라우저 로그인을 받지 않습니다.'),
  };
  for (const [locale, messages] of [['ko', ko], ['en', en]] as const) {
    const v = await mount(<InstallFlow planId={PLAN_ID} />, routes, { locale, messages });
    try {
      await v.click(v.button(messages.install.connection.signIn));
      const alert = v.window.document.querySelector('[role="alert"]')?.textContent ?? '';
      assert.ok(alert.includes(locale === 'ko' ? '이 서버는 브라우저 로그인을 받지 않습니다.' : en.install.codes.MCP_SIGN_IN_UNSUPPORTED), alert);
      assert.equal(v.navigations(), 0);
    } finally { await v.cleanup(); }
  }
});

test('꺼 둔 서버는 켜는 화면을 알리고, 다시 연결을 권하지 않는다', async () => {
  const v = await mount(<InstallFlow plan={appliedPlan([connection({ state: 'disabled', toolCount: undefined, managePath: '/settings?tab=connectors' })])} />);
  try {
    assert.ok(v.text().includes(m.connection.disabledHint));
    assert.equal(v.byText<HTMLAnchorElement>('a', m.connection.manage)?.getAttribute('href'), '/settings?tab=connectors');
    assert.ok(v.byText('button', m.connection.reconnect) === undefined);
    assert.ok(!v.text().includes(m.connection.offHint));
  } finally { await v.cleanup(); }
});

test('오래 걸리면 조회를 멈추고, 다시 확인하면 이어서 읽는다', async () => {
  const restore = fastPolling(3);
  let reads = 0;
  const v = await mount(<InstallFlow plan={appliedPlan([connection({ state: 'connecting' })])} />, {
    [`GET ${PLANS}/${PLAN_ID}`]: () => { reads++; return ok({ plan: appliedPlan([connection({ state: reads > 3 ? 'connected' : 'connecting' })]) }); },
  });
  try {
    await v.until(() => v.text().includes(m.connection.stalled), '멈춤');
    await v.settle(60);
    assert.equal(reads, 3);
    await v.click(v.button(m.connection.checkAgain));
    await v.until(() => v.text().includes(m.connection.state.connected), '연결됨');
    assert.equal(reads, 4);
  } finally { await v.cleanup(); restore(); }
});

test('계획을 못 읽으면 다시 시도한다 — 만료·없음이면 다시 시도할 것이 없다', async () => {
  let reads = 0;
  const v = await mount(<InstallFlow planId={PLAN_ID} />, { [`GET ${PLANS}/${PLAN_ID}`]: () => (reads++ === 0 ? fail(500, 'X', '잠깐 오류') : ok({ plan: readyPlan() })) });
  try {
    assert.ok(v.text().includes('잠깐 오류'));
    await v.click(v.button(m.retry));
    assert.ok(v.text().includes('acme-tools'));
  } finally { await v.cleanup(); }
  for (const [status, code] of [[410, 'INSTALL_PLAN_EXPIRED'], [404, 'INSTALL_PLAN_NOT_FOUND']] as const) {
    const w = await mount(<InstallFlow planId={PLAN_ID} />, { [`GET ${PLANS}/${PLAN_ID}`]: () => fail(status, code, '없음') });
    try { assert.ok(w.byText('button', m.retry) === undefined); } finally { await w.cleanup(); }
  }
});

test('만료된 계획을 열면 사유를 보이고 처음으로 돌아갈 수 있다', async () => {
  const v = await mount(<InstallPage planId={PLAN_ID} />, { [`GET ${PLANS}/${PLAN_ID}`]: () => fail(410, 'INSTALL_PLAN_EXPIRED', '만료됐습니다.') }, { url: `http://localhost/install/${PLAN_ID}` });
  try {
    assert.ok(v.text().includes('만료됐습니다.'));
    await v.click(v.button(m.startOver));
    assert.ok(areaOf(v));
    assert.equal(v.window.location.pathname, '/install');
  } finally { await v.cleanup(); }
});

test('설치 페이지: 로그인 확인이 끝나기 전에는 로그인하라고 하지 않는다', async () => {
  const before = useAppStore.getState().auth;
  useAppStore.setState({ auth: { currentUser: null, isGuestMode: true } });
  const v = await mount(<InstallPage initialAddress={ADDRESS} />, {}, { authResolved: false });
  try {
    assert.equal(areaOf(v).value, ADDRESS);
    assert.ok(!v.text().includes(m.signInFirst));
    await act(async () => { useAppStore.getState().setAuthResolved(true); });
    assert.ok(v.text().includes(m.signInFirst));
  } finally { await v.cleanup(); useAppStore.setState({ auth: before }); }
});

test('설치 페이지: 계획이 만들어지면 주소창이 그 계획을 가리키고, 주소는 채우기만 한다', async () => {
  const v = await mount(<InstallPage initialAddress={ADDRESS} />, {
    [`POST ${PLANS}`]: () => ok({ plan: readyPlan({ components: [skill('review')] }) }),
    [`POST ${PLANS}/${PLAN_ID}/apply`]: () => ok({ plan: appliedPlan([]) }),
  }, { url: 'http://localhost/install' });
  try {
    assert.equal(areaOf(v).value, ADDRESS);
    assert.equal(v.calls.length, 0, '저절로 시작하지 않는다');
    await v.click(v.button(m.address.submit));
    assert.equal(v.window.location.pathname, `/install/${PLAN_ID}`);
    await v.click(v.button(m.apply.install));
    await v.click(v.button(m.another));
    assert.equal(v.window.location.pathname, '/install');
    assert.equal(areaOf(v).value, '');
  } finally { await v.cleanup(); }
});

test('처음으로 돌아간 뒤 늦게 온 응답은 화면을 바꾸지 않는다', async () => {
  let release!: (r: Response) => void;
  const v = await mount(<InstallPage planId={PLAN_ID} />, {
    [`GET ${PLANS}/${PLAN_ID}`]: () => fail(500, 'X', '오류'),
    [`POST ${PLANS}`]: () => new Promise<Response>((r) => { release = r; }),
  }, { url: `http://localhost/install/${PLAN_ID}` });
  try {
    await v.click(v.button(m.startOver));
    await check(v);
    assert.equal(areaOf(v).readOnly, true, '확인하는 동안 초점을 잃지 않는다');
    await v.rerender(<p>다른 화면</p>);
    release(ok({ plan: readyPlan() }));
    await v.settle(20);
    assert.equal(v.text(), '다른 화면');
    assert.equal(v.window.location.pathname, '/install', '떠난 뒤에는 주소창도 바꾸지 않는다');
  } finally { await v.cleanup(); }
});

test('대화상자: 적용하는 동안 닫히지 않고, 단계가 바뀌어도 초점이 안에 남는다', async () => {
  let closed = 0;
  let release!: (r: Response) => void;
  const v = await mount(<InstallDialog open target={{ address: ADDRESS }} onClose={() => closed++} />, {
    [`POST ${PLANS}`]: () => ok({ plan: readyPlan({ components: [skill('review')] }) }),
    [`POST ${PLANS}/${PLAN_ID}/apply`]: () => new Promise<Response>((r) => { release = r; }),
  });
  try {
    const dialog = v.window.document.querySelector<HTMLElement>('[role="dialog"]')!;
    const focused = () => v.window.document.activeElement as HTMLElement;
    assert.ok(dialog.contains(focused()));
    await v.click(v.button(m.apply.install));
    assert.ok(v.text().includes(m.applying));
    assert.ok(dialog.contains(focused()) && !focused().matches(':disabled'), '꺼진 버튼에 초점이 남지 않는다');
    await v.press(focused(), 'Escape');
    assert.equal(closed, 0, '적용 중');
    release(ok({ plan: appliedPlan([]) }));
    await v.until(() => v.text().includes(m.done.install.replace('{name}', 'acme-tools')), '결과');
    assert.ok(dialog.contains(focused()));
    await v.press(focused(), 'Escape');
    assert.equal(closed, 1);
  } finally { await v.cleanup(); }
});

test('대화상자: 열린 채 다른 항목으로 바뀌면 새로 시작한다', async () => {
  const v = await mount(<InstallDialog open target={{ extensionId: 'e1' }} onClose={() => {}} />, {
    [`POST ${PLANS}`]: (call) => ok({ plan: readyPlan({ extension: { name: `ext-${call.body?.extensionId}`, version: '1', description: '' } }) }),
  });
  try {
    assert.ok(v.text().includes('ext-e1'));
    await v.rerender(<InstallDialog open target={{ extensionId: 'e2' }} onClose={() => {}} />);
    assert.ok(v.text().includes('ext-e2') && !v.text().includes('ext-e1'));
  } finally { await v.cleanup(); }
});

test('같은 안내가 많으면 한 줄로 묶고, 내용이 저마다 다르면 펼쳐 본다', async () => {
  const notices = [
    ...['a.xsd', 'b.xsd', 'a.xsd'].map((f) => ({ code: 'ASSET_BINARY_SKIPPED', message: `${f} — 텍스트가 아닌 파일은 보존하지 않습니다` })),
    { code: 'MANIFEST_SYNTHESIZED', message: 'plugin.json 이 없어 마켓플레이스에 적힌 값으로 설치합니다' },
  ];
  const routes = { [`GET ${PLANS}/${PLAN_ID}`]: () => ok({ plan: readyPlan({ notices }) }) };
  const v = await mount(<InstallFlow planId={PLAN_ID} />, routes);
  try {
    const details = v.window.document.querySelector('details')!;
    assert.equal(details.querySelector('summary')!.textContent, `${m.codes.ASSET_BINARY_SKIPPED} (3)`);
    assert.deepEqual([...details.querySelectorAll('li')].map((l) => l.textContent!.slice(0, 5)), ['a.xsd', 'b.xsd'], '같은 줄은 한 번만');
    assert.ok(v.text().includes(notices[3].message), '하나뿐이면 문장 그대로');
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }

  const e = await mount(<InstallFlow planId={PLAN_ID} />, routes, { locale: 'en', messages: en });
  try {
    assert.ok(e.text().includes(`${en.install.codes.ASSET_BINARY_SKIPPED} (3)`));
    assert.ok(e.window.document.querySelector('details') === null, '펼칠 것이 없다');
    assert.ok(!/[가-힣]/.test(e.window.document.querySelector('ul')!.textContent!), '영어 화면에 한국어 안내가 섞이지 않는다');
  } finally { await e.cleanup(); }
});

test('빠지거나 옮기지 않은 MCP 설정: 어느 서버인지 화면 언어로 적는다', async () => {
  const routes = { [`GET ${PLANS}/${PLAN_ID}`]: () => ok({ plan: readyPlan({ notices: [
    { code: 'MCP_ENTRIES_SKIPPED', message: 'old: 연결 방식을 알 수 없습니다; no-cmd: 실행할 명령이 없습니다', detail: 'old, no-cmd' },
    { code: 'MCP_FIELDS_IGNORED', message: 'web: 커스텀 헤더은(는) 옮기지 않습니다', detail: 'web' },
    { code: 'MCP_FIELDS_IGNORED', message: 'api: cwd은(는) 옮기지 않습니다', detail: 'api' },
  ] }) }) };
  const shown = (view: View) => [...view.window.document.querySelectorAll('summary, li span, li li')].map((n) => n.textContent);
  const e = await mount(<InstallFlow planId={PLAN_ID} />, routes, { locale: 'en', messages: en });
  try {
    assert.ok(shown(e).includes('MCP server entries that cannot be used here were left out (old, no-cmd).'));
    assert.ok(shown(e).includes('Some MCP settings are not carried over. (2)'), '묶은 줄에는 이름을 적지 않는다');
    for (const name of ['web', 'api']) assert.ok(shown(e).includes(`Some MCP settings are not carried over (${name}).`));
    assert.deepEqual(e.intlErrors, []);
  } finally { await e.cleanup(); }

  const none = await mount(<InstallFlow planId={PLAN_ID} />, {
    [`GET ${PLANS}/${PLAN_ID}`]: () => ok({ plan: readyPlan({ notices: [{ code: 'MCP_ENTRIES_SKIPPED', message: '이름을 모르는 항목' }] }) }),
  }, { locale: 'en', messages: en });
  try {
    assert.ok(shown(none).includes('MCP server entries that cannot be used here were left out.'), '이름이 없으면 문장만');
    assert.deepEqual(none.intlErrors, []);
  } finally { await none.cleanup(); }
});

test('구성요소의 안내: 한국어 화면은 서버 문구, 다른 언어는 값을 끼운 번역, 모르는 코드는 서버 문구', async () => {
  const routes = { [`GET ${PLANS}/${PLAN_ID}`]: () => ok({ plan: readyPlan({
    components: [skill('review', { notes: [
      { code: 'SKILL_TOOL_LIMITS_NOT_ENFORCED', message: '도구 인자 제한(Bash(git:*))은 적용되지 않습니다', detail: 'Bash(git:*)' },
      { code: 'BRAND_NEW_CODE', message: 'server text' },
    ] })],
  }) }) };
  const row = (v: View) => boxOf(v, 'review').closest('li')!.textContent!;
  const v = await mount(<InstallFlow planId={PLAN_ID} />, routes);
  try {
    assert.ok(row(v).includes('도구 인자 제한(Bash(git:*))은 적용되지 않습니다'));
    assert.ok(row(v).includes('server text'));
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
  const e = await mount(<InstallFlow planId={PLAN_ID} />, routes, { locale: 'en', messages: en });
  try {
    assert.ok(row(e).includes(en.install.codes.SKILL_TOOL_LIMITS_NOT_ENFORCED.replace('{detail}', 'Bash(git:*)')));
    assert.ok(row(e).includes('server text'));
    assert.deepEqual(e.intlErrors, []);
  } finally { await e.cleanup(); }
});

test('화면이 바뀌면 맨 위부터 보인다 — 대화상자 뒤의 화면은 그대로', async () => {
  // 대화상자를 내려 둔 경우와, 대화상자는 그대로이고 뒤 화면만 내려 둔 경우
  for (const scrolled of [400, 0]) {
    const v = await mount(
      <div data-back>
        <InstallDialog open onClose={() => {}} target={{ address: ADDRESS }} />
      </div>,
      {
        [`POST ${PLANS}`]: () => ok({ plan: readyPlan({ components: [skill('a')] }) }),
        [`POST ${PLANS}/${PLAN_ID}/apply`]: () => ok({ plan: appliedPlan([]) }),
      },
    );
    try {
      const panel = v.window.document.querySelector<HTMLElement>('[role="dialog"]')!;
      const back = v.window.document.querySelector<HTMLElement>('[data-back]')!;
      panel.scrollTop = scrolled;
      back.scrollTop = 250;
      await v.click(boxOf(v, 'a'));
      await v.click(boxOf(v, 'a'));
      assert.equal(panel.scrollTop, scrolled, '같은 화면에서는 움직이지 않는다');
      await v.click(v.button(m.apply.install));
      assert.ok(v.text().includes(m.done.install.replace('{name}', 'acme-tools')));
      assert.deepEqual([panel.scrollTop, back.scrollTop], [0, 250]);
    } finally { await v.cleanup(); }
  }
});

test('버전을 적지 않은 원본은 버전을, 버전과 같은 리비전은 리비전을 보이지 않는다', async () => {
  const extension = { name: 'acme-tools', version: '0.0.0', description: '' };
  const v = await mount(<InstallFlow planId={PLAN_ID} />, {
    [`GET ${PLANS}/${PLAN_ID}`]: () => ok({ plan: readyPlan({ extension, components: [skill('a')] }) }),
    [`POST ${PLANS}/${PLAN_ID}/apply`]: () => {
      const applied = appliedPlan([]);
      return ok({ plan: { ...applied, result: { ...applied.result, version: '0.0.0' } } });
    },
  });
  try {
    assert.ok(v.text().includes('0123456'));
    assert.ok(!v.text().includes('0.0.0'));
    await v.click(v.button(m.apply.install));
    assert.ok(!v.text().includes('0.0.0'));
  } finally { await v.cleanup(); }

  const p = await mount(<InstallFlow planId={PLAN_ID} />, {
    [`GET ${PLANS}/${PLAN_ID}`]: () => ok({ plan: readyPlan({ source: { kind: 'package', address: 'npm:x', url: 'npm:x', commit: '1.2.0', path: '' } }) }),
  });
  try {
    assert.ok(p.text().includes('1.2.0'));
    assert.ok(!p.text().includes(m.revision));
  } finally { await p.cleanup(); }
});

test('권한: 선언이 없으면 보이지 않고, 아직 허용되지 않은 권한은 따로 알린다', async () => {
  const routes = (permissions: object) => ({ [`POST ${PLANS}`]: () => ok({ plan: readyPlan({ permissions: permissions as never }) }) });
  const v = await mount(<InstallFlow target={{ address: ADDRESS }} />, routes({ requested: null, blocked: [], state: 'undeclared' }));
  try { assert.ok(!v.text().includes(m.permissions.requested)); } finally { await v.cleanup(); }
  const w = await mount(<InstallFlow target={{ address: ADDRESS }} />, routes({ requested: ['network:internet'], blocked: ['network:internet'], state: 'review_required' }));
  try {
    assert.ok(w.text().includes(m.permissions.requested));
    assert.ok(w.text().includes(m.permissions.blocked.replace('{list}', '').trim()));
    assert.deepEqual(w.intlErrors, []);
  } finally { await w.cleanup(); }
});

// 화면이 조합하는 문구가 5개 언어에 모두 있는지 — 빠진 문구는 next-intl 오류로 잡힌다
for (const [locale, messages] of Object.entries({ ko, en, ja, zh, de })) {
  test(`${locale}: 주소·후보·확인·결과에 빠진 문구가 없다`, async () => {
    const restore = fastPolling(0);
    const everything = readyPlan({
      mode: 'update', existing: { extensionId: 'e', version: '1', commit: 'a'.repeat(40) },
      permissions: { requested: ['network:internet'], blocked: ['network:internet'], state: 'review_required' },
      notices: [{ code: 'MCP_VERSION_PINNED', message: 'x' }, { code: 'BRAND_NEW_CODE', message: '모르는 코드' }],
      components: [
        skill('a', { change: 'changed', assets: ['x.md'], fromCommand: true }), skill('b', { change: 'same' }),
        { id: 'agent:c', kind: 'agent', name: 'c', description: 'd', selected: true, change: 'new', notes: [{ code: 'AGENT_FIELDS_IGNORED', message: 'x', detail: 'model' }], path: 'p', storedName: 'c-2', bytes: 10 },
        mcp('d', { sandboxNetwork: 'none', inputs: [{ key: 'K', sensitive: true, required: true, satisfied: false }, { key: 'L', title: 'T', description: 'D', sensitive: false, required: false, satisfied: true }] }),
        mcp('e', { transport: 'streamable-http', command: null, args: [], url: 'https://mcp.test', blocked: { code: 'PERMISSION_DENIED', message: 'x' }, selected: false }),
      ],
    });
    const flat = appliedPlan(['connected', 'connecting', 'failed', 'needs_sign_in', 'off', 'disabled'].map((state, i) => connection({ id: `s${i}`, name: `s${i}`, state: state as never, signInPath: '/x', managePath: '/y' })));
    const result = { ...flat, result: { ...flat.result, mode: 'update' as const, agents: [{ id: 'x', name: 'x', change: 'same' as const }], removed: [{ kind: 'skill' as const, name: 'gone' }], notices: [{ code: 'ORG_SCOPE_PUBLISHED', message: 'x' }] } };
    const screens = [
      <InstallFlow key="1" onClose={() => {}} />, <InstallFlow key="2" target={{ catalogId: 'choices' }} />,
      <InstallFlow key="3" plan={everything} />, <InstallFlow key="3c" plan={{ ...everything, mode: 'current' }} />, <InstallFlow key="4" plan={result} onClose={() => {}} />,
      <InstallFlow key="5" target={{ catalogId: 'missing' }} onClose={() => {}} />, <InstallPage key="6" />,
      ...(['install', 'current'] as const).map((mode) => <InstallFlow key={mode} plan={readyPlan({ mode })} />),
      ...(['install', 'current'] as const).map((mode) => <InstallFlow key={`r${mode}`} plan={{ ...flat, result: { ...flat.result, mode } }} />),
    ];
    for (const screen of screens) {
      const v = await mount(screen, {
        [`POST ${PLANS}`]: (call) => (call.body?.catalogId === 'choices'
          ? ok({ choices: { name: 'n', choices: Array.from({ length: 9 }, (_, i) => ({ name: `c${i}` })) } })
          : fail(404, 'REPO_NOT_FOUND', 'x')),
      }, { locale, messages });
      try {
        const toggle = v.byText('button', messages.install.address.privateToggle);
        if (toggle) await v.click(toggle);
        for (const b of [...v.window.document.querySelectorAll('input[type="checkbox"]:not(:disabled)')]) await v.click(b);
        assert.deepEqual(v.intlErrors, [], String(screen.key));
        // 번역되지 않은 키(install.x.y)가 그대로 보이지 않는다
        assert.doesNotMatch(v.text(), /install\.[a-z]+/);
      } finally { await v.cleanup(); }
    }
    restore();
  });
}
