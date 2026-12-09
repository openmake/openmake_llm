/**
 * react 아티팩트의 디자인 시스템(Astryx) 경로 — `@astryxdesign/` 를 import 하는 코드는 import 를 지우는 React 18 UMD 경로
 * 대신 앱이 서빙하는 디자인 시스템 런타임(/artifact-runtime)으로 그린다. 그 밖의 react 는 종전 문서 그대로.
 * (런타임이 실제로 그리는지는 infra/artifact-runtime/runtime.test.mjs 가 본다.)
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { ARTIFACT_DESIGN_RUNTIME } from '@openmake/config';
import { buildArtifactSrcDoc } from '../../apps/web/lib/artifact-render';

const ASTRYX = 'import { Button } from "@astryxdesign/core";\nexport default function App(){ return <Button label="</script><b>x</b>" /> }';
const PLAIN = 'import { useState } from "react";\nexport default function App(){ const [n] = useState(0); return <p>{n}</p> }';
const ORIGIN = 'https://chat.example.test';

test('디자인 시스템 react: 앱 origin 의 런타임 CSS·JS + Babel 을 싣고 런타임 render 로 그린다', () => {
  const html = buildArtifactSrcDoc('react', ASTRYX, { assetOrigin: ORIGIN });
  const base = `${ORIGIN}${ARTIFACT_DESIGN_RUNTIME.WEB_BASE_PATH}`;
  assert.ok(html.includes(`<link rel="stylesheet" href="${base}/${ARTIFACT_DESIGN_RUNTIME.CSS_FILE}">`));
  assert.ok(html.includes(`<script src="${base}/${ARTIFACT_DESIGN_RUNTIME.JS_FILE}"></script>`));
  assert.match(html, /@babel\/standalone/);
  assert.ok(html.includes(`window.${ARTIFACT_DESIGN_RUNTIME.GLOBAL}`));
  assert.match(html, /rt\.render\(/);
  // import 를 지우지 않고 코드 그대로(JSON) 넘긴다 — 본문의 </script> 는 스크립트를 끊지 않게 바꾼다.
  assert.ok(html.includes('import { Button } from \\"@astryxdesign/core\\"'));
  assert.equal(html.match(/<\/script>/g)?.length, 3, '코드 속 </script> 가 스크립트를 끊었다');
  assert.doesNotMatch(html, /react\.production\.min\.js|__artifactDefault/);
});

test('런타임을 못 불러오면 빈 화면 대신 그렇다고 알린다', () => {
  assert.match(buildArtifactSrcDoc('react', ASTRYX, { assetOrigin: ORIGIN }), /디자인 시스템 런타임을 불러오지 못했습니다/);
});

test('origin 을 주지 않으면 지금 페이지의 origin(브라우저 밖이면 상대 경로)', () => {
  const html = buildArtifactSrcDoc('react', ASTRYX);
  assert.ok(html.includes(`href="${ARTIFACT_DESIGN_RUNTIME.WEB_BASE_PATH}/${ARTIFACT_DESIGN_RUNTIME.CSS_FILE}"`));
});

test('디자인 시스템을 쓰지 않는 react 는 종전 경로 그대로(런타임을 싣지 않는다)', () => {
  const html = buildArtifactSrcDoc('react', PLAIN, { assetOrigin: ORIGIN });
  assert.match(html, /react-dom@18|react@18/);
  assert.match(html, /__artifactDefault/);
  assert.doesNotMatch(html, /artifact-runtime/);
});
