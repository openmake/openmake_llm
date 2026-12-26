"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { ArrowRight, LoaderCircle } from "lucide-react";
import { ApiClient } from "@/lib/api-client";
import { gaEvent, GA_EVENTS } from "@/lib/analytics";
import { EXTERNAL_LINKS, policyUrl } from "@/lib/external-links";
import { fieldChange, NO_FORM_ERRORS, useFormErrors, type FormErrors, type FormShape } from "@/lib/form-errors";
import { usePasswordRules } from "@/lib/password-rules";
import { AuthField } from "@/components/auth/auth-field";
import { Button } from "@/components/ui/primitives";

type Field = "username" | "email" | "password" | "birthDate";
const FORM: FormShape<Field> = {
  fields: { username: "text", email: "email", password: "password", birthDate: "date" },
  reasons: { EMAIL_INVALID: "email", EMAIL_ALREADY_REGISTERED: "email", PASSWORD_POLICY: "password", GUARDIAN_EMAIL_REQUIRED: "birthDate" },
};

/** 동의 문구의 문서 이름 — 운영자가 주소를 설정했으면 새 탭으로 여는 링크다 */
function PolicyName({ href, children }: { href: string | null; children: React.ReactNode }) {
  if (!href) return <span className="font-medium text-fg">{children}</span>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="font-medium text-fg underline underline-offset-2">
      {children}
    </a>
  );
}

export default function RegisterPage() {
  const t = useTranslations("auth.register");
  const locale = useLocale();
  const formErrors = useFormErrors(FORM);
  const passwordRules = usePasswordRules();
  const router = useRouter();
  const [username, setUsername] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [birthDate, setBirthDate] = useState("");
  const [agreedToTerms, setAgreedToTerms] = useState(false);
  const [agreedToPrivacy, setAgreedToPrivacy] = useState(false);
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState<FormErrors<Field>>(NO_FORM_ERRORS);
  const change = fieldChange(setErrors);

  const submit = async () => {
    if (!agreedToTerms || !agreedToPrivacy) {
      setErrors({ banner: t("agreementRequired"), fields: {} });
      return;
    }
    const problem = passwordRules.problem(password);
    if (problem) {
      setErrors({ banner: null, fields: { password: problem } });
      return;
    }
    setLoading(true);
    setErrors(NO_FORM_ERRORS);
    try {
      await ApiClient.post("/api/auth/register", {
        username,
        email,
        password,
        birthDate,
        agreedToTerms: true,
        agreedToPrivacy: true,
      });
      gaEvent(GA_EVENTS.signUp, { method: "password" });
      router.push("/login");
    } catch (err) {
      setErrors(formErrors(err, t("registerFailed")));
    } finally {
      setLoading(false);
    }
  };

  return (
    <div className="grid min-h-dvh place-items-center bg-app px-4">
      <div className="w-full max-w-sm">
        <div className="mb-7 flex flex-col items-center text-center">
          <div className="grid h-12 w-12 place-items-center rounded-xl bg-accent text-xl font-bold text-accent-fg shadow-2">
            O
          </div>
          <h1 className="mt-4 text-2xl font-bold text-fg">OpenMake.Ai</h1>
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
            <div role="alert" className="mb-4 rounded-md bg-danger-soft px-3 py-2 text-xs text-danger">
              {errors.banner}
            </div>
          )}

          <AuthField
            label={t("nameLabel")}
            error={errors.fields.username}
            type="text"
            required
            value={username}
            onChange={change("username", setUsername)}
            placeholder={t("namePlaceholder")}
          />

          <AuthField
            label={t("emailLabel")}
            error={errors.fields.email}
            className="mt-4"
            type="email"
            required
            value={email}
            onChange={change("email", setEmail)}
            placeholder="you@example.com"
          />

          <AuthField
            label={t("passwordLabel")}
            hint={passwordRules.hint}
            error={errors.fields.password}
            className="mt-4"
            type="password"
            autoComplete="new-password"
            required
            value={password}
            onChange={change("password", setPassword)}
            placeholder="••••••••"
          />

          <AuthField
            label={t("birthDateLabel")}
            error={errors.fields.birthDate}
            className="mt-4"
            type="date"
            required
            value={birthDate}
            onChange={change("birthDate", setBirthDate)}
          />

          <div className="mt-4 space-y-2.5">
            <label className="flex items-start gap-2.5 text-xs text-fg-2">
              <input
                type="checkbox"
                checked={agreedToTerms}
                onChange={(e) => setAgreedToTerms(e.target.checked)}
                className="mt-0.5 shrink-0 accent-[var(--accent)]"
              />
              <span>
                {t.rich("agreeTerms", {
                  b: (chunks) => <PolicyName href={policyUrl(EXTERNAL_LINKS.terms, locale)}>{chunks}</PolicyName>,
                })}{" "}
                <span className="text-danger">*</span>
              </span>
            </label>
            <label className="flex items-start gap-2.5 text-xs text-fg-2">
              <input
                type="checkbox"
                checked={agreedToPrivacy}
                onChange={(e) => setAgreedToPrivacy(e.target.checked)}
                className="mt-0.5 shrink-0 accent-[var(--accent)]"
              />
              <span>
                {t.rich("agreePrivacy", {
                  b: (chunks) => <PolicyName href={policyUrl(EXTERNAL_LINKS.privacy, locale)}>{chunks}</PolicyName>,
                })}{" "}
                <span className="text-danger">*</span>
              </span>
            </label>
          </div>

          <Button type="submit" disabled={loading} className="mt-5 w-full">
            {loading ? (
              <LoaderCircle className="h-4 w-4 animate-spin" />
            ) : (
              <>
                {t("submit")} <ArrowRight className="h-4 w-4" />
              </>
            )}
          </Button>

          <p className="mt-4 text-center text-xs text-muted">
            {t("haveAccount")}{" "}
            <Link href="/login" className="font-medium text-accent hover:underline">
              {t("signIn")}
            </Link>
          </p>
        </form>
      </div>
    </div>
  );
}
