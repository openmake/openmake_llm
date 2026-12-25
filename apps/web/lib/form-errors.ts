/**
 * @module lib/form-errors
 * @description 서버가 거절한 까닭을 양식의 칸 옆과 위에 나눠 붙인다. 글은 화면의 다른 오류와 같은 길(`lib/server-error-text`)로 옮긴다.
 *
 * 칸 하나의 일이면(이미 있는 이메일, 규칙에 맞지 않는 비밀번호, 형식이 틀린 값) 그 칸 옆에 적는다.
 * 그 밖의 까닭과, 양식에 없는 값이 틀렸을 때는 양식 위에 적는다.
 */
import { useCallback } from "react";
import { useTranslations } from "next-intl";
import type { ApiErrorReason, InvalidField } from "@openmake/shared-types";
import { useErrorText } from "@/lib/error-text";
import { serverErrorReason } from "@/lib/server-error-text";

/** 칸의 갈래 — 형식이 틀렸을 때 무엇을 넣으라고 할지 정한다 */
type FieldKind = "text" | "email" | "date" | "password";

/** 모듈 상수로 둔다(그릴 때마다 새로 만들지 않는다) */
export interface FormShape<F extends string> {
  /** 서버에 보내는 값의 이름 → 갈래 */
  fields: Record<F, FieldKind>;
  /** 칸 하나의 일인 까닭 → 그 칸 */
  reasons?: Partial<Record<ApiErrorReason, F>>;
}

export interface FormErrors<F extends string> {
  /** 양식 위의 글 */
  banner: string | null;
  fields: Partial<Record<F, string>>;
}

export const NO_FORM_ERRORS = { banner: null, fields: {} };

const INVALID_FIELDS: ApiErrorReason = "INVALID_FIELDS";

export function useFormErrors<F extends string>(form: FormShape<F>): (e: unknown, fallback: string) => FormErrors<F> {
  const errorText = useErrorText();
  const t = useTranslations("serverErrors.field");
  return useCallback((e: unknown, fallback: string): FormErrors<F> => {
    const { reason, fields: invalid } = serverErrorReason(e);
    const whole = errorText(e, fallback);
    const place = reason === null ? undefined : form.reasons?.[reason as ApiErrorReason];
    if (place) return { banner: null, fields: { [place]: whole } as Partial<Record<F, string>> };
    if (reason !== INVALID_FIELDS) return { banner: whole, fields: {} };

    const inForm = (f: InvalidField): f is InvalidField & { field: F } => Object.hasOwn(form.fields, f.field);
    const fields: Partial<Record<F, string>> = {};
    for (const item of invalid.filter(inForm)) {
      const { field, issue, minimum, maximum } = item;
      const kind: FieldKind = form.fields[field];
      fields[field] ??= issue === "too_small" && minimum === 1 ? t("required")
        : issue === "too_small" && minimum !== undefined ? t("tooShort", { minimum })
        : issue === "too_big" && maximum !== undefined ? t("tooLong", { maximum })
        : issue === "invalid_format" ? t(`format.${kind}`)
        : t("format.text");
    }
    return { banner: invalid.length > 0 && invalid.every(inForm) ? null : whole, fields };
  }, [errorText, form, t]);
}
