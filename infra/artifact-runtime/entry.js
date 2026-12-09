/**
 * 아티팩트 디자인 시스템 런타임 묶음의 진입점 — build.mjs 가 esbuild 로 IIFE 하나로 묶는다.
 * iframe 전역 `OMK_ARTIFACT_RUNTIME`(이름은 @openmake/config ARTIFACT_DESIGN_RUNTIME.GLOBAL)에 런타임을 둔다.
 *
 * 묶는 것: React 19(react·react-dom — Astryx 의 peer 는 React 19 이상이고 19 는 UMD 를 내지 않는다) ·
 * @astryxdesign/core 전체(하위 경로 import 는 같은 객체로 — 대부분의 이름이 index 에 있고, 없는 것은 Layer·Toast 뿐) ·
 * neutral 테마(웹 앱과 같은 테마). 판은 설치된 node_modules(package-lock)를 따른다.
 */
import * as React from 'react';
import * as ReactDOM from 'react-dom';
import * as ReactDOMClient from 'react-dom/client';
import * as JsxRuntime from 'react/jsx-runtime';
import * as AstryxCore from '@astryxdesign/core';
import * as AstryxLayer from '@astryxdesign/core/Layer';
import * as AstryxToast from '@astryxdesign/core/Toast';
import { Theme } from '@astryxdesign/core/theme';
import * as ThemeNeutral from '@astryxdesign/theme-neutral/built';
import { createArtifactRuntime } from './runtime-core.js';

const design = { ...AstryxCore, ...AstryxLayer, ...AstryxToast };
const reactDom = { ...ReactDOM, ...ReactDOMClient };

globalThis.OMK_ARTIFACT_RUNTIME = createArtifactRuntime({
  React,
  ReactDOMClient,
  Theme,
  theme: ThemeNeutral.neutralTheme,
  versions: __OMK_RUNTIME_VERSIONS__,
  // 모델이 import 목록에 빠뜨린 디자인 시스템 컴포넌트도 그려지게(runtime-core evaluateArtifact)
  ambient: design,
  modules: {
    exact: {
      react: React,
      'react/jsx-runtime': JsxRuntime,
      'react-dom': reactDom,
      'react-dom/client': reactDom,
      '@astryxdesign/core': design,
      '@astryxdesign/theme-neutral': ThemeNeutral,
      '@astryxdesign/theme-neutral/built': ThemeNeutral,
    },
    prefixes: [['@astryxdesign/core/', design]],
    allowed: 'react, react-dom, @astryxdesign/core, @astryxdesign/theme-neutral',
  },
});
