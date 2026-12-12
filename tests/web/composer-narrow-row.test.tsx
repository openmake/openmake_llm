/**
 * 입력창 아래 줄은 좁은 폭(<sm)에서 접히지 않는다 — iOS 신고(2026-12-12): 기본으로 켜진 Thinking 칩이
 * "+ · 모드" 다음 둘째 줄로 접혀 입력창이 한 줄(44px)만큼 두꺼웠다. 320·375·390·430 폭 모두, 게스트·로그인 모두.
 *
 * 시안 v2 모바일 컴포저(design/web-app-mockup assets/v2/ui.js X.composer 의 m 분기)에 맞춘 구조를 단언한다:
 * - 왼쪽 묶음은 sm 부터만 줄바꿈한다(무조건 flex-wrap 이면 좁은 폭에서 다시 접힌다).
 * - 켠 모드 칩은 칩 영역(min-w-0 · overflow-x-auto)에 들어가 넘치면 그 안에서 가로로 밀린다. sm 부터는 contents 라 종전 배치.
 * - +·모드 단추와 전송 단추는 칩 영역 밖이다(메뉴가 잘리지 않고, 전송은 늘 보인다 — 터치 44px 유지).
 * - 좁은 폭에서 '모드'는 아이콘만, 켠 모드 칩은 아이콘+× 만(이름은 sr-only 로 화면낭독기에 남는다), 모델 칩은 숨긴다.
 * JSDOM 은 배치를 계산하지 않으므로 실제 접힘(높이)은 Playwright WebKit·시뮬레이터로 쟀다(보고서 ios-composer.md).
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { act } from 'react';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';
import { withComposer, type Harness } from './composer-socket-harness';
import { ok } from './install-harness';

const doc = (h: Harness) => h.view.window.document;
const classes = (el: Element | null) => new Set((el?.getAttribute('class') ?? '').split(/\s+/).filter(Boolean));
const modeButton = (h: Harness) => doc(h).querySelector<HTMLButtonElement>(`button[aria-label="${ko.composer.modeSelect}"]`)!;
const chipFor = (h: Harness, label: string) =>
  doc(h).querySelector<HTMLButtonElement>(`button[title="${ko.composer.toggleOff.replace('{label}', label)}"]`);
const sendButton = (h: Harness) => doc(h).querySelector<HTMLButtonElement>(`button[aria-label="${ko.composer.send}"]`)!;

function resetModes(thinking: boolean) {
  useAppStore.setState({ thinkingEnabled: thinking, agentTaskMode: false, activeChatMode: null, style: 'default' });
}

test('아래 줄 — 좁은 폭에서 줄바꿈하지 않고, 켠 모드 칩만 가로로 밀리는 칩 영역에 든다', async () => {
  resetModes(true); // 기본값과 같다(Thinking 켬) — 신고 상태
  await withComposer(async (h) => {
    const mode = modeButton(h);
    const left = mode.parentElement!;
    const row = left.parentElement!;
    assert.ok(row === h.textarea().nextElementSibling, '입력칸 바로 아래 줄');

    const leftClass = classes(left);
    assert.ok(!leftClass.has('flex-wrap'), '왼쪽 묶음이 무조건 줄바꿈하면 좁은 폭에서 칩이 둘째 줄로 접힌다');
    assert.ok(leftClass.has('sm:flex-wrap'), 'sm 부터는 종전처럼 줄바꿈');
    assert.ok(leftClass.has('min-w-0') && leftClass.has('flex-1'));

    const chip = chipFor(h, ko.composer.toggle.thinking);
    assert.ok(chip, '켠 Thinking 칩');
    const area = chip.closest('[data-composer-chips]');
    assert.ok(area, '켠 모드 칩은 칩 영역 안');
    assert.ok(area.parentElement === left, '칩 영역은 +·모드와 같은 왼쪽 묶음 안');
    const areaClass = classes(area);
    for (const c of ['flex', 'min-w-0', 'overflow-x-auto', 'sm:contents']) assert.ok(areaClass.has(c), `칩 영역 ${c}`);
    assert.ok(!areaClass.has('flex-wrap'), '칩 영역도 줄바꿈하지 않는다');

    // +·모드(메뉴가 붙는 단추)와 전송은 칩 영역 밖 — 가로 스크롤 상자에 들어가면 메뉴가 잘리고 전송이 밀려난다
    assert.ok(!area.contains(mode), '모드 단추는 칩 영역 밖');
    const plus = doc(h).querySelector<HTMLButtonElement>(`button[aria-label="${ko.composer.plusMenu.label}"]`)!;
    assert.ok(plus && !area.contains(plus), '+ 단추는 칩 영역 밖');
    const send = sendButton(h);
    assert.ok(!left.contains(send), '전송은 왼쪽 묶음 밖(늘 보인다)');
    for (const c of ['pointer-coarse:h-11', 'pointer-coarse:w-11', 'shrink-0']) assert.ok(classes(send).has(c), `전송 ${c}`);
  });
  resetModes(true);
});

test('아래 줄 — 좁은 폭에서 모드는 아이콘만, 켠 모드 칩은 아이콘+× 만(이름은 화면낭독기에 남는다)', async () => {
  resetModes(true);
  await withComposer(async (h) => {
    const mode = modeButton(h);
    const modeLabel = [...mode.querySelectorAll('span')].find((s) => s.textContent === ko.composer.toolsButton);
    assert.ok(modeLabel, '모드 이름은 따로 감싼다');
    assert.ok(classes(modeLabel).has('max-sm:hidden'), '좁은 폭에서 모드 이름을 숨긴다');
    const modeClass = classes(mode);
    for (const c of ['max-sm:w-8', 'max-sm:px-0', 'max-sm:justify-center', 'max-sm:pointer-coarse:w-11']) {
      assert.ok(modeClass.has(c), `아이콘만인 모드 단추는 정사각 ${c}(터치 44px)`);
    }
    assert.equal(mode.getAttribute('aria-label'), ko.composer.modeSelect, '이름은 aria-label');

    const chip = chipFor(h, ko.composer.toggle.thinking)!;
    const chipLabel = [...chip.querySelectorAll('span')].find((s) => s.textContent === ko.composer.toggle.thinking);
    assert.ok(chipLabel, '칩 이름은 따로 감싼다');
    assert.ok(classes(chipLabel).has('max-sm:sr-only'), '좁은 폭에서 칩 이름은 sr-only(숨기지 않는다 — 화면낭독기용)');
    assert.equal(chip.textContent, ko.composer.toggle.thinking, '칩의 접근 가능한 이름은 그대로');
  });
  resetModes(true);
});

test('아래 줄 — 칩 영역 안 sr-only 이름은 자기 칩을 기준 블록으로 둔다(가로로 밀 때 함께 움직이고 잘린다)', async () => {
  // sr-only 는 position:absolute 다. 칩이 positioned 가 아니면 기준 블록이 칩 영역(스크롤 상자) 밖의 컴포저 상자가 되어
  // 칩 영역을 밀어도 이름이 제자리에 남고 스크롤 상자에 잘리지 않는다(실측: 46px 민 뒤 이름이 칩 밖 — 보고서 검토 의견 1).
  resetModes(true);
  await withComposer(async (h) => {
    // 에이전트도 켠다 — 메뉴의 스위치로(모드 메뉴 시험과 같은 길)
    await h.view.click(modeButton(h));
    const agentSwitch = [...doc(h).querySelectorAll<HTMLButtonElement>('[role="switch"]')].find((b) => b.textContent === ko.composer.toggle.agent)!;
    await h.view.click(agentSwitch);
    await h.view.press(agentSwitch, 'Escape');
    const hiddenNames = () => [...doc(h).querySelectorAll('[data-composer-chips] .max-sm\\:sr-only')];
    await h.view.until(() => hiddenNames().length >= 2, '켠 모드 칩 둘(Thinking·에이전트)의 이름');
    const area = doc(h).querySelector('[data-composer-chips]')!;
    const hidden = hiddenNames();
    const POSITIONED = ['relative', 'absolute', 'fixed', 'sticky'];
    for (const label of hidden) {
      let cb: Element | null = label.parentElement;
      while (cb && cb !== area && !POSITIONED.some((p) => classes(cb).has(p))) cb = cb.parentElement;
      const chip = label.closest('button');
      assert.ok(chip && area.contains(chip), '이름은 칩 영역 안 칩 단추 안');
      // DOM 노드끼리 assert.equal 하면 실패 메시지가 JSDOM 객체 전체를 펼쳐 수십 초 멈춘다 — 불리언으로 본다
      assert.ok(cb === chip, `"${label.textContent}" 의 기준 블록은 자기 칩(relative)이어야 한다 — 지금은 ${cb === area ? '칩 영역 밖(바깥 컴포저 상자)' : cb?.tagName}`);
    }
  });
  resetModes(true);
});

test('아래 줄 — 좁은 폭에서 모델 칩은 숨긴다(게스트 잠금 표시·로그인 링크 모두, sm 부터 보인다)', async () => {
  resetModes(true);
  await withComposer(async (h) => {
    const guest = doc(h).querySelector(`[aria-label="${ko.composer.modelLabel}"]`);
    assert.ok(guest, '게스트 모델 표시');
    assert.ok(classes(guest).has('hidden') && classes(guest).has('sm:inline-flex'), '게스트 모델 표시는 sm 부터');
    assert.ok(!classes(guest).has('inline-flex'), '좁은 폭에서 보이면 아래 줄이 다시 넘친다');

    await act(async () => {
      useAppStore.setState({ authResolved: true, auth: { currentUser: { id: 'u1', email: 'name@example.com', name: '시험', role: 'user' }, isGuestMode: false } });
    });
    await h.view.until(() => !!doc(h).querySelector('a[data-model-chip]'), '모델 칩');
    const link = doc(h).querySelector('a[data-model-chip]')!;
    assert.ok(classes(link).has('hidden') && classes(link).has('sm:inline-flex'), '로그인 모델 칩은 sm 부터');
    assert.ok(!classes(link).has('inline-flex'));
  }, {
    'GET /api/models': () => ok({ models: [], defaultModel: 'local-llm:qwen3.8-flash-next', defaultModelSelection: { effective: 'default', status: 'ok' } }),
  });
  useAppStore.setState({ authResolved: false, auth: { currentUser: null, isGuestMode: true } });
  resetModes(true);
});

test('자리표시자는 한 줄 — 시안 문장(390 에 맞음)이 320 에서 넘쳐도 둘째 줄이 한 줄 높이 입력칸에 비치지 않는다', async () => {
  resetModes(true);
  await withComposer(async (h) => {
    const ta = h.textarea();
    assert.equal(ta.getAttribute('placeholder'), ko.composer.placeholder, '화면 낭독기는 문장 전체를 읽는다');
    for (const c of ['placeholder:whitespace-nowrap', 'placeholder:overflow-hidden', 'placeholder:text-ellipsis']) assert.ok(classes(ta).has(c), c);
  });
});
