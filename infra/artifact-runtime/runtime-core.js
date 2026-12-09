/**
 * 아티팩트 디자인 시스템 런타임의 실행부 — 묶음 진입점(entry.js)과 시험(runtime.test.mjs)이 함께 쓴다. 의존성 없는 ESM.
 *
 * react 아티팩트 코드는 ES 모듈이다(`import { Button } from "@astryxdesign/core"` · `export default function App`).
 * 브라우저 단일 파일에서 돌리려고 페이지가 따로 실은 Babel(standalone)로 JSX·TS 를 풀고 import/export 를
 * CommonJS 로 바꾼 뒤, `require` 를 이 런타임이 묶어 둔 모듈로만 잇는다. 묶지 않은 모듈은 무엇인지 알리는 오류로
 * 끝난다 — 종전 react 경로(React 18 UMD)는 import 줄을 지워, 디자인 시스템 컴포넌트가 ReferenceError 로 깨졌다.
 */

/** import 없이 쓰는 훅 이름 — 종전 react 경로와 같이 전역 React 에서 꺼내 둔다(사용자 코드가 같은 이름을 선언해도 된다). */
export const BARE_REACT_NAMES = [
  'useState', 'useEffect', 'useRef', 'useMemo', 'useCallback', 'useContext', 'useReducer', 'useLayoutEffect',
  'useId', 'useTransition', 'useDeferredValue', 'Fragment', 'createElement',
];

const hasOwn = (o, k) => Object.prototype.hasOwnProperty.call(o, k);

/**
 * 모듈 이름 → 묶어 둔 모듈. CSS import 는 빈 객체(스타일은 런타임 CSS 가 이미 실었다).
 * @param {{ exact: Record<string, object>, prefixes: Array<[string, object]>, allowed: string }} modules
 */
export function createModuleResolver(modules) {
  return function resolveArtifactModule(spec) {
    const name = String(spec);
    if (/\.css$/i.test(name)) return {};
    if (hasOwn(modules.exact, name)) return modules.exact[name];
    for (const [prefix, mod] of modules.prefixes) if (name.startsWith(prefix)) return mod;
    throw new Error(`아티팩트에서 쓸 수 없는 모듈입니다: ${name} — 쓸 수 있는 모듈: ${modules.allowed}`);
  };
}

/** JSX·TS 를 풀고 import/export 를 CommonJS 로 — classic JSX(React.createElement): automatic 은 jsx-runtime import 를 넣는다. */
export function transformArtifact(code, Babel) {
  if (!Babel || typeof Babel.transform !== 'function') throw new Error('Babel 을 불러오지 못했습니다');
  return Babel.transform(String(code), {
    filename: 'artifact.tsx',
    sourceType: 'module',
    presets: [['react', { runtime: 'classic' }], 'typescript'],
    plugins: ['transform-modules-commonjs'],
  }).code;
}

const isComponent = (c) => typeof c === 'function' || (c !== null && typeof c === 'object' && typeof c.$$typeof === 'symbol');

/** 바깥 범위에 둘 수 있는 컴포넌트 이름 — 대문자로 시작하는 식별자(훅·상수·소문자 내보내기는 두지 않는다). */
const AMBIENT_NAME = /^[A-Z][A-Za-z0-9_$]*$/;

/**
 * 변환한 코드를 실행해 그릴 컴포넌트를 찾는다 — `export default` 가 먼저, 없으면 최상위 `App`.
 * 사용자 코드는 안쪽 함수에서 돈다: 바깥에 둔 이름을 사용자 코드가 다시 선언해도(`const { useState } = React`) 충돌하지 않는다.
 * ambient(디자인 시스템 모듈)의 컴포넌트도 바깥에 둔다 — 모델이 import 목록에 빠뜨린 컴포넌트(`Center is not defined`,
 * 로컬 모델 출력 12건 중 3건)도 그려진다. import 한 이름은 CommonJS 변환 뒤 모듈 객체로 가리키므로 이것과 겹치지 않는다.
 */
export function evaluateArtifact(compiled, React, resolveModule, ambient) {
  const module = { exports: {} };
  const ambientNames = ambient ? Object.keys(ambient).filter((n) => AMBIENT_NAME.test(n) && !BARE_REACT_NAMES.includes(n)) : [];
  const bare = [
    ...ambientNames.map((n) => `${n}=__ambient.${n}`),
    ...BARE_REACT_NAMES.map((n) => `${n}=React.${n}`),
  ].join(',');
  const factory = new Function('React', 'require', 'module', 'exports', '__ambient',
    `var ${bare};\nreturn (function(){\n${compiled}\n;return typeof App!=='undefined'?App:undefined;})();`);
  const topLevelApp = factory(React, resolveModule, module, module.exports, ambient || {});
  const exported = module.exports;
  const candidates = [exported && exported.default, topLevelApp, exported];
  const Comp = candidates.find(isComponent);
  if (!Comp) throw new Error('컴포넌트를 찾을 수 없음 (export default 필요)');
  return Comp;
}

function errorText(e) {
  return e && e.message ? e.message : String(e);
}

/** mount 를 비우고 오류 문구를 글자 그대로 보인다(HTML 로 해석하지 않는다). */
export function showArtifactError(mount, message) {
  const doc = mount.ownerDocument;
  mount.textContent = '';
  const pre = doc.createElement('pre');
  pre.setAttribute('data-artifact-error', '');
  pre.style.cssText = 'white-space:pre-wrap;color:#b42318;font:13px/1.5 ui-monospace,monospace;margin:0';
  pre.textContent = message;
  mount.appendChild(pre);
}

/**
 * 런타임 — `render(code, mount, Babel)` 로 아티팩트를 디자인 시스템 테마 안에 그린다. 성공하면 true.
 * ambient — import 없이도 쓸 수 있게 바깥 범위에 둘 모듈(디자인 시스템 컴포넌트).
 * @param {{ React: object, ReactDOMClient: object, Theme: Function, theme: object,
 *           modules: { exact: Record<string, object>, prefixes: Array<[string, object]>, allowed: string },
 *           ambient?: Record<string, unknown>, versions?: Record<string, string> }} deps
 */
export function createArtifactRuntime(deps) {
  const { React, ReactDOMClient, Theme, theme, ambient } = deps;
  const resolveModule = createModuleResolver(deps.modules);
  return {
    versions: deps.versions || {},
    resolve: resolveModule,
    render(code, mount, Babel) {
      try {
        const Comp = evaluateArtifact(transformArtifact(code, Babel), React, resolveModule, ambient);
        const root = ReactDOMClient.createRoot(mount, {
          // 그리는 도중의 오류 — React 가 트리를 내린 뒤(같은 틱에 unmount 하면 경고) 문구를 보인다.
          onUncaughtError: (e) => {
            setTimeout(() => {
              try { root.unmount(); } catch { /* 이미 내려갔다 */ }
              showArtifactError(mount, `렌더 오류: ${errorText(e)}`);
            }, 0);
          },
        });
        root.render(React.createElement(Theme, { theme }, React.createElement(Comp)));
        return true;
      } catch (e) {
        showArtifactError(mount, `렌더 오류: ${errorText(e)}`);
        return false;
      }
    },
  };
}
