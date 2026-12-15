"use client";

import { useEffect, useRef } from "react";
import { useTranslations } from "next-intl";
import { loadArtifactShell } from "@/lib/artifact-frame-shell";
import { ARTIFACT_FRAME_SANDBOX } from "@/lib/artifact-frame-csp";

/**
 * 아티팩트 라이브 렌더용 샌드박스 iframe.
 *
 * 🔒 sandbox="allow-scripts" 만 부여하고 allow-same-origin 은 **절대** 부여하지 않는다.
 *    → iframe 은 null(opaque) origin 으로 격리되어 앱 쿠키/localStorage/부모 DOM 에
 *      접근할 수 없다. (둘을 동시에 주면 샌드박스가 무력화되어 세션 탈취가 가능해진다.)
 *
 * 문서는 srcdoc 이 아니라 아티팩트 셸(`ARTIFACT_FRAME_SHELL.PATH`)에 postMessage 로 넘긴다 — srcdoc 문서는 앱 페이지의
 * CSP 를 물려받지만 셸은 응답 헤더로 자기 CSP 를 가진다(lib/artifact-frame-shell.ts · lib/artifact-frame-csp.ts). 셸 응답
 * CSP 의 sandbox 도 allow-same-origin 이 없어, 이 속성과 겹쳐 opaque origin 이 유지된다. 외부 요청은 셸 CSP 가 신뢰 CDN 으로 좁힌다.
 *
 * `onBlockedHostsChange` — 주면 셸 CSP 에 막힌 외부 자원의 호스트 목록(걸러 낸 글자)을 받는다. 새 문서를 띄울 때·내릴 때 빈
 * 목록으로 되돌린다. 아티팩트 스크립트가 흉내 낼 수 있는 값이라 **표시에만** 쓴다.
 */
export function ArtifactFrame({
  html,
  title,
  onBlockedHostsChange,
}: {
  html: string;
  title?: string;
  onBlockedHostsChange?: (hosts: string[]) => void;
}) {
  // 셸은 문서를 한 번만 받으므로 내용이 바뀌면(버전 전환 등) iframe 을 새로 띄운다 — 종전 srcDoc 교체와 같은 효과.
  return <ArtifactShellFrame key={html} html={html} title={title} onBlockedHostsChange={onBlockedHostsChange} />;
}

function ArtifactShellFrame({
  html,
  title,
  onBlockedHostsChange,
}: {
  html: string;
  title?: string;
  onBlockedHostsChange?: (hosts: string[]) => void;
}) {
  const t = useTranslations("artifacts");
  const ref = useRef<HTMLIFrameElement>(null);
  // 부모가 매 렌더 새 함수를 줘도 셸을 다시 띄우지 않도록 최신 콜백은 ref 로 읽는다.
  const onBlockedRef = useRef(onBlockedHostsChange);
  useEffect(() => {
    onBlockedRef.current = onBlockedHostsChange;
  });
  const reportsBlocked = onBlockedHostsChange !== undefined;
  useEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    // src 는 여기서 준다 — 듣기를 먼저 건 뒤 셸을 띄워야 '준비됨'을 놓치지 않는다.
    if (!reportsBlocked) return loadArtifactShell(window, frame, html);
    onBlockedRef.current?.([]);
    const stop = loadArtifactShell(window, frame, html, (hosts) => onBlockedRef.current?.(hosts));
    return () => {
      stop();
      onBlockedRef.current?.([]);
    };
  }, [html, reportsBlocked]);
  return (
    <iframe
      ref={ref}
      title={title ?? t("framePreviewTitle")}
      sandbox={ARTIFACT_FRAME_SANDBOX}
      className="h-full w-full border-0 bg-white"
      referrerPolicy="no-referrer"
    />
  );
}
