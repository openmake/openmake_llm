/**
 * @module lib/password-rules
 * @description 새 비밀번호의 규칙. 가입과 비밀번호 변경이 서버에 보내기 전에 먼저 보고 어긋난 것을 알린다.
 *
 * 서버의 `PASSWORD_POLICY`(apps/api/src/config/runtime-limits-context.ts)와 같은 규칙이다. 막는 것은 서버이고,
 * 둘이 갈리면 apps/api/src/__tests__/web/password-rules.test.ts 가 실패한다. 첫 설정(`/setup`)은 서버의 규칙이 달라 이것을 쓰지 않는다.
 */
import { useTranslations } from "next-intl";
import type { PasswordRule } from "@openmake/shared-types";
import { useServerText } from "./server-error-text";

export const PASSWORD_MIN_LENGTH = 8;
/** 서버가 특수문자로 세는 글자 전부 — `~` 나 `€` 는 들어 있지 않다 */
export const PASSWORD_SYMBOLS = "!@#$%^&*()_+-=[]{};':\"\\|,.<>/?";

const RULES: Record<PasswordRule, (password: string) => boolean> = {
  length: (p) => p.length >= PASSWORD_MIN_LENGTH,
  uppercase: (p) => /[A-Z]/.test(p),
  lowercase: (p) => /[a-z]/.test(p),
  digit: (p) => /[0-9]/.test(p),
  special: (p) => [...p].some((c) => PASSWORD_SYMBOLS.includes(c)),
};

/** 어긋난 규칙들. 모두 맞으면 빈 배열 */
export const missingPasswordRules = (password: string): PasswordRule[] =>
  (Object.keys(RULES) as PasswordRule[]).filter((rule) => !RULES[rule](password));

/** 새 비밀번호 칸의 도움말과, 보내기 전에 찾은 오류 */
export function usePasswordRules() {
  const t = useTranslations("settings.password");
  const serverText = useServerText();
  return {
    hint: t("newHint", { symbols: PASSWORD_SYMBOLS }),
    /** 모자란 것을 알리는 글, 규칙에 맞으면 null. 서버가 같은 까닭으로 거절할 때의 문구를 그대로 쓴다 */
    problem(password: string): string | null {
      const rules = missingPasswordRules(password);
      return rules.length > 0 ? serverText({ code: "PASSWORD_POLICY", message: "", params: { rules, minLength: PASSWORD_MIN_LENGTH } }) : null;
    },
  };
}
