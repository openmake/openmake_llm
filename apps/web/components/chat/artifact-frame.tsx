"use client";

import { useEffect, useRef } from "react";
import { useTranslations } from "next-intl";
import { loadArtifactShell } from "@/lib/artifact-frame-shell";

/**
 * 아티팩트 라이브 렌더용 샌드박스 iframe.
 *
 * 🔒 sandbox="allow-scripts" 만 부여하고 allow-same-origin 은 **절대** 부여하지 않는다.
 *    → iframe 은 null(opaque) origin 으로 격리되어 앱 쿠키/localStorage/부모 DOM 에
 *      접근할 수 없다. (둘을 동시에 주면 샌드박스가 무력화되어 세션 탈취가 가능해진다.)
 *
 * 문서는 srcdoc 이 아니라 아티팩트 셸(`ARTIFACT_FRAME_SHELL.PATH`)에 postMessage 로 넘긴다 — srcdoc 문서는 앱 페이지의
 * CSP 를 물려받지만 셸은 응답 헤더로 자기 CSP 를 가진다(lib/artifact-frame-shell.ts). 셸 응답 CSP 의 sandbox 도
 * allow-same-origin 이 없어, 이 속성과 겹쳐 opaque origin 이 유지된다.
 */
export function ArtifactFrame({ html, title }: { html: string; title?: string }) {
  // 셸은 문서를 한 번만 받으므로 내용이 바뀌면(버전 전환 등) iframe 을 새로 띄운다 — 종전 srcDoc 교체와 같은 효과.
  return <ArtifactShellFrame key={html} html={html} title={title} />;
}

function ArtifactShellFrame({ html, title }: { html: string; title?: string }) {
  const t = useTranslations("artifacts");
  const ref = useRef<HTMLIFrameElement>(null);
  useEffect(() => {
    const frame = ref.current;
    if (!frame) return;
    // src 는 여기서 준다 — 듣기를 먼저 건 뒤 셸을 띄워야 '준비됨'을 놓치지 않는다.
    return loadArtifactShell(window, frame, html);
  }, [html]);
  return (
    <iframe
      ref={ref}
      title={title ?? t("framePreviewTitle")}
      sandbox="allow-scripts allow-popups allow-modals"
      className="h-full w-full border-0 bg-white"
      referrerPolicy="no-referrer"
    />
  );
}
