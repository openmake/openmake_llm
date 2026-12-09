/*
 * Artifact Viewer bootstrap — 데이터 아일랜드(#__av_data) 를 읽어 종류별로 렌더.
 * 뷰어 오리진에 self-host (script-src 'self') → 외부요청 0. 인라인 실행 스크립트 0.
 *
 * 지원 종류: svg | mermaid | chart | react | markdown | csv | code
 * (html 종류는 이 파일을 쓰지 않음 — 아티팩트 문서 자체가 페이지)
 */
(function () {
  "use strict";
  var root = document.getElementById("__av_root");
  var dataEl = document.getElementById("__av_data");
  if (!root || !dataEl) return;

  var data;
  try { data = JSON.parse(dataEl.textContent || "{}"); }
  catch (e) { return fail("데이터 파싱 실패: " + e.message); }

  var kind = data.kind || "code";
  var content = data.content || "";

  function fail(msg) {
    var pre = document.createElement("pre");
    pre.style.cssText = "color:#b91c1c;white-space:pre-wrap;padding:12px;background:#fef2f2;border-radius:8px";
    pre.textContent = "렌더 오류: " + msg;
    root.appendChild(pre);
  }
  function esc(s) {
    return String(s).replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
  }
  // /vendor 라이브러리 캐시 키 — 파일 이름 → ?v= 값. fetch-vendor.sh 가 이 파일을 vendor 로 옮길 때 아래 자리표시를
  // 고정 판 표에서 나온 값(받아 둔 파일의 sha256 앞자리)으로 채운다. /vendor 는 7일 캐시라 판이 바뀌면 주소가 바뀌어야
  // 이미 본 브라우저도 새 판을 받는다. 저장소 파일 그대로(채우지 않음)면 비어 있어 ?v= 없이 부른다.
  var VENDOR_V = {/*@vendor-v@*/};
  // 동적 <script src="/vendor/..."> 로드 — script-src 'self' 라 허용됨.
  function load(src) {
    return new Promise(function (res, rej) {
      var s = document.createElement("script");
      var v = VENDOR_V[src.replace(/^\/vendor\//, "")];
      s.src = v ? src + "?v=" + v : src; s.onload = res; s.onerror = function () { rej(new Error("로드 실패: " + src)); };
      document.head.appendChild(s);
    });
  }

  try {
    switch (kind) {
      case "svg": {
        var box = document.createElement("div");
        box.style.cssText = "display:grid;place-items:center";
        box.innerHTML = content; // SVG 마크업 (스크립트 아님)
        root.appendChild(box);
        break;
      }
      case "code": {
        var pre = document.createElement("pre");
        pre.style.cssText = "overflow:auto;padding:14px;background:#0f172a;color:#e2e8f0;border-radius:8px;font:13px/1.5 ui-monospace,Menlo,monospace";
        pre.innerHTML = "<code>" + esc(content) + "</code>";
        root.appendChild(pre);
        break;
      }
      case "csv": {
        root.appendChild(renderCsv(content));
        break;
      }
      case "markdown": {
        load("/vendor/marked.min.js").then(function () {
          var div = document.createElement("div");
          div.className = "av-md";
          /* global marked */
          if (window.marked && typeof marked.use === "function") marked.use({ tokenizer: { del: doubleTildeDel } });
          div.innerHTML = (window.marked && (marked.parse ? marked.parse(content) : marked(content))) || esc(content);
          root.appendChild(div);
        }).catch(function (e) { fail(e.message); });
        break;
      }
      case "mermaid": {
        var pre2 = document.createElement("pre");
        pre2.className = "mermaid";
        pre2.textContent = content;
        root.appendChild(pre2);
        load("/vendor/mermaid.min.js").then(function () {
          /* global mermaid */
          mermaid.initialize({ startOnLoad: false, securityLevel: "strict" });
          return mermaid.run({ nodes: [pre2] });
        }).catch(function (e) { fail(e.message); });
        break;
      }
      case "chart": {
        var canvas = document.createElement("canvas");
        root.appendChild(canvas);
        load("/vendor/chart.umd.min.js").then(function () {
          /* global Chart */
          new Chart(canvas, JSON.parse(content));
        }).catch(function (e) { fail("차트: " + e.message); });
        break;
      }
      case "react": {
        var mount = document.createElement("div");
        root.appendChild(mount);
        // 디자인 시스템(Astryx)을 import 하는 아티팩트 — 뷰어 서비스가 페이지에 디자인 시스템 런타임(React 19 + Astryx +
        // 테마 CSS, fetch-vendor.sh 가 vendor 에 빌드)을 실어 둔다. 판정은 @openmake/config ARTIFACT_DESIGN_SYSTEM_IMPORT 와 같다.
        var designRuntime = window.OMK_ARTIFACT_RUNTIME;
        if (/["'`]@astryxdesign\//.test(content)) {
          if (!designRuntime) { fail("react: 디자인 시스템 런타임을 불러오지 못했습니다"); break; }
          load("/vendor/babel.min.js").then(function () {
            designRuntime.render(content, mount, window.Babel);
          }).catch(function (e) { fail("react: " + e.message); });
          break;
        }
        Promise.all([
          load("/vendor/react.production.min.js"),
          load("/vendor/react-dom.production.min.js"),
        ]).then(function () {
          return load("/vendor/babel.min.js");
        }).then(function () {
          /* global Babel, React, ReactDOM */
          // 브라우저 단일파일 — ES import 불가. ① 사용자 import 제거 ② 훅을 전역 React 에서 별칭
          // ③ classic JSX runtime(React.createElement) 강제 — automatic 은 jsx-runtime import 를 삽입해 깨짐.
          // export default 를 변수로 캡처(컴포넌트 이름 무관) + import 제거.
          var src = content.replace(/export\s+default\s+/g, "\n__artifactDefault = ");
          src = src.replace(/^[ \t]*import\s+[^\n;]+;?[ \t]*$/gm, "");
          var prelude = "var __artifactDefault;const {useState,useEffect,useRef,useMemo,useCallback,useContext,useReducer,useLayoutEffect,Fragment,createElement}=React;\n";
          var out = Babel.transform(prelude + src, {
            presets: [["react", { runtime: "classic" }], "typescript"],
            filename: "artifact.tsx",
          }).code;
          var factory = new Function("React", "ReactDOM", out + "\n;return __artifactDefault||(typeof App!=='undefined'?App:null);");
          var Comp = factory(React, ReactDOM);
          if (!Comp) return fail("react: 컴포넌트를 찾을 수 없음 (export default 필요)");
          ReactDOM.createRoot(mount).render(React.createElement(Comp));
        }).catch(function (e) { fail("react: " + e.message); });
        break;
      }
      default:
        fail("미지원 종류: " + kind);
    }
  } catch (e) {
    fail(e && e.message ? e.message : String(e));
  }

  // marked 의 GFM 취소선은 `~한 개~` 도 받아 "3~5개 … 10~20분" 사이를 지운다. 웹(remark-gfm
  // singleTilde:false)과 같게 `~~두 개~~` 만 취소선으로 본다 — 규칙은 marked GFM del 의 `~~?` 를 `~~` 로 좁힌 것.
  // 맞지 않으면 undefined 를 돌려준다(false 면 marked 가 기본 규칙을 다시 돌린다) → 물결표는 글자로 남는다.
  function doubleTildeDel(src) {
    var cap = /^~~(?=[^\s~])((?:\\.|[^\\])*?(?:\\.|[^\s~\\]))~~(?=[^~]|$)/.exec(src);
    if (!cap) return undefined;
    return { type: "del", raw: cap[0], text: cap[1], tokens: this.lexer.inlineTokens(cap[1]) };
  }

  function renderCsv(text) {
    var rows = text.trim().split(/\r?\n/).map(function (line) {
      return line.split(",").map(function (c) { return c.trim(); });
    });
    var table = document.createElement("table");
    table.style.cssText = "border-collapse:collapse;font-size:13px";
    rows.forEach(function (cells, i) {
      var tr = document.createElement("tr");
      cells.forEach(function (c) {
        var cell = document.createElement(i === 0 ? "th" : "td");
        cell.textContent = c;
        cell.style.cssText = "border:1px solid #cbd5e1;padding:5px 9px;text-align:left" + (i === 0 ? ";background:#f1f5f9;font-weight:600" : "");
        tr.appendChild(cell);
      });
      table.appendChild(tr);
    });
    return table;
  }
})();
