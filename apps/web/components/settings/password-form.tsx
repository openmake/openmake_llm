"use client";

import { useId, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2, Save } from "lucide-react";
import type { ApiSuccess } from "@openmake/shared-types";
import { FieldRow } from "@/components/settings/field-row";
import { LINKED_LOGINS_KEY } from "@/components/settings/linked-logins";
import { FieldError } from "@/components/ui/field-error";
import { Button, Input } from "@/components/ui/primitives";
import { ApiClient, ApiError } from "@/lib/api-client";
import { fieldChange, NO_FORM_ERRORS, useFormErrors, type FormErrors, type FormShape } from "@/lib/form-errors";
import { loginHref } from "@/lib/login-return";
import { missingPasswordRules, PASSWORD_MIN_LENGTH, PASSWORD_SYMBOLS } from "@/lib/password-rules";
import { useServerText } from "@/lib/server-error-text";
import { cn } from "@/lib/utils";

/** 서버가 알려 주는 본인 확인 수단(GET /api/auth/password) — 보일 칸을 고르는 데만 쓴다. 허용 판정은 저장할 때 서버가 다시 한다 */
interface PasswordOptions {
  currentPasswordRequired: boolean;
  recentOAuthLogin: boolean;
}

const OPTIONS_KEY = ["auth", "password-options"];
const PASSWORD_PATH = "/api/auth/password";
const RETURN_PATH = "/settings?tab=security";

type Field = "currentPassword" | "newPassword";
const FORM: FormShape<Field> = {
  fields: { currentPassword: "text", newPassword: "password" },
  reasons: { CURRENT_PASSWORD_INCORRECT: "currentPassword", PASSWORD_POLICY: "newPassword" },
};

/** 저장이 거절된 까닭 → 다시 보일 칸과 문구. 표에 없으면 서버 문구를 그대로 보인다 */
const REFUSALS: Record<string, { options: PasswordOptions; message: "verifyExpired" | "currentRequired" }> = {
  REAUTH_REQUIRED: { options: { currentPasswordRequired: false, recentOAuthLogin: false }, message: "verifyExpired" },
  PASSWORD_REQUIRED: { options: { currentPasswordRequired: true, recentOAuthLogin: false }, message: "currentRequired" },
};

/**
 * 설정 → 보안의 비밀번호 칸. 본인 확인 수단에 따라 셋 중 하나를 보인다.
 *  - 비밀번호가 있는 계정, 수단을 알 수 없을 때(조회 실패): 현재 비밀번호 + 새 비밀번호
 *  - 방금 소셜 로그인한 계정: 새 비밀번호만
 *  - 그 밖(비밀번호가 폐기됐거나 소셜 로그인으로 가입): 소셜 로그인으로 다시 확인. 서버가 확인하지 못할 뿐 비밀번호를 아는
 *    사람(관리자가 만들어 준 계정)도 있어 현재 비밀번호로 바꾸는 길을 함께 둔다.
 */
export function PasswordForm() {
  const t = useTranslations("settings");
  const formErrors = useFormErrors(FORM);
  const serverText = useServerText();
  const errorId = useId();
  const queryClient = useQueryClient();
  const { data: options, isPending } = useQuery({
    queryKey: OPTIONS_KEY,
    queryFn: async () => (await ApiClient.get<ApiSuccess<PasswordOptions>>(PASSWORD_PATH, { redirectOnUnauthorized: false })).data,
    // 소셜 로그인을 마친 지 얼마나 됐는지에 달린 값이라 남겨 두지 않는다. 입력하는 중에 칸이 바뀌지 않게 포커스로 다시 묻지도 않는다.
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry: false,
  });
  const [knowsCurrent, setKnowsCurrent] = useState(false);
  const [currentPassword, setCurrentPassword] = useState("");
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  /** 양식 위의 글은 `message` 에 둔다 */
  const [{ fields: fieldErrors }, setErrors] = useState<FormErrors<Field>>(NO_FORM_ERRORS);
  const change = fieldChange(setErrors);

  const confirmed = options?.currentPasswordRequired === false;
  const askCurrent = !confirmed || knowsCurrent;
  const canSet = askCurrent || options.recentOAuthLogin === true;

  async function save() {
    setErrors(NO_FORM_ERRORS);
    if (newPassword !== confirmPassword) {
      setMessage({ text: t("password.mismatch"), ok: false });
      return;
    }
    const rules = missingPasswordRules(newPassword);
    if (rules.length > 0) {
      // 서버가 같은 까닭으로 거절할 때의 문구를 그대로 쓴다
      setErrors({ banner: null, fields: { newPassword: serverText({ code: "PASSWORD_POLICY", message: "", params: { rules, minLength: PASSWORD_MIN_LENGTH } }) } });
      setMessage(null);
      return;
    }
    setSaving(true);
    setMessage(null);
    try {
      await ApiClient.put(PASSWORD_PATH, askCurrent ? { currentPassword, newPassword } : { newPassword });
      setMessage({ text: t("password.changed"), ok: true });
      setCurrentPassword("");
      setNewPassword("");
      setConfirmPassword("");
      setKnowsCurrent(false);
      // 이제 비밀번호가 있는 계정이다
      queryClient.setQueryData<PasswordOptions>(OPTIONS_KEY, { currentPasswordRequired: true, recentOAuthLogin: false });
      void queryClient.invalidateQueries({ queryKey: LINKED_LOGINS_KEY });
    } catch (err) {
      const code = err instanceof ApiError ? (err.body as { error?: { code?: string } } | null)?.error?.code : undefined;
      const refusal = code ? REFUSALS[code] : undefined;
      if (refusal) queryClient.setQueryData<PasswordOptions>(OPTIONS_KEY, refusal.options);
      const { banner, fields } = refusal ? { banner: t(`password.${refusal.message}`), fields: {} } : formErrors(err, t("password.changeFailed"));
      setErrors({ banner: null, fields });
      setMessage(banner === null ? null : { text: banner, ok: false });
    } finally {
      setSaving(false);
    }
  }

  if (isPending) {
    return (
      <div className="py-4" aria-busy="true">
        <Loader2 className="h-4 w-4 animate-spin text-muted" />
      </div>
    );
  }

  return (
    <>
      {message && (
        <div
          role={message.ok ? "status" : "alert"}
          className={cn("my-4 rounded-md px-3 py-2 text-xs", message.ok ? "bg-success-soft text-success" : "bg-danger-soft text-danger")}
        >
          {message.text}
        </div>
      )}
      {!canSet ? (
        <div className="space-y-4 py-4">
          <p className="text-[13px] leading-[1.45] text-muted">{t("password.verifyHint")}</p>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
            <Link
              href={loginHref(RETURN_PATH)}
              className="inline-flex h-9 items-center justify-center rounded-md border border-border px-4 text-sm font-medium text-fg hover:bg-surface-2 pointer-coarse:h-11"
            >
              {t("password.verify")}
            </Link>
            <button type="button" onClick={() => setKnowsCurrent(true)} className="text-sm font-medium text-accent hover:underline pointer-coarse:h-11">
              {t("password.useCurrent")}
            </button>
          </div>
        </div>
      ) : (
        <>
          {askCurrent ? (
            <FieldRow title={t("password.current")} headingLevel={4}>
              <Input
                type="password"
                autoComplete="current-password"
                aria-label={t("password.current")}
                value={currentPassword}
                onChange={change("currentPassword", setCurrentPassword)}
                placeholder="••••••••"
                aria-invalid={fieldErrors.currentPassword ? true : undefined}
                aria-describedby={fieldErrors.currentPassword ? `${errorId}-current` : undefined}
              />
              <FieldError id={`${errorId}-current`}>{fieldErrors.currentPassword}</FieldError>
            </FieldRow>
          ) : (
            <p className="border-b border-border py-3.5 text-[13px] leading-[1.45] text-muted">{t("password.verified")}</p>
          )}
          <FieldRow title={t("password.new")} description={t("password.newHint", { symbols: PASSWORD_SYMBOLS })} descriptionId={`${errorId}-new-hint`} headingLevel={4}>
            <Input
              type="password"
              autoComplete="new-password"
              aria-label={t("password.new")}
              value={newPassword}
              onChange={change("newPassword", setNewPassword)}
              placeholder="••••••••"
              aria-invalid={fieldErrors.newPassword ? true : undefined}
              aria-describedby={`${fieldErrors.newPassword ? `${errorId}-new ` : ""}${errorId}-new-hint`}
            />
            <FieldError id={`${errorId}-new`}>{fieldErrors.newPassword}</FieldError>
          </FieldRow>
          <FieldRow title={t("password.confirm")} headingLevel={4}>
            <Input
              type="password"
              autoComplete="new-password"
              aria-label={t("password.confirm")}
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
              placeholder="••••••••"
            />
          </FieldRow>
          <div className="py-4">
            <Button onClick={() => void save()} disabled={saving || (askCurrent && !currentPassword) || !newPassword || !confirmPassword}>
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
              {askCurrent ? t("passwordChange.title") : t("password.set")}
            </Button>
          </div>
        </>
      )}
    </>
  );
}
