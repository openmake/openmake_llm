/**
 * 입력창의 모드 메뉴와 모델 칩 —
 * - '모드' 알약 → 스위치·설명이 있는 메뉴. 열리면 첫 항목에 포커스, ↑↓·Home·End 로 이동, Esc 로 닫고 알약으로 돌아간다.
 *   닫힌 알약에서 ↓ 도 연다. 켠 모드는 칩으로 보이고, 추론 강도·승인 방식·로컬 실행은 메뉴 안 하위 행으로 남는다.
 *   모드 목록은 chatMode 확장점에서 오고(가로채기 모드는 따로 묶는다) 설명은 확장점의 descriptionKey 로 받는다.
 * - 모델 칩 → 지금의 모델 선택 방식(설정 → 모델 & 응답)을 연다. 저장된 기본 모델·store.selectedModel 은 건드리지 않는다.
 *   눌러서 떠나면 쓰던 글을 들고 가 돌아왔을 때 채운다(다른 이동은 종전대로 빈 입력창).
 */
import './dom-before-react';
import assert from 'node:assert/strict';
import test from 'node:test';
import { act } from 'react';
import { WEB_CHAT_MODES } from '../../apps/web/addons/registry';
import { useAppStore } from '../../apps/web/lib/store';
import ko from '../../apps/web/messages/ko.json';
import { withComposer, type Harness } from './composer-socket-harness';
import { ok } from './install-harness';
import { exposeMenuGlobals } from './sidebar-test-helpers';

const FOCUSABLE = 'button:not([disabled]), a[href], select:not([disabled]), [tabindex]:not([tabindex="-1"])';
const doc = (h: Harness) => h.view.window.document;
const trigger = (h: Harness) => doc(h).querySelector<HTMLButtonElement>(`button[aria-label="${ko.composer.modeSelect}"]`)!;
const panel = (h: Harness) => doc(h).querySelector<HTMLElement>('[role="dialog"]');
const active = (h: Harness) => doc(h).activeElement;
const switchFor = (h: Harness, label: string) =>
  [...doc(h).querySelectorAll<HTMLButtonElement>('[role="switch"]')].find((b) => b.textContent === label);
const focusables = (h: Harness) => [...panel(h)!.querySelectorAll<HTMLElement>(FOCUSABLE)];

function resetModes() {
  useAppStore.setState({ thinkingEnabled: false, agentTaskMode: false, activeChatMode: null, style: 'default', thinkingLevel: 'medium', agentApprovalMode: 'high-risk' });
}

test('모드 메뉴 — 키보드로 열고 옮겨 다니고 닫는다', async () => {
  resetModes();
  await withComposer(async (h) => {
    const pill = trigger(h);
    assert.equal(pill.textContent, ko.composer.toolsButton);
    assert.equal(pill.getAttribute('aria-haspopup'), 'dialog');
    await h.view.click(pill);
    assert.equal(pill.getAttribute('aria-expanded'), 'true');
    assert.equal(pill.getAttribute('aria-controls'), panel(h)?.id, '알약이 메뉴를 가리킨다');
    assert.equal(panel(h)?.getAttribute('aria-label'), ko.composer.modeHeading);

    const thinking = switchFor(h, ko.composer.toggle.thinking)!;
    const agent = switchFor(h, ko.composer.toggle.agent)!;
    assert.equal(active(h), thinking, '열리면 첫 항목(Thinking)에 포커스');
    await h.view.press(thinking, 'ArrowDown');
    assert.equal(active(h), agent, '↓ 다음 항목');
    await h.view.press(agent, 'ArrowUp');
    assert.equal(active(h), thinking, '↑ 이전 항목');
    await h.view.press(thinking, 'ArrowUp');
    const items = focusables(h);
    assert.equal(active(h), items[items.length - 1], '처음에서 ↑ 는 마지막으로 돈다');
    await h.view.press(active(h)!, 'Home');
    assert.equal(active(h), items[0], 'Home 첫 항목');
    await h.view.press(active(h)!, 'End');
    assert.equal(active(h), items[items.length - 1], 'End 마지막 항목');

    await h.view.press(active(h)!, 'Escape');
    assert.equal(panel(h), null, 'Esc 로 닫힌다');
    assert.equal(pill.getAttribute('aria-expanded'), 'false');
    assert.equal(active(h), pill, '닫히면 알약으로 돌아간다');

    await h.view.press(pill, 'ArrowDown');
    assert.ok(panel(h), '닫힌 알약에서 ↓ 로 연다');
    assert.equal(active(h), switchFor(h, ko.composer.toggle.thinking));
  });
});

test('모드 메뉴 — 스위치·설명, 가로채기 묶음, 켠 모드 칩과 하위 조절 행, 응답 스타일', async () => {
  resetModes();
  await withComposer(async (h) => {
    await h.view.click(trigger(h));
    const thinking = switchFor(h, ko.composer.toggle.thinking)!;
    assert.equal(thinking.getAttribute('aria-checked'), 'false');
    const describedBy = thinking.getAttribute('aria-describedby');
    assert.equal(describedBy ? doc(h).getElementById(describedBy)?.textContent : null, ko.composer.modeHint.thinking, '설명이 스위치에 연결된다');

    // 확장점의 채팅 모드는 "가로채기" 묶음 아래 — 라벨·설명은 확장점이 준 키로
    assert.ok(panel(h)!.textContent?.includes(ko.composer.interceptHeading));
    const composerText = ko.composer as unknown as Record<string, Record<string, string>>;
    for (const mode of WEB_CHAT_MODES) {
      const [group, key] = mode.labelKey.split('.');
      const sw = switchFor(h, composerText[group][key]);
      assert.ok(sw, mode.labelKey);
      if (mode.descriptionKey) {
        const [g, k] = mode.descriptionKey.split('.');
        assert.equal(doc(h).getElementById(sw.getAttribute('aria-describedby')!)?.textContent, composerText[g][k]);
      }
    }

    // Thinking 켜기 → 칩 + 메뉴 안 추론 강도
    await h.view.click(thinking);
    assert.equal(useAppStore.getState().thinkingEnabled, true);
    assert.equal(thinking.getAttribute('aria-checked'), 'true');
    assert.ok(doc(h).querySelector(`button[title="${ko.composer.toggleOff.replace('{label}', ko.composer.toggle.thinking)}"]`), '켠 모드 칩');
    const level = panel(h)!.querySelector(`[role="group"][aria-label="${ko.composer.thinkingLevel.title}"]`)!;
    assert.ok(level, '추론 강도 하위 행');
    const high = [...level.querySelectorAll('button')].find((b) => b.textContent === ko.composer.thinkingMode.high)!;
    await h.view.click(high);
    assert.equal(useAppStore.getState().thinkingLevel, 'high');
    assert.equal(high.getAttribute('aria-pressed'), 'true');

    // 에이전트 켜기 → 승인 방식·에이전트 추론·로컬 실행 하위 행
    await h.view.click(switchFor(h, ko.composer.toggle.agent)!);
    const approval = panel(h)!.querySelector(`[role="group"][aria-label="${ko.composer.approvalMode.label}"]`)!;
    assert.ok(approval, '승인 방식 하위 행');
    await h.view.click([...approval.querySelectorAll('button')].find((b) => b.textContent === ko.composer.approvalMode.manual)!);
    assert.equal(useAppStore.getState().agentApprovalMode, 'all');
    assert.ok(panel(h)!.querySelector(`[role="group"][aria-label="${ko.composer.thinkingMode.label}"]`), '에이전트 추론 하위 행');
    assert.ok(panel(h)!.textContent?.includes(ko.composer.localExec.label), '로컬 실행 하위 행');

    // 응답 스타일 — 기본이 아니면 칩으로 보이고, 칩을 누르면 기본으로
    const styles = panel(h)!.querySelector(`[role="group"][aria-label="${ko.composer.responseStyle}"]`)!;
    await h.view.click([...styles.querySelectorAll('button')].find((b) => b.textContent === ko.settings.responseStyles.concise)!);
    assert.equal(useAppStore.getState().style, 'concise');
    const styleChip = doc(h).querySelector<HTMLButtonElement>(`button[title="${ko.composer.toggleOff.replace('{label}', ko.settings.responseStyles.concise)}"]`)!;
    assert.ok(styleChip, '스타일 칩');
    await h.view.click(styleChip);
    assert.equal(useAppStore.getState().style, 'default');
  });
  resetModes();
});

test('모델 칩 → 모델 팝오버(시안 v2, E7) — 찾기 · 자동 · 공급자별 목록, 고르면 설정과 같은 길로 기본 모델을 저장한다', async () => {
  resetModes();
  const saved: unknown[] = [];
  const state = { saved: null as string | null, modelsCalls: 0 };
  await withComposer(async (h) => {
    exposeMenuGlobals(h.view);
    await act(async () => {
      useAppStore.setState({ authResolved: true, auth: { currentUser: { id: 'u1', email: 'name@example.com', name: '시험', role: 'user' }, isGuestMode: false } });
    });
    await h.view.until(() => !!doc(h).querySelector('button[data-model-chip]'), '모델 칩');
    const chip = doc(h).querySelector<HTMLButtonElement>('button[data-model-chip]')!;
    await h.view.until(() => chip.textContent?.includes('qwen3.8-flash-next') ?? false, '자동 · 서버 기본 모델 이름');
    assert.equal(chip.getAttribute('aria-label'), ko.composer.modelChipLabel.replace('{model}', `${ko.composer.modelAuto} · qwen3.8-flash-next`));
    assert.equal(doc(h).querySelector('a[data-model-chip]'), null, '설정으로 넘어가는 링크가 아니다');

    await h.view.click(chip);
    await h.view.until(() => chip.getAttribute('aria-expanded') === 'true', '팝오버 열림');
    const menu = () => doc(h).querySelector<HTMLElement>('[data-model-menu]')!;
    const options = () => [...menu().querySelectorAll<HTMLButtonElement>('button[data-model-option]')];
    assert.deepEqual(options().map((b) => b.getAttribute('data-model-option')), ['default', 'local-llm:qwen3.8-flash-next', 'openrouter:vendor/fast-1']);
    assert.equal(options()[0].getAttribute('aria-pressed'), 'true', '지금은 자동');
    assert.ok(options()[0].textContent!.includes(ko.composer.modelMenu.autoNow.replace('{model}', 'qwen3.8-flash-next')));
    const groups = [...menu().querySelectorAll('[role="group"]')].map((g) => g.getAttribute('aria-label'));
    assert.deepEqual(groups, [ko.composer.modelMenu.autoHeading, ko.settings.modelGroup.local, '🌐 OpenRouter'], '공급자 묶음 이름은 설정과 같다');

    // 찾기 — 이름 · id 로 거른다
    const search = menu().querySelector<HTMLInputElement>(`input[aria-label="${ko.composer.modelMenu.search}"]`)!;
    await h.view.type(search, 'fast');
    await h.view.settle();
    assert.deepEqual(options().map((b) => b.getAttribute('data-model-option')), ['openrouter:vendor/fast-1']);

    // 고르면 PUT /api/users/me/preferences { defaultModel } → 모델 목록을 다시 받는다(default-model-sync 가 store 에 반영)
    const before = state.modelsCalls;
    await h.view.click(options()[0]);
    await h.view.until(() => saved.length === 1, '저장');
    assert.deepEqual(saved, [{ defaultModel: 'openrouter:vendor/fast-1' }]);
    await h.view.until(() => state.modelsCalls > before, '모델 목록 다시 받기');
    await h.view.until(() => useAppStore.getState().selectedModel === 'openrouter:vendor/fast-1', '서버 판정이 store 로');
    await h.view.until(() => chip.getAttribute('aria-expanded') === 'false', '고르면 닫힌다');

    // 모델 비교로 열기 — 쓰던 글을 들고 간다
    await h.type('쓰던 질문');
    await h.view.click(chip);
    await h.view.until(() => chip.getAttribute('aria-expanded') === 'true', '다시 열림');
    const compare = menu().querySelector<HTMLAnchorElement>('a[data-model-compare]')!;
    assert.equal(compare.getAttribute('href'), '/compare');
    assert.equal(compare.textContent, ko.composer.modelMenu.compare);
    await h.view.click(compare);
    await h.leave();
    assert.equal(useAppStore.getState().inputDraft, '쓰던 질문', '떠나며 쓰던 글을 드래프트로 넘긴다');
    await h.comeBack();
    await h.view.until(() => h.textarea().value === '쓰던 질문', '돌아오면 입력창에 채운다');
  }, {
    'GET /api/models': () => {
      state.modelsCalls += 1;
      return ok({
        models: [
          { name: 'qwen3.8-flash-next', modelId: 'local-llm:qwen3.8-flash-next', provider: 'local-llm' },
          { name: 'fast-1', modelId: 'openrouter:vendor/fast-1', provider: 'openrouter' },
        ],
        defaultModel: 'local-llm:qwen3.8-flash-next',
        defaultModelSelection: state.saved
          ? { saved: state.saved, effective: state.saved, status: 'ok' }
          : { saved: null, effective: 'default', status: 'ok' },
      });
    },
    'PUT /api/users/me/preferences': (call) => {
      const body = call.body as { defaultModel: string };
      saved.push(body);
      state.saved = body.defaultModel;
      return ok({ preferences: body });
    },
  });
  useAppStore.setState({ authResolved: false, auth: { currentUser: null, isGuestMode: true }, selectedModel: 'default' });
});

test('모델 칩 — 게스트는 누를 수 없는 표시(잠금)이고 팝오버가 없다', async () => {
  resetModes();
  await withComposer(async (h) => {
    assert.equal(doc(h).querySelector('[data-model-chip]'), null);
    const label = doc(h).querySelector(`[aria-label="${ko.composer.modelLabel}"]`);
    assert.ok(label, '모델 표시');
    assert.equal(label.getAttribute('title'), ko.settings.guestModelNotice);
  });
});

test('생성 중에만 입력창 테두리 빛이 돈다', async () => {
  resetModes();
  await withComposer(async (h) => {
    const glow = () => doc(h).querySelector('[class*="animate-[spin"]');
    assert.equal(glow(), null, '쉬는 중에는 없다');
    await act(async () => { useAppStore.setState({ isGenerating: true }); });
    assert.ok(glow(), '생성 중');
    await act(async () => { useAppStore.setState({ isGenerating: false }); });
    assert.equal(glow(), null);
  });
});
