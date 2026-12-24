/** 소셜 로그인 제공자의 표시 이름 — 로그인 화면의 단추와 설정의 연결된 로그인이 함께 쓴다. 상표라 번역하지 않는다 */
export const OAUTH_PROVIDER_LABELS = { google: "Google", github: "GitHub", kakao: "Kakao" } as const;

export type OAuthProvider = keyof typeof OAUTH_PROVIDER_LABELS;

/** 이 화면이 모르는 제공자(서버가 먼저 더한 것)는 id 를 그대로 보인다 */
export function oauthProviderLabel(provider: string): string {
  return Object.hasOwn(OAUTH_PROVIDER_LABELS, provider) ? OAUTH_PROVIDER_LABELS[provider as OAuthProvider] : provider;
}
