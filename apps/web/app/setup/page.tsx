"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { useTranslations } from "next-intl";
import { ArrowRight, LoaderCircle, CheckCircle2 } from "lucide-react";
import Image from "next/image";
import { ApiClient } from "@/lib/api-client";
import { fieldChange, NO_FORM_ERRORS, useFormErrors, type FormErrors, type FormShape } from "@/lib/form-errors";
import { AuthField } from "@/components/auth/auth-field";
import { Button } from "@/components/ui/primitives";
import type { ApiSuccess } from "@openmake/shared-types";

interface SetupStatus {
  setupNeeded: boolean;
  defaults?: { llmBaseUrl: string };
}

type Field = "adminEmail" | "adminPassword" | "llmBaseUrl" | "llmApiKey";
const FORM: FormShape<Field> = { fields: { adminEmail: "email", adminPassword: "password", llmBaseUrl: "text", llmApiKey: "text" } };

/**
 * 첫 실행 셋업 마법사 — admin 0명일 때만 유효한 일회성 페이지.
 * 관리자 계정 생성 + LLM 게이트웨이(선택) 설정. 완료/불필요 시 /login 으로 이동.
 */
export default function SetupPage() {
  const t = useTranslations("setup");
  const formErrors = useFormErrors(FORM);
  const router = useRouter();
  const [checking, setChecking] = useState(true);
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [passwordConfirm, setPasswordConfirm] = useState("");
  const [llmBaseUrl, setLlmBaseUrl] = useState("");
  const [llmApiKey, setLlmApiKey] = useState("");
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState<FormErrors<Field>>(NO_FORM_ERRORS);
  const change = fieldChange(setErrors);
  const [done, setDone] = useState(false);

  useEffect(() => {
    void (async () => {
      try {
        const r = await ApiClient.get<ApiSuccess<SetupStatus>>("/api/setup/status");
        if (!r?.data?.setupNeeded) {
          router.replace("/login");
          return;
        }
        setLlmBaseUrl(r.data.defaults?.llmBaseUrl ?? "");
      } catch {
        /* status 확인 실패 시 폼은 남겨두고 제출 시 서버가 판정 */
      } finally {
        setChecking(false);
      }
    })();
  }, [router]);

  const submit = async () => {
    if (password !== passwordConfirm) {
      setErrors({ banner: t("passwordMismatch"), fields: {} });
      return;
    }
    setLoading(true);
    setErrors(NO_FORM_ERRORS);
    try {
      await ApiClient.post("/api/setup", {
        adminEmail: email,
        adminPassword: password,
        ...(llmBaseUrl.trim() ? { llmBaseUrl: llmBaseUrl.trim() } : {}),
        ...(llmApiKey.trim() ? { llmApiKey: llmApiKey.trim() } : {}),
      });
      setDone(true);
    } catch (err) {
      setErrors(formErrors(err, t("failed")));
    } finally {
      setLoading(false);
    }
  };

  if (checking) {
    return (
      <div className="grid min-h-dvh place-items-center bg-app">
        <LoaderCircle className="h-6 w-6 animate-spin text-muted" aria-hidden />
      </div>
    );
  }

  if (done) {
    return (
      <div className="grid min-h-dvh place-items-center bg-app px-4">
        <div className="w-full max-w-sm rounded-xl border border-border bg-surface p-6 text-center shadow-2">
          <CheckCircle2 className="mx-auto h-10 w-10 text-success" aria-hidden />
          <h1 className="mt-3 text-xl font-bold text-fg">{t("doneTitle")}</h1>
          <p className="mt-1 text-sm text-muted">{t("doneDesc")}</p>
          <Button className="mt-5 w-full" onClick={() => router.push("/login")}>
            {t("goLogin")} <ArrowRight className="h-4 w-4" />
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="grid min-h-dvh place-items-center bg-app px-4 py-8">
      <div className="w-full max-w-sm">
        <div className="mb-7 flex flex-col items-center text-center">
          <Image src="/logo.svg" alt="OpenMake" width={48} height={48}
            className="h-12 w-12 rounded-xl object-contain" priority />
          <h1 className="mt-4 text-2xl font-bold text-fg">{t("title")}</h1>
          <p className="mt-1 text-sm text-muted">{t("subtitle")}</p>
        </div>

        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submit();
          }}
          className="rounded-xl border border-border bg-surface p-6 shadow-2"
        >
          {errors.banner && (
            <div className="mb-4 rounded-md bg-danger-soft px-3 py-2 text-xs text-danger" role="alert">
              {errors.banner}
            </div>
          )}

          <h2 className="text-sm font-semibold text-fg">{t("adminSection")}</h2>

          <AuthField className="mt-3" label={t("emailLabel")} error={errors.fields.adminEmail}
            type="email" required value={email} onChange={change("adminEmail", setEmail)}
            placeholder="admin@example.com" />

          <AuthField className="mt-4" label={t("passwordLabel")} hint={t("passwordHint")} error={errors.fields.adminPassword}
            type="password" required value={password} onChange={change("adminPassword", setPassword)}
            placeholder="••••••••" autoComplete="new-password" />

          <AuthField className="mt-3" label={t("passwordConfirmLabel")}
            type="password" required value={passwordConfirm}
            onChange={(e) => setPasswordConfirm(e.target.value)}
            placeholder="••••••••" autoComplete="new-password" />

          <div className="my-5 h-px bg-border" />

          <h2 className="text-sm font-semibold text-fg">{t("llmSection")}</h2>
          <p className="mt-1 text-[11px] text-faint">{t("llmOptionalHint")}</p>

          <AuthField className="mt-3" label={t("llmBaseUrlLabel")} error={errors.fields.llmBaseUrl}
            type="url" value={llmBaseUrl} onChange={change("llmBaseUrl", setLlmBaseUrl)}
            placeholder="http://127.0.0.1:13401" />

          <AuthField className="mt-4" label={t("llmApiKeyLabel")} error={errors.fields.llmApiKey}
            type="password" value={llmApiKey} onChange={change("llmApiKey", setLlmApiKey)}
            placeholder="sk-..." autoComplete="off" />

          <Button type="submit" disabled={loading} className="mt-6 w-full">
            {loading ? (
              <LoaderCircle className="h-4 w-4 animate-spin" />
            ) : (
              <>
                {t("submit")} <ArrowRight className="h-4 w-4" />
              </>
            )}
          </Button>
        </form>
      </div>
    </div>
  );
}
