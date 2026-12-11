/**
 * `dom-before-react` 와 같지만 주소가 있는 JSDOM 이라 localStorage 를 쓸 수 있다.
 * store(`openmake-prefs`)는 모듈을 읽는 순간의 `window.localStorage` 를 붙잡으므로, 영속을 보는 시험은 store 보다 먼저 이것을 import 한다.
 * (주소 없는 JSDOM 은 localStorage 를 막아 zustand persist 가 꺼진 채로 만들어진다.)
 */
import { JSDOM } from 'jsdom';

const dom = new JSDOM('', { url: 'http://localhost/', pretendToBeVisual: true });
Object.assign(globalThis, {
  window: dom.window,
  document: dom.window.document,
  requestAnimationFrame: dom.window.requestAnimationFrame.bind(dom.window),
  cancelAnimationFrame: dom.window.cancelAnimationFrame.bind(dom.window),
});

/** store 가 쓰는 저장소 — 시험마다 각자 JSDOM 을 다시 걸어도 store 는 이것에 쓴다 */
export const prefsStorage = dom.window.localStorage;
