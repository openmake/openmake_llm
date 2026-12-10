/**
 * 아티팩트 셸(`ARTIFACT_FRAME_SHELL.PATH`, apps/web/public/artifact-frame.html)에 문서를 넘기는 부모 쪽.
 *
 * 종전 srcdoc iframe 은 앱 페이지의 CSP 를 물려받아, 앱에 엄격한 script-src 를 걸면 아티팩트 스크립트가 막혔다
 * (Chromium·WebKit 실측). 셸은 응답 헤더(next.config.ts)로 자기 CSP(sandbox, allow-same-origin 없음)를 가지므로
 * 앱 CSP 와 무관하게 그린다.
 *
 * 순서: 듣기를 먼저 걸고 → iframe src 를 셸로 → 셸이 '준비됨'+포트를 보내면 → 그 iframe 의 창이 보낸 것·type 이 맞을 때만
 * 그 포트로 문서를 **한 번** 보내고 듣기를 멈춘다. 그 뒤 아티팩트 스크립트가 부모로 보내는 메시지는 아무것도 하지 않는다.
 * 내용이 바뀌면 iframe 을 새로 띄워 다시 보낸다(셸은 두 번째 문서를 받지 않는다).
 */
import shellContract from "./artifact-frame-shell.json";

/**
 * 셸 페이지 경로와 메시지 이름(`artifact-frame-shell.json` — next.config.ts 의 셸 헤더 항목도 같은 파일을 읽는다).
 * 셸 HTML 은 정적 파일이라 이 값을 import 할 수 없어 같은 문자열을 쓴다 — 바꿀 때 함께 바꾼다
 * (tests/web/artifact-frame-shell.test.tsx 가 맞춰 본다).
 *   PATH — 셸 페이지(public 아래) · READY_TYPE — 셸 → 부모: 준비됨(+문서를 받을 MessagePort) · DOCUMENT_TYPE — 부모 → 셸(포트): `{ type, html }`
 */
export const ARTIFACT_FRAME_SHELL: Readonly<typeof shellContract> = shellContract;

/** 부모가 셸에서 받는 메시지 중 판정에 쓰는 부분. */
type ShellMessage = Pick<MessageEvent, "source" | "data" | "ports">;

/**
 * 셸의 '준비됨' 메시지면 문서를 보낼 포트를, 아니면 null.
 * 그 iframe 의 창(`frameWindow`)이 보냈고 type 이 맞고 포트가 실려 있을 때만 받는다 — 다른 프레임·아티팩트 스크립트가
 * 보낸 메시지(형식이 같아도 source 가 다르다)는 무시한다.
 */
export function shellReadyPort(event: ShellMessage, frameWindow: Window | null): MessagePort | null {
  if (!frameWindow || event.source !== frameWindow) return null;
  const data: unknown = event.data;
  if (typeof data !== "object" || data === null) return null;
  if ((data as { type?: unknown }).type !== ARTIFACT_FRAME_SHELL.READY_TYPE) return null;
  return event.ports[0] ?? null;
}

/**
 * `frame` 에 셸을 띄우고, 셸이 준비를 알리면 `html` 을 한 번 보낸다. 반환값은 해제 함수(아직 못 보냈으면 듣기를 멈춘다).
 * `listenOn` — 셸이 '준비됨'을 보내는 창, 즉 `frame` 이 들어 있는 창(채팅 패널은 앱 창, 새 탭은 그 탭의 창).
 *
 * 포트로 보내므로 targetOrigin 이 없다. 셸은 opaque origin 이라 origin 으로 받는 쪽을 지정할 수도 없다(창 postMessage 였다면
 * '*' 일 수밖에 없다). 보내는 것은 그 프레임이 그릴 자기 내용뿐이라, 설령 다른 곳에 닿아도 새는 정보가 없다.
 */
export function loadArtifactShell(listenOn: Window, frame: HTMLIFrameElement, html: string): () => void {
  const onMessage = (event: MessageEvent) => {
    const port = shellReadyPort(event, frame.contentWindow);
    if (!port) return;
    listenOn.removeEventListener("message", onMessage);
    port.postMessage({ type: ARTIFACT_FRAME_SHELL.DOCUMENT_TYPE, html });
  };
  // 듣기를 먼저 건다 — src 를 먼저 주면 셸의 '준비됨'이 듣기 전에 올 수 있다.
  listenOn.addEventListener("message", onMessage);
  frame.src = ARTIFACT_FRAME_SHELL.PATH;
  return () => listenOn.removeEventListener("message", onMessage);
}
