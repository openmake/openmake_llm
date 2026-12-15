/**
 * 아티팩트 kind → 렌더 전략. 브라우저에서 실행되는 종류(html/svg/mermaid/chart/react)는
 * 샌드박스 iframe 에 그릴 문서를 빌드하고, 나머지(code/markdown/csv 등)는 앱 트리에서 렌더한다.
 *
 * 보안: iframe 은 sandbox="allow-scripts" (allow-same-origin 미부여) → null(opaque) origin.
 * 따라서 iframe 내부 스크립트는 앱 쿠키/localStorage/부모 DOM 에 접근할 수 없다(세션 격리).
 * 여기서 빌드하는 문서 문자열은 그 iframe 이 띄운 아티팩트 셸(lib/artifact-frame-shell.ts)이 document.write 로 그린다
 * (함수 이름의 SrcDoc 은 종전 srcdoc 시절 이름). 상대 경로의 기준은 셸 URL(`ARTIFACT_FRAME_SHELL.PATH`, 사이트 루트)이다 —
 * srcdoc 은 부모 페이지 URL 이 기준이었다. 루트 기준(`/generated/…`)·절대 주소(CDN·런타임)는 어느 쪽이든 같다.
 * 셸 CSP(lib/artifact-frame-csp.ts)는 신뢰 CDN·인라인·eval 과 앱 출처의 런타임·`/generated/` 경로만 허용한다 — 여기서
 * 싣는 라이브러리(아래 CDN)·디자인 시스템 런타임은 그 안에 있어야 한다(tests/web/artifact-frame-csp.test.ts 가 맞춰 본다).
 *
 * react 아티팩트가 디자인 시스템(Astryx, `@astryxdesign/*`)을 import 하면 React 18 UMD 경로 대신 앱이 서빙하는
 * 디자인 시스템 런타임(React 19 + Astryx + 테마 CSS·서체, `infra/artifact-runtime`)으로 그린다 — 종전엔 import 줄을
 * 지워 컴포넌트가 ReferenceError 로 깨졌다. 그 밖의 react 아티팩트는 종전 경로 그대로다.
 */
import { ARTIFACT_DESIGN_RUNTIME, usesArtifactDesignSystem } from "@openmake/config";


/** 라이브러리 CDN — iframe 내부에서만 로드 (앱 번들과 분리). */
const CDN = {
  mermaid: "https://cdn.jsdelivr.net/npm/mermaid@11/dist/mermaid.min.js",
  chart: "https://cdn.jsdelivr.net/npm/chart.js@4",
  react: "https://unpkg.com/react@18/umd/react.production.min.js",
  reactDom: "https://unpkg.com/react-dom@18/umd/react-dom.production.min.js",
  babel: "https://unpkg.com/@babel/standalone/babel.min.js",
} as const;

/** iframe 으로 라이브 렌더하는 kind 집합. 그 외는 앱 트리(code/표/markdown)에서 렌더. */
const IFRAME_KINDS = new Set(["html", "svg", "mermaid", "chart", "react"]);

function isIframeKind(kind: string): boolean {
  return IFRAME_KINDS.has(kind);
}

/**
 * code 아티팩트의 lang → 미리보기 렌더 kind 매핑.
 * LLM 이 ```html 같은 마크다운 펜스를 쓰면 backend fence-fallback 이 kind="code"+lang 으로
 * 저장하므로(예: kind=code lang=html), 그 경우에도 미리보기 iframe 으로 렌더하기 위함.
 */
const CODE_LANG_PREVIEW: Record<string, string> = {
  html: "html",
  htm: "html",
  svg: "svg",
  mermaid: "mermaid",
  mmd: "mermaid",
  jsx: "react",
  tsx: "react",
};

/**
 * 이 아티팩트를 미리보기 iframe 으로 렌더할 kind 를 반환(없으면 null).
 * - isIframeKind(kind) 면 그 kind
 * - kind="code" 인데 lang 이 웹 렌더 가능(html/svg/mermaid/jsx/tsx)이면 매핑 kind
 */
export function previewKindFor(kind: string, lang: string | null | undefined): string | null {
  if (isIframeKind(kind)) return kind;
  if (kind === "code" && lang) return CODE_LANG_PREVIEW[lang.toLowerCase().trim()] ?? null;
  return null;
}

/**
 * 미리보기에 그릴 것이 없는가 — 본문이 오기 전에 끊긴 아티팩트(doctype · head · 닫히지 않은 style 까지만 받음)는
 * 미리보기가 하얀 상자뿐이라, 패널이 코드 탭을 먼저 고르는 데 쓴다.
 * 보수적으로 본다: HTML 은 script 가 있으면(스크립트가 그릴 수 있다) 그릴 것이 있다고 보고,
 * doctype · html/head/body/meta/link/base 태그 · title · style · 주석 · 끝의 덜 온 태그를 걷어 낸 뒤 태그나 글자가 하나라도 남으면 그릴 것이 있다.
 * 그 밖의 종류는 본문이 비었을 때만 빈 것으로 본다.
 */
export function isPreviewBlank(kind: string, lang: string | null | undefined, content: string): boolean {
  if (previewKindFor(kind, lang) !== "html") return content.trim() === "";
  if (/<script\b/i.test(content)) return false;
  const rest = content
    .replace(/<!--[\s\S]*?(?:-->|$)/g, "")
    .replace(/<style\b[\s\S]*?(?:<\/style\s*>|$)/gi, "")
    .replace(/<title\b[\s\S]*?(?:<\/title\s*>|$)/gi, "")
    .replace(/<!doctype\b[^>]*>?/gi, "")
    .replace(/<\/?(?:html|head|body|meta|link|base)\b[^>]*>?/gi, "")
    .replace(/<[^>]*$/, "");
  return rest.trim() === "";
}

/** HTML 텍스트 노드 이스케이프 (mermaid 소스 등 텍스트를 안전하게 삽입). */
function escapeHtml(s: string): string {
  return s.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
}

/** </script> 조기 종료 방지 — JS/JSON 문자열을 <script> 본문에 삽입할 때. */
function escapeScript(s: string): string {
  return s.replace(/<\/script/gi, "<\\/script");
}

const VIEWPORT = '<meta name="viewport" content="width=device-width, initial-scale=1">';
const BASE_STYLE =
  "<style>html,body{margin:0;padding:0}body{font-family:system-ui,-apple-system,sans-serif;padding:12px;color:#111;background:#fff}</style>";

/** 라이브러리 doc 공통 셸. */
function doc(head: string, body: string): string {
  return `<!doctype html><html><head><meta charset="utf-8">${VIEWPORT}${head}</head><body>${body}</body></html>`;
}

/** 지금 앱의 origin — iframe 이 null origin 이라 런타임 주소는 절대 주소로 준다(SSR 에선 빈 값 → 상대 주소). */
function currentOrigin(): string {
  return typeof window !== "undefined" && window.location ? window.location.origin : "";
}

/**
 * 디자인 시스템 react 문서 — 런타임 CSS·JS(앱 origin) + Babel 을 싣고 런타임의 render 로 그린다.
 * 런타임을 못 불러오면(빌드 전 단계를 건너뛴 dev 등) 빈 화면 대신 그렇다고 알린다.
 */
function designSystemReactDoc(content: string, origin: string): string {
  const base = `${origin}${ARTIFACT_DESIGN_RUNTIME.WEB_BASE_PATH}`;
  const codeJson = escapeScript(JSON.stringify(content));
  const runtime = ARTIFACT_DESIGN_RUNTIME.GLOBAL;
  return doc(
    `<link rel="stylesheet" href="${base}/${ARTIFACT_DESIGN_RUNTIME.CSS_FILE}">` +
      `<script src="${base}/${ARTIFACT_DESIGN_RUNTIME.JS_FILE}"></script><script src="${CDN.babel}"></script>` +
      "<style>html,body{margin:0}body{padding:12px}</style>",
    `<div id="root"></div><script>
(function(){
  var root=document.getElementById('root');
  var rt=window.${runtime};
  if(!rt){root.innerHTML='<pre>디자인 시스템 런타임을 불러오지 못했어요 (${ARTIFACT_DESIGN_RUNTIME.WEB_BASE_PATH}/${ARTIFACT_DESIGN_RUNTIME.JS_FILE})</pre>';return;}
  rt.render(${codeJson},root,window.Babel);
})();
</script>`,
  );
}

/**
 * kind 별 iframe(아티팩트 셸) 문서 문자열을 만든다. isIframeKind(kind) 가 true 인 경우에만 호출.
 * opts.assetOrigin — 디자인 시스템 런타임을 받을 origin(기본: 지금 앱의 origin).
 */
export function buildArtifactSrcDoc(kind: string, content: string, opts: { assetOrigin?: string } = {}): string {
  switch (kind) {
    case "html": {
      // LLM 이 전체 HTML 문서를 생성(artifact-guide). 문서면 그대로, 조각이면 셸로 감싼다.
      const looksFullDoc = /<html[\s>]|<!doctype/i.test(content);
      return looksFullDoc ? content : doc(BASE_STYLE, content);
    }
    case "svg": {
      return doc(
        BASE_STYLE + "<style>body{display:grid;place-items:center;min-height:100vh}svg{max-width:100%;height:auto}</style>",
        content,
      );
    }
    case "mermaid": {
      return doc(
        `<script src="${CDN.mermaid}"></script>${BASE_STYLE}`,
        `<pre class="mermaid">${escapeHtml(content)}</pre>` +
          `<script>mermaid.initialize({startOnLoad:true,securityLevel:'strict'});</script>`,
      );
    }
    case "chart": {
      return doc(
        `<script src="${CDN.chart}"></script>${BASE_STYLE}`,
        `<canvas id="c"></canvas><script>try{new Chart(document.getElementById('c'),${escapeScript(content)});}catch(e){document.body.innerHTML='<pre>차트 오류: '+e.message+'</pre>';}</script>`,
      );
    }
    case "react": {
      if (usesArtifactDesignSystem(content)) return designSystemReactDoc(content, opts.assetOrigin ?? currentOrigin());
      // 브라우저 단일파일 — ES import/export 불가. ① export default·import 제거(regex 는 여기서 처리)
      // ② Babel JS API + classic JSX runtime(React.createElement) — automatic 은 jsx-runtime import 를
      //    삽입해 "Cannot use import statement" 로 깨짐 ③ 훅을 전역 React 에서 별칭.
      // export default 를 변수로 캡처(컴포넌트 이름 무관) + import 제거.
      const stripped = content
        .replace(/export\s+default\s+/g, "\n__artifactDefault = ")
        .replace(/^[ \t]*import\s+[^\n;]+;?[ \t]*$/gm, "");
      const codeJson = escapeScript(JSON.stringify(stripped));
      return doc(
        `<script src="${CDN.react}"></script><script src="${CDN.reactDom}"></script><script src="${CDN.babel}"></script>${BASE_STYLE}`,
        `<div id="root"></div><script>
(function(){
  try{
    var prelude="var __artifactDefault;const {useState,useEffect,useRef,useMemo,useCallback,useContext,useReducer,useLayoutEffect,Fragment,createElement}=React;\\n";
    var out=Babel.transform(prelude+${codeJson},{presets:[["react",{runtime:"classic"}],"typescript"],filename:"a.tsx"}).code;
    var Comp=new Function("React","ReactDOM",out+"\\n;return __artifactDefault||(typeof App!=='undefined'?App:null);")(React,ReactDOM);
    if(!Comp){document.getElementById('root').innerHTML='<pre>컴포넌트를 찾을 수 없음 (export default 필요)</pre>';return;}
    ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(Comp));
  }catch(e){document.getElementById('root').innerHTML='<pre>렌더 오류: '+e.message+'</pre>';}
})();
</script>`,
      );
    }
    default:
      return doc(BASE_STYLE, `<pre>${escapeHtml(content)}</pre>`);
  }
}
