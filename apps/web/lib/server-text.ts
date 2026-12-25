/**
 * @module lib/server-text
 * @description 코드가 붙은 서버의 글을 화면 언어로 옮기는 규칙 — 서버의 글은 한국어뿐이다.
 *
 * 아는 코드는 번역하고, 모르는 코드면 서버의 글을 그대로 보인다. 한국어 화면에서는 서버의 글이 더 자세해 그것을 쓴다.
 * 설치 화면(`lib/install-plan`)과 화면 전체의 오류 글(`lib/error-text`)이 함께 쓴다.
 */

/** 서버의 글이 적힌 언어 */
const SERVER_TEXT_LOCALE = "ko";
const CODE_RE = /^[A-Z][A-Z0-9_]*$/;

/** 서버의 글이 문장인지 — 오류에는 문장이 아닌 조각이나 외부 서비스의 영어 원문도 온다 */
const SERVER_SENTENCE_RE = /[가-힣](?:니다|세요)/;

export interface CodeTranslator<V> {
  (key: string, values: V): string;
  has(key: string): boolean;
}

/** `usable` — 한국어 화면에서 서버의 글을 그대로 쓸 만한지. 기본은 문장일 때다 */
export function serverOrTranslated<V>(
  t: CodeTranslator<V>, locale: string, { code, message }: { code: string | null; message: string }, values: V, usable: RegExp = SERVER_SENTENCE_RE,
): string {
  const known = code !== null && CODE_RE.test(code) && t.has(code);
  if (known && !(locale === SERVER_TEXT_LOCALE && usable.test(message))) return t(code, values);
  return message;
}
