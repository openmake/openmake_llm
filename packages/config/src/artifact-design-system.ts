/**
 * 아티팩트 디자인 시스템 런타임 — react 아티팩트가 앱의 디자인 시스템(Astryx, `@astryxdesign/*`)을 import 하면
 * 채팅 미리보기와 공유 뷰어가 이 런타임(React 19 + 디자인 시스템 + 테마 CSS·서체)을 iframe 에 실어 그린다.
 *
 * 런타임은 `infra/artifact-runtime/build.mjs` 가 설치된 node_modules 에서 묶는다(판은 package-lock 이 고정).
 * 웹은 빌드 전 단계(`apps/web` prebuild·predev)가 `public/<WEB_BASE_PATH>` 에, 공유 뷰어는 `fetch-vendor.sh` 가
 * `<뷰어 데이터>/vendor` 에 둔다. 파일 이름·전역 이름은 그 스크립트와 뷰어 bootstrap.js 에도 있다 — 바꿀 때 함께
 * 바꾼다(`infra/artifact-runtime/runtime.test.mjs` 가 맞춰 본다).
 */
export const ARTIFACT_DESIGN_RUNTIME = {
  /** 웹 앱이 런타임을 서빙하는 경로(Next public 아래). */
  WEB_BASE_PATH: "/artifact-runtime",
  JS_FILE: "astryx-runtime.js",
  CSS_FILE: "astryx-runtime.css",
  /** 런타임이 iframe 전역에 두는 객체 이름 — `render(code, mount, Babel)` 를 가진다. */
  GLOBAL: "OMK_ARTIFACT_RUNTIME",
} as const;

/** 코드가 디자인 시스템 모듈을 가리키는지 — 문자열 리터럴로 `@astryxdesign/` 를 쓰면 그렇다(import·require 모두). */
export const ARTIFACT_DESIGN_SYSTEM_IMPORT = /["'`]@astryxdesign\//;

/** react 아티팩트 코드가 디자인 시스템 런타임으로 그려야 하는 코드인지. */
export function usesArtifactDesignSystem(code: string | null | undefined): boolean {
  return typeof code === "string" && ARTIFACT_DESIGN_SYSTEM_IMPORT.test(code);
}
