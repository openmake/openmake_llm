/**
 * 목록 · 표 · 탭 다듬기(시안 v2 — 감사 묶음 9). 겉모양만 바꾼다 — 보이던 정보 · 기능 · 문구는 그대로.
 * - H5 기록: 쪽 머리 오른쪽 "새 폴더"(md 이상) — 레일의 새 폴더 입력 줄을 연다
 * - H6 기록: 폴더 줄 단추가 레일 폭을 다 쓰고 개수는 오른쪽 끝(본문 글꼴) · 이름 바꾸기 · 지우기는 줄 위에 겹쳐 둔다
 * - H9 기록: 결과 줄 시간은 본문 글꼴
 * - X2 · X3 · X4 확장: "주소로 설치" + 아이콘, 탭 줄 글자 굵기 500, 검색에 돋보기 · 폭 320
 * - ST5 설정: 사용자 지시문 입력은 세 줄
 * - AD3 · AD5 · AD7 관리자: 상태 화면 카드는 링크 글자, 모델 이름은 본문 글꼴, 표 머리 13 · 500 · 역할 글자 · 상태 배지 · 날짜 본문 글꼴
 * - AG4 에이전트: 넓은 폭에서 "실행 기록 N개" 를 단계 줄 오른쪽 위로
 * 레이아웃은 jsdom 이 계산하지 않으므로 클래스 · 구조를 본다(실측은 보고서).
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import React, { useState, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { AppRouterContext } from 'next/dist/shared/lib/app-router-context.shared-runtime';
import { PathnameContext, SearchParamsContext } from 'next/dist/shared/lib/hooks-client-context.shared-runtime';
import type { ApiTaskStep, PlanStep } from '@openmake/shared-types';
import ko from '../../apps/web/messages/ko.json';
import en from '../../apps/web/messages/en.json';
import ja from '../../apps/web/messages/ja.json';
import zh from '../../apps/web/messages/zh.json';
import de from '../../apps/web/messages/de.json';
import { formatDay } from '../../apps/web/lib/date-format';
import HistoryPage from '../../apps/web/app/(workspace)/history/page';
import SettingsScreen from '../../apps/web/app/(workspace)/settings/settings-screen';
import AdminPage from '../../apps/web/app/(workspace)/admin/page';
import { ExtensionsWorkspace } from '../../apps/web/components/extensions/extensions-workspace';
import { TaskStepper } from '../../apps/web/components/agent-tasks/task-stepper';
import { useAppStore } from '../../apps/web/lib/store';
import { mount, ok, type Routes } from './install-harness';

// 요소를 assert.equal(…, null) 로 비교하지 않는다 — 실패하면 보고기가 JSDOM 요소를 통째로 직렬화하다 멈춘다. 참/거짓으로 본다.
const cls = (el: Element | null | undefined) => (el?.getAttribute('class') ?? '').split(/\s+/);
const has = (el: Element | null | undefined, ...c: string[]) => c.every((x) => cls(el).includes(x));

function identity(role = 'user') {
  useAppStore.setState({ authResolved: true, auth: { currentUser: { id: '7', email: 'name@example.com', name: 'a', role }, isGuestMode: false } as never });
}

function Providers({ pathname, search = '', children }: { pathname: string; search?: string; children?: ReactNode }) {
  const [client] = useState(() => new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } }));
  const router = { push() {}, replace() {}, refresh() {}, back() {}, forward() {}, prefetch() {} };
  return (
    <AppRouterContext.Provider value={router as never}>
      <PathnameContext.Provider value={pathname}>
        <SearchParamsContext.Provider value={new URLSearchParams(search) as never}>
          <QueryClientProvider client={client}>{children}</QueryClientProvider>
        </SearchParamsContext.Provider>
      </PathnameContext.Provider>
    </AppRouterContext.Provider>
  );
}

const NOW = new Date().toISOString();

test('H5 · H6 · H9 기록 — 머리의 새 폴더는 레일 입력 줄을 열고, 폴더 개수는 오른쪽 끝, 시간은 본문 글꼴', async () => {
  identity();
  const h = ko.history;
  const v = await mount(<Providers pathname="/history"><HistoryPage /></Providers>, {
    'GET /api/addons': () => ok({ addons: [] }),
    'GET /api/chat/folders': () => ok({ folders: [{ id: 'f1', name: '리서치 메모', sessionCount: 2 }] }),
    'GET /api/agent-tasks': () => ok({ tasks: [] }),
    'GET /api/chat/conversations': () => ok({ sessions: [{ id: 'c1', title: 'vLLM 프리픽스 캐싱 정리', updatedAt: NOW, messageCount: 4, model: 'qwen', folderId: 'f1', tags: [] }] }),
  });
  try {
    const doc = v.window.document;
    await v.until(() => v.text().includes('vLLM 프리픽스 캐싱 정리') && v.text().includes('리서치 메모'), '목록 · 폴더');
    const rail = doc.querySelector(`nav[aria-label="${h.folders.railFolders}"]`)!;

    // H6 — 줄 단추가 li 의 바로 아래(레일 폭 전체), 개수는 본문 글꼴, 줄 동작은 겹쳐 두고 숨긴 동안 눌리지 않는다
    const li = [...rail.querySelectorAll('li')].find((x) => x.textContent!.includes('리서치 메모'))!;
    const row = li.querySelector(':scope > button')!;
    assert.ok(row && has(row, 'w-full'), '폴더 줄 단추가 레일 폭을 다 쓴다');
    const count = [...row.querySelectorAll('span')].find((s) => s.textContent === '2')!;
    assert.ok(count && !cls(count).includes('font-mono') && has(count, 'text-xs', 'tabular-nums'), `개수는 본문 글꼴 12px: ${count?.getAttribute('class')}`);
    const actions = li.querySelector('[data-folder-actions]')!;
    assert.ok(actions, '이름 바꾸기 · 지우기 묶음');
    assert.ok(has(actions, 'absolute', 'right-0', 'pointer-events-none', 'opacity-0', 'group-hover:pointer-events-auto', 'group-hover:opacity-100', 'group-focus-within:pointer-events-auto', 'group-focus-within:opacity-100'),
      `줄 위에 겹쳐 두고 보일 때만 눌린다: ${actions.getAttribute('class')}`);
    assert.ok(has(li, 'group', 'relative'));
    assert.ok(actions.querySelector(`button[aria-label="${h.folders.renameAria.replace('{name}', '리서치 메모')}"]`), '이름 바꾸기는 그대로');

    // H5 — 쪽 머리의 새 폴더(md 이상)가 레일 입력 줄을 연다
    const headerBtn = [...doc.querySelectorAll('button')].find((b) => !rail.contains(b) && b.textContent!.includes(h.folders.create))!;
    assert.ok(headerBtn, '쪽 머리의 새 폴더');
    assert.ok(has(headerBtn, 'hidden', 'md:inline-flex', 'pointer-coarse:h-11'), `좁은 폭은 레일의 + 만, 터치는 44: ${headerBtn.getAttribute('class')}`);
    assert.ok(headerBtn.querySelector('svg'), '폴더 + 아이콘');
    assert.ok(!rail.querySelector(`input[aria-label="${h.folders.namePlaceholder}"]`), '처음엔 입력 줄이 닫혀 있다');
    await v.click(headerBtn);
    assert.ok(rail.querySelector(`input[aria-label="${h.folders.namePlaceholder}"]`), '머리 단추가 레일의 새 폴더 입력 줄을 연다');

    // H9 — 결과 줄 시간은 본문 글꼴. 표기는 시안 "오늘 14:14"(사용자 결정 2026-12-12), 정확한 시각은 dateTime · title
    const time = doc.querySelector<HTMLElement>('time[datetime]')!;
    assert.ok(time && /^오늘 \d{2}:\d{2}$/.test(time.textContent!.trim()), `결과 줄 시간: ${time?.textContent}`);
    assert.equal(time.getAttribute('datetime'), new Date(NOW).toISOString());
    assert.ok(time.getAttribute('title'), '정확한 시각은 title');
    assert.ok(!cls(time).includes('font-mono') && cls(time).includes('tabular-nums'), `시간은 본문 글꼴(숫자 폭은 고르게): ${time.getAttribute('class')}`);
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

const EXT_ROUTES: Routes = {
  'GET /api/addons': () => ok({ addons: [{ id: 'skill-runtime', enabled: true }, { id: 'mcp-runtime', enabled: true }] }),
  'GET /api/mcp/servers': () => ok({ servers: [] }),
  'GET /api/agents/skills': () => ok({ skills: [], total: 0, limit: 50, offset: 0 }),
  'GET /api/agents/skills/user-assigned': () => ok([]),
};

test('X2 · X3 · X4 확장 — 주소로 설치에 + 아이콘, 탭 글자 굵기 500, 검색에 돋보기 · 폭 320', async () => {
  identity();
  const x = ko.extensionWorkspace;
  const v = await mount(<Providers pathname="/extensions"><ExtensionsWorkspace view="installed" /></Providers>, EXT_ROUTES);
  try {
    const doc = v.window.document;
    await v.until(() => !!doc.querySelector('input[type="search"]'), '검색 입력');
    const install = [...doc.querySelectorAll('button')].find((b) => b.textContent!.includes(ko.extensions.installButton))!;
    assert.ok(install?.querySelector('svg'), '"주소로 설치" 앞 + 아이콘');

    const nav = doc.querySelector('nav[data-extension-tabs]')!;
    assert.ok(nav, '탭 줄');
    assert.ok(has(nav, '[--font-weight-normal:500]', '[--font-weight-semibold:500]'), `고른 칸도 500(Astryx 탭 굵기 변수를 이 줄에서만): ${nav.getAttribute('class')}`);
    assert.ok(nav.textContent!.includes(x.installed) && nav.textContent!.includes(x.discover) && nav.textContent!.includes(x.create), '세 탭 그대로');

    const input = doc.querySelector<HTMLInputElement>('input[type="search"]')!;
    let box: Element | null = input;
    while (box && !cls(box).includes('sm:w-80')) box = box.parentElement;
    assert.ok(box, `검색 상자 폭 sm:w-80(320)`);
    assert.ok(!cls(box).includes('sm:w-72'));
    assert.ok(box!.querySelector('svg'), '검색 상자 앞 돋보기');
    assert.equal(input.placeholder, x.search, '자리 글자 그대로');
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('ST5 설정 — 사용자 지시문 입력은 세 줄(시안 높이 72), 글자 수 · 제목은 그대로', async () => {
  identity();
  const st = ko.settings;
  const v = await mount(<Providers pathname="/settings" search="tab=model"><SettingsScreen /></Providers>, {
    'GET /api/addons': () => ok({ addons: [] }),
    'GET /api/users/me/preferences': () => ok({ preferences: {} }),
    'GET /api/users/me/custom-instructions': () => ok({ customInstructions: null }),
  });
  try {
    const doc = v.window.document;
    await v.until(() => !!doc.querySelector('textarea'), '지시문 입력');
    const ta = doc.querySelector('textarea')!;
    assert.equal(ta.rows, 3, '세 줄');
    assert.ok(cls(ta).includes('resize-y'), '끌어서 늘릴 수 있다');
    assert.ok(v.text().includes(st.customInstructions.title));
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

test('AD3 · AD5 · AD7 관리자 — 상태 화면 카드는 링크 글자, 모델 이름은 본문 글꼴, 표 모양', async () => {
  identity('admin');
  const a = ko.admin;
  const v = await mount(<Providers pathname="/admin"><AdminPage /></Providers>, {
    'GET /api/admin/users': () => ok({ users: [
      { id: '1', email: 'root@example.test', role: 'admin', is_active: true, created_at: '2026-12-01T00:00:00Z', last_login: '2026-12-10T00:00:00Z' },
      { id: '2', email: 'kim@example.test', role: 'user', is_active: false, created_at: '2026-12-02T00:00:00Z', last_login: null },
    ] }),
    'GET /api/admin/users/stats': () => ok({ totalUsers: 2, activeUsers: 1 }),
    'GET /api/admin/stats': () => ok({ today_queries: 4 }),
    'GET /api/metrics/slo': () => ok({ evaluations: [] }),
    'GET /api/metrics/analytics/daily-conversations': () => ok({ daily: [] }),
    'GET /api/metrics/analytics/model-usage': () => ok({ models: [{ model: 'pipeline-fixture', count: 3 }] }),
  });
  try {
    const doc = v.window.document;
    await v.until(() => v.text().includes('root@example.test') && !!doc.querySelector('[data-testid="admin-model-share"]'), '표 · 모델 비중');

    // AD3 — 상태 화면 카드: 값 자리에 26px 글자 대신 링크 글자(14 · 강조색 · 화살표)
    const link = doc.querySelector('[data-testid="admin-kpis"] a[href="/admin/metrics"]')!;
    assert.ok(link, '상태 화면 카드는 그대로 링크');
    const value = link.querySelector('[data-kpi-link]')!;
    assert.ok(value && value.textContent!.includes(a.stats.viewSystem), '값 자리 글자 그대로');
    assert.ok(has(value, 'text-sm', 'font-medium', 'text-accent') && !cls(value).includes('text-[26px]'), `링크 글자: ${value?.getAttribute('class')}`);
    assert.ok(value.querySelector('svg'), '화살표');

    // AD5 — 모델 이름은 본문 글꼴, 비율 숫자만 고정폭
    const share = doc.querySelector('[data-testid="admin-model-share"]')!;
    const name = [...share.querySelectorAll('span')].find((s) => s.textContent === 'pipeline-fixture')!;
    const pct = [...share.querySelectorAll('span')].find((s) => s.textContent === '100%')!;
    assert.ok(name && !cls(name).includes('font-mono'), `모델 이름 본문 글꼴: ${name?.getAttribute('class')}`);
    assert.ok(pct && cls(pct).includes('font-mono'), '비율 숫자는 고정폭(시안 .mono)');

    // AD7 — 표 머리 13 · 500, 역할은 글자, 상태는 점이 든 배지, 날짜 본문 글꼴
    const table = doc.querySelector('table')!;
    const heads = [...table.querySelectorAll('th')].map((th) => th.querySelector('span'));
    for (const label of [a.col.email, a.col.role, a.col.status, a.col.joinedAt, a.col.lastLogin]) {
      const span = heads.find((s) => s?.textContent === label);
      assert.ok(span && has(span, 'text-[13px]', 'font-medium'), `머리 "${label}" 13 · 500`);
    }
    const row = [...table.querySelectorAll('tbody tr')].find((tr) => tr.textContent!.includes('root@example.test'))!;
    const cells = [...row.querySelectorAll('td')];
    const role = cells.find((td) => td.textContent === a.roles.admin)!;
    assert.ok(role, '역할 칸');
    assert.ok(!role.querySelector('[data-tone]'), '역할은 배지가 아니라 글자');
    const status = cells.find((td) => td.textContent!.includes(a.active))!;
    const badge = status.querySelector('[data-tone="success"]')!;
    assert.ok(badge, '상태는 배지');
    assert.ok(badge.querySelector('span.rounded-full'), '배지 안에 상태 점');
    const inactive = [...table.querySelectorAll('tbody tr')].find((tr) => tr.textContent!.includes('kim@example.test'))!;
    assert.ok(inactive.querySelector('[data-tone="danger"]')?.textContent!.includes(a.inactive), '비활성은 빨간 배지');
    const dates = cells.filter((td) => /\d/.test(td.textContent!) && !td.textContent!.includes('@'));
    assert.ok(dates.length >= 2, '가입일 · 마지막 로그인');
    for (const td of dates) assert.ok(!td.querySelector('.font-mono'), `날짜는 본문 글꼴: ${td.innerHTML}`);
    // 가입일 표기 — 시안 "12월 6일"(사용자 결정 2026-12-12). 종전 "2026-12-01" 대신 월 · 일, 정확한 시각은 dateTime · title
    const joined = row.querySelector<HTMLElement>('time[datetime="2026-12-01T00:00:00.000Z"]')!;
    assert.ok(joined, '가입일 <time dateTime>');
    assert.equal(joined.textContent, formatDay('2026-12-01T00:00:00Z', new Date(), 'ko-KR'));
    assert.match(joined.textContent!, /^(\d{4}년 )?\d{1,2}월 \d{1,2}일$/);
    assert.ok(joined.getAttribute('title'), '정확한 시각은 title');
    assert.ok(!row.textContent!.includes('2026-12-01'), '종전 형식이 남지 않는다');
    assert.deepEqual(v.intlErrors, []);
  } finally { await v.cleanup(); }
});

const PLAN: PlanStep[] = [
  { text: '회의록 모으기', status: 'completed', doneWhen: '회의록 5개 이상' },
  { text: '보고서 초안 쓰기', status: 'in_progress' },
  { text: '요약 3줄', status: 'not_started' },
];
const STEPS: ApiTaskStep[] = [
  { id: 's1', turn: 1, type: 'tool_call', tool_name: 'search_files', plan_step_index: 0 },
  { id: 's2', turn: 2, type: 'tool_call', tool_name: 'write_file', plan_step_index: 1 },
];

test('AG4 에이전트 — 넓은 폭에서 "실행 기록 N개" 는 단계 줄 오른쪽 위, 제목 줄이 그 자리를 비운다(좁은 폭은 종전대로 아래)', async () => {
  const v = await mount(<div><TaskStepper plan={PLAN} steps={STEPS} status="failed" approvals={null} /></div>);
  try {
    const doc = v.window.document;
    const rows = [...doc.querySelectorAll(`ol[aria-label="${ko.agentTasks.page.planList}"] > li`)];
    assert.equal(rows.length, 3);
    const first = rows[0];
    assert.ok(has(first, 'relative'), '단계 줄이 위치 기준');
    const summary = first.querySelector('summary')!;
    assert.equal(summary.textContent, ko.agentTasks.page.stepLog.replace('{count}', '1'), '펼침 단추 글자 그대로');
    assert.ok(has(summary, 'min-h-8', 'sm:absolute', 'sm:right-[18px]', 'sm:top-1.5'), `넓은 폭은 오른쪽 위, 누르는 높이 32 그대로: ${summary.getAttribute('class')}`);
    assert.ok(has(summary.closest('details'), 'mt-2', 'sm:mt-0', 'sm:open:mt-2'), '닫혀 있으면 넓은 폭에서 줄 높이를 더하지 않는다');
    const label = [...first.querySelectorAll('div')].find((d) => d.textContent!.startsWith('회의록 모으기'))!;
    assert.ok(has(label, 'sm:pr-24'), '제목 · 기준 줄은 펼침 단추 자리를 비운다');
    assert.ok(label.textContent!.includes('회의록 5개 이상'), '완료 기준 그대로');
    // 실행 기록이 없는 단계는 자리를 비우지 않는다
    const last = rows[2];
    assert.ok(!last.querySelector('summary'));
    assert.ok(![...last.querySelectorAll('div')].some((d) => cls(d).includes('sm:pr-24')));
  } finally { await v.cleanup(); }
});

// ── 사용자 결정(2026-12-12): "대화 히스토리" → "대화 기록" ──

test('H2 기록 — 쪽 제목 · 허브 탭은 사이드바 이름과 같은 "대화 기록"(시안 v2), 한국어 화면에 "히스토리" 가 남지 않는다', () => {
  assert.equal(ko.history.title, '대화 기록');
  assert.equal(ko.history.title, ko.sidebarRail.history, '쪽 제목 = 사이드바 이름');
  assert.equal(ko.pageTabs.history, ko.sidebarRail.history, '허브 탭 = 사이드바 이름');
  assert.equal(ko.research.pageTitle, '딥 리서치 기록', '딥 리서치 쪽 제목도 "기록"');
  const left: string[] = [];
  (function walk(o: Record<string, unknown>, at: string) {
    for (const [k, v] of Object.entries(o)) {
      if (typeof v === 'string') { if (v.includes('히스토리')) left.push(`${at}${k}`); }
      else if (v && typeof v === 'object') walk(v as Record<string, unknown>, `${at}${k}.`);
    }
  })(ko as Record<string, unknown>, '');
  assert.deepEqual(left, [], '한국어 문구에 "히스토리" 가 남은 키');
});

test('ST5 설정 — 사용자 지시문 제목에 영어 괄호를 붙이지 않는다(시안 v2 "사용자 지시문")', () => {
  assert.equal(ko.settings.customInstructions.title, '사용자 지시문');
});

test('ST2 설정 — 카드 안에 탭 이름을 되풀이하는 제목 줄을 두지 않는다(시안 v2 — 카드는 행만)', async () => {
  identity();
  const st = ko.settings;
  for (const [tab, label] of [['general', st.tabs.general], ['model', st.tabs.model], ['notifications', st.tabs.notifications], ['privacy', st.tabs.privacy], ['memory', st.tabs.memory], ['security', st.tabs.security]] as const) {
    const v = await mount(<Providers pathname="/settings" search={`tab=${tab}`}><SettingsScreen /></Providers>, {
      'GET /api/addons': () => ok({ addons: [] }),
      'GET /api/users/me/preferences': () => ok({ preferences: { saveHistory: true } }),
      'GET /api/users/me/custom-instructions': () => ok({ customInstructions: null }),
      'GET /api/users/me/consent': () => ok({ consents: [] }),
    });
    try {
      const doc = v.window.document;
      await v.until(() => doc.querySelectorAll('[data-field-row]').length > 0, `${tab} 행`);
      const h3 = [...doc.querySelectorAll('h3')].map((h) => h.textContent);
      if (tab === 'memory') {
        // 메모리 탭은 카드가 둘 — 메모리 목록 카드의 머리("메모리" · 설명 · 전체 삭제)는 두 카드를 가르는 제목이라 남긴다(지시 7)
        assert.deepEqual(h3, [st.memoryLearning.title, ko.memory.title], '행 제목 "장기 기억 활용" 은 한 번만, 목록 카드 제목은 그대로');
      } else {
        assert.ok(!h3.includes(label), `${tab}: 카드 제목 줄 "${label}" 없음 — ${JSON.stringify(h3)}`);
      }
      assert.ok([...doc.querySelectorAll('[aria-current="page"], [aria-selected="true"]')].some((el) => el.textContent === label), `${tab}: 탭 이름은 그대로 보인다`);
      // 접근성 — 보이는 제목 줄이 빠져도 오른쪽 칸은 고른 탭 이름으로 불리고(화면 낭독기 전용 h2), 제목 단계가 건너뛰지 않는다
      const panel = doc.querySelector<HTMLElement>('section[aria-labelledby]')!;
      const name = doc.getElementById(panel.getAttribute('aria-labelledby')!)!;
      assert.equal(name.tagName, 'H2');
      assert.equal(name.textContent, label, `${tab}: 칸 이름 = 탭 이름`);
      assert.ok(name.className.includes('sr-only'), '화면에는 보이지 않는다(탭에 이미 보임)');
      const levels = [...doc.querySelectorAll('h1, h2, h3, h4, h5, h6')].map((h) => Number(h.tagName[1]));
      levels.reduce((prev, level) => { assert.ok(level <= prev + 1, `${tab}: 제목 단계가 건너뛰지 않는다 ${JSON.stringify(levels)}`); return level; }, 0);
      if (tab === 'security') {
        // 탭 이름("계정 보안")과 다른 제목은 남긴다 — 그 안의 행은 h4
        assert.ok(h3.includes(st.passwordChange.title), '비밀번호 변경 카드 제목은 그대로');
        assert.ok([...doc.querySelectorAll('h4')].some((h) => h.textContent === st.password.current));
      }
    } finally { await v.cleanup(); }
  }
});

test('AG4 에이전트 — 완료 기준은 문구만 보이고 "완료 기준:" 접두는 화면 읽기 프로그램에만', async () => {
  const v = await mount(<div><TaskStepper plan={PLAN} steps={STEPS} status="failed" approvals={null} /></div>);
  try {
    const doc = v.window.document;
    const first = doc.querySelector(`ol[aria-label="${ko.agentTasks.page.planList}"] > li`)!;
    const shown = [...first.querySelectorAll('span[aria-hidden="true"]')].find((s) => s.textContent === '회의록 5개 이상');
    assert.ok(shown, '보이는 글자는 기준 문구만');
    const sr = [...first.querySelectorAll('span.sr-only')].find((s) => s.textContent === ko.agentTasks.page.doneWhen.replace('{text}', '회의록 5개 이상'));
    assert.ok(sr, '읽기 프로그램에는 "완료 기준:" 이 붙은 그대로');
    assert.ok(!sr!.parentElement!.textContent!.replace(sr!.textContent!, '').includes(ko.agentTasks.page.doneWhen.split('{text}')[0].trim()), '보이는 쪽에 접두가 다시 나오지 않는다');
  } finally { await v.cleanup(); }
});

test('AG4 에이전트 — 다섯 언어 모두 완료 기준 접두는 화면에서 숨기고 읽기 프로그램에만 둔다', async () => {
  const locales = { ko, en, ja, zh, de } as const;
  for (const [locale, messages] of Object.entries(locales)) {
    const template = messages.agentTasks.page.doneWhen;
    assert.ok(template.includes('{text}'), `${locale}: 문구에 {text}`);
    const prefix = template.replace('{text}', '').trim();
    assert.ok(prefix.length > 0, `${locale}: 접두가 있다`);
    const v = await mount(<div><TaskStepper plan={PLAN} steps={STEPS} status="failed" approvals={null} /></div>, {}, { locale, messages });
    try {
      const first = v.window.document.querySelector(`ol[aria-label="${messages.agentTasks.page.planList}"] > li`)!;
      const sr = [...first.querySelectorAll('span.sr-only')].find((s) => s.textContent === template.replace('{text}', '회의록 5개 이상'));
      assert.ok(sr, `${locale}: 읽기 프로그램은 "${prefix}" 를 붙여 읽는다`);
      const shown = sr!.parentElement!.querySelector('span[aria-hidden="true"]');
      assert.equal(shown?.textContent, '회의록 5개 이상', `${locale}: 보이는 글자는 기준 문구만`);
      assert.deepEqual(v.intlErrors, [], `${locale}: 번역 오류 없음`);
    } finally { await v.cleanup(); }
  }
});
