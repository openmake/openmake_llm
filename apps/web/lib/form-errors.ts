/**
 * @module lib/form-errors
 * @description 서버가 거절한 까닭을 양식의 칸 옆과 위에 나눠 붙인다. 글은 화면의 다른 오류와 같은 길(`lib/server-error-text`)로 옮긴다.
 *
 * 칸 하나의 일이면(이미 있는 이메일, 규칙에 맞지 않는 비밀번호, 형식이 틀린 값) 그 칸 옆에 적는다.
 * 그 밖의 까닭과, 양식에 없는 값이 틀렸거나 칸 옆의 글로 다 말하지 못할 때는 양식 위에도 적는다.
 */
import { useCallback, type ChangeEvent, type Dispatch, type SetStateAction } from "react";
import { useTranslations } from "next-intl";
import type { ApiErrorReason, InvalidField } from "@openmake/shared-types";
import { useRequestErrorText } from "@/lib/error-text";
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

/** 칸의 `onChange` — 값을 바꾸고 그 칸의 오류를 지운다 */
export function fieldChange<F extends string>(setErrors: Dispatch<SetStateAction<FormErrors<F>>>) {
  return (field: F, setValue: (value: string) => void) => (e: ChangeEvent<HTMLInputElement>) => {
    setValue(e.target.value);
    setErrors((prev) => (prev.fields[field] === undefined ? prev : { ...prev, fields: { ...prev.fields, [field]: undefined } }));
  };
}

export function useFormErrors<F extends string>(form: FormShape<F>): (e: unknown, fallback: string) => FormErrors<F> {
  const errorText = useRequestErrorText();
  const t = useTranslations("serverErrors.field");
  return useCallback((e: unknown, fallback: string): FormErrors<F> => {
    /** 무엇을 고치면 되는지 칸 옆에 다 말할 수 있으면 그 글. 서버만 까닭을 아는 지적(`custom` 등)이면 null */
    const specific = ({ issue, minimum, maximum }: InvalidField, kind: FieldKind): string | null =>
      issue === "too_small" && minimum === 1 ? t("required")
        : issue === "too_small" && minimum !== undefined ? t("tooShort", { minimum })
        : issue === "too_big" && maximum !== undefined ? t("tooLong", { maximum })
        : issue === "invalid_format" && kind !== "text" ? t(`format.${kind}`)
        : null;

    const { reason, fields: invalid } = serverErrorReason(e);
    const whole = errorText(e, fallback);
    const place = reason === null ? undefined : form.reasons?.[reason as ApiErrorReason];
    if (place) return { banner: null, fields: { [place]: whole } as Partial<Record<F, string>> };

    const inForm = (f: InvalidField): f is InvalidField & { field: F } => Object.hasOwn(form.fields, f.field);
    const fields: Partial<Record<F, string>> = {};
    let allSaid = reason === INVALID_FIELDS && invalid.length > 0;
    for (const item of invalid) {
      const said = inForm(item) ? specific(item, form.fields[item.field]) : null;
      if (said === null) allSaid = false;
      else fields[item.field as F] ??= said;
    }
    for (const { field } of invalid.filter(inForm)) fields[field] ??= t("format.text");
    return { banner: allSaid ? null : whole, fields };
  }, [errorText, form, t]);
}
