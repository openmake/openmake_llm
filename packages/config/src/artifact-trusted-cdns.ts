/**
 * 아티팩트가 외부에서 불러올 수 있는 신뢰 CDN — 웹 미리보기 셸(apps/web `lib/artifact-frame-csp.ts`)과
 * 공개 뷰어(apps/api `config/artifact-viewer.ts`)가 함께 쓰는 **단일 출처**다. 두 곳에 목록을 따로 두면 한쪽만 고쳐진다.
 *
 * 같은 env(`ARTIFACT_VIEWER_TRUSTED_CDNS`, 공백 구분)로 두 곳을 함께 덮어쓴다. API 는 기동 때, 웹은 next.config 가
 * 빌드(dev 는 기동) 때 읽는다 — 웹은 값을 바꾸면 다시 빌드해야 한다.
 */
export const ARTIFACT_TRUSTED_CDNS = {
  /** 덮어쓰기 env 이름. */
  ENV: "ARTIFACT_VIEWER_TRUSTED_CDNS",
  /** 기본 목록 — 아티팩트 안내문(apps/api `prompts/artifact-guide.ts`)이 권하는 라이브러리 CDN 세 곳. */
  DEFAULTS: ["https://cdnjs.cloudflare.com", "https://unpkg.com", "https://cdn.jsdelivr.net"],
} as const;

/** 출처 항목은 눈에 보이는 ASCII 만(제어 문자·비ASCII 없음). */
const PRINTABLE_ASCII = /^[!-~]+$/;
/** CSP 정책 문자열을 깨는 글자 — 지시어 구분 `;` · 정책 구분 `,` · 키워드 따옴표. */
const POLICY_SEPARATORS = /[;,'"]/;

/**
 * env 값(공백 구분)을 신뢰 CDN 목록으로. 비었거나 없으면 기본 목록.
 * 정책 문자열에 그대로 들어가므로 구분 글자·제어 문자가 든 항목은 뺀다(다른 지시어를 끼워 넣지 못하게).
 */
export function parseArtifactTrustedCdns(raw: string | null | undefined): string[] {
  if (!raw || !raw.trim()) return [...ARTIFACT_TRUSTED_CDNS.DEFAULTS];
  return raw.split(/\s+/).filter((source) => PRINTABLE_ASCII.test(source) && !POLICY_SEPARATORS.test(source));
}
