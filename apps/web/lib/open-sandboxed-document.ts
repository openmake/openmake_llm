/**
 * 작업 산출물(HTML/SVG)을 새 탭에서 안전하게 연다.
 *
 * 🔒 blob: URL 은 앱 origin 을 물려받아 산출물 속 스크립트가 CSRF 쿠키를 읽고
 *    자격 증명 포함 fetch 를 할 수 있다. 그래서 새 창에는 sandbox iframe 하나만 담은
 *    셸 문서를 쓰고, 그 iframe 은 아티팩트 셸(`ARTIFACT_FRAME_SHELL.PATH`)을 띄워 본문을 postMessage 로 받는다
 *    (lib/artifact-frame-shell.ts — 채팅 미리보기와 같은 경로). allow-same-origin 은 **절대** 주지 않는다
 *    (components/chat/artifact-frame.tsx 와 같은 원칙) → iframe 은 opaque origin 이다.
 *    새 창(about:blank)은 앱 origin·앱 CSP 를 물려받으므로 그 창에는 스크립트를 두지 않는다 — '준비됨' 듣기와 문서 전달은
 *    이 창(앱)의 코드가 새 창 객체에 걸어 한다.
 */
import { loadArtifactShell } from "./artifact-frame-shell";

const SANDBOXED_MIMES = new Set(["text/html", "image/svg+xml"]);
// 텍스트 종류(blob 경로)의 URL 해제 지연 — 기존 agent-tasks 화면 값과 같다.
const BLOB_REVOKE_DELAY_MS = 60_000;
// 새 창 레이아웃 — 인라인 <style> 은 새 창이 물려받는 앱 CSP(style-src)에 막힐 수 있어 CSSOM 으로 준다(CSSOM 은 CSP 대상이 아니다).
const POPUP_PAGE_STYLE = "margin:0;height:100%";
const POPUP_FRAME_STYLE = "border:0;width:100%;height:100%;display:block;background:#fff";

function escapeHtmlAttr(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

/**
 * sandbox iframe 하나만 담은 새 창 문서(스크립트·인라인 스타일 없음). iframe 의 src 는 loadArtifactShell 이 듣기를 건 뒤에 준다.
 * html·svg 모두 셸이 HTML 파서로 그린다 — 인라인 SVG 는 HTML 안에서 그대로 그려진다. title 은 HTML 이스케이프한다.
 */
export function buildSandboxShellHtml(title: string): string {
  const safeTitle = escapeHtmlAttr(title);
  return (
    "<!doctype html><html><head><meta charset=\"utf-8\">" +
    `<title>${safeTitle}</title>` +
    "</head><body>" +
    `<iframe sandbox="allow-scripts allow-popups" referrerpolicy="no-referrer" title="${safeTitle}"></iframe>` +
    "</body></html>"
  );
}

/** HTML/SVG 는 sandbox 셸로, 그 밖의 텍스트 종류는 종전 blob 경로로 새 탭에 연다. */
export function openSandboxedDocument(content: string, mime: string, title: string): void {
  if (!SANDBOXED_MIMES.has(mime)) {
    const url = URL.createObjectURL(new Blob([content], { type: `${mime};charset=utf-8` }));
    window.open(url, "_blank", "noopener");
    setTimeout(() => URL.revokeObjectURL(url), BLOB_REVOKE_DELAY_MS);
    return;
  }
  // 'noopener' 를 주면 window.open 이 null 을 돌려줘 셸을 쓸 수 없다 → 연 직후 opener 를 끊는다.
  const win = window.open("", "_blank");
  if (!win) return;
  win.opener = null;
  win.document.open();
  win.document.write(buildSandboxShellHtml(title));
  win.document.close();
  const frame = win.document.querySelector("iframe");
  if (!frame) return;
  win.document.documentElement.style.cssText = POPUP_PAGE_STYLE;
  win.document.body.style.cssText = POPUP_PAGE_STYLE;
  frame.style.cssText = POPUP_FRAME_STYLE;
  // 셸은 '준비됨'을 자기 부모(새 창)로 보낸다 — 새 창 객체에 듣기를 건다. 새 창이 닫히면 듣기도 함께 사라진다.
  loadArtifactShell(win, frame, content);
}
