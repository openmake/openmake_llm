"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useLocale, useTranslations } from "next-intl";
import { ArrowRight, LoaderCircle } from "lucide-react";
import { AuthField } from "@/components/auth/auth-field";
import { ConsentFields, NO_CONSENT } from "@/components/auth/consent-fields";
import { Button } from "@/components/ui/primitives";
import { gaEvent, GA_EVENTS } from "@/lib/analytics";
import { ApiClient, ApiError } from "@/lib/api-client";
import { fieldChange, NO_FORM_ERRORS, useFormErrors, type FormErrors, type FormShape } from "@/lib/form-errors";

type Field = "birthDate";
const FORM: FormShape<Field> = { fields: { birthDate: "date" }, reasons: { GUARDIAN_EMAIL_REQUIRED: "birthDate" } };
const SIGNUP_API = "/api/auth/oauth/signup";
const PROVIDER_NAMES: Record<string, string> = { google: "Google", github: "GitHub", kakao: "Kakao" };

/** 이어 갈 가입이 없다 */
const isGone = (e: unknown) => e instanceof ApiError && e.status === 404;

interface Pending {
  /** 낼 때 되돌려 보낸다 — 다른 창에서 새로 시작한 가입을 이 화면이 마치지 않게 */
  id: string;
  provider: string;
  /** 제공자가 이메일을 주지 않았으면 null */
  email: string | null;
}

/**
 * 소셜 첫 가입 확인 — Google·GitHub·Kakao 로 처음 들어온 사람에게 나이와 약관 동의를 받는다.
 * 누구인지는 서버가 맡아 두었고(HttpOnly 쿠키), 여기서 보내는 것은 생년월일과 동의뿐이다. 마치면 서버가 준 주소로 간다 —
 * 웹이면 앱 화면, iOS 앱·웹 SSO 로 시작했으면 그곳이다.
 */
export default function SocialSignupPage() {
  const t = useTranslations("auth.socialSignup");
  const tr = useTranslations("auth.register");
  const tl = useTranslations("auth.login");
  const locale = useLocale();
  const formErrors = useFormErrors(FORM);
  /** loading: 읽는 중, gone: 진행 중인 가입이 없다(만료·이미 마침·다른 창에서 새로 시작), failed: 읽지 못했다 */
  const [pending, setPending] = useState<Pending | "loading" | "gone" | "failed">("loading");
  /** 로그인을 시작한 곳(앱·자매 서비스). 웹이면 null */
  const [client, setClient] = useState<string | null>(null);
  const [birthDate, setBirthDate] = useState("");
  const [consent, setConsent] = useState(NO_CONSENT);
  const [loading, setLoading] = useState(false);
  const [errors, setErrors] = useState<FormErrors<Field>>(NO_FORM_ERRORS);
  const change = fieldChange(setErrors);

  useEffect(() => {
    const from = new URLSearchParams(window.location.search).get("client");
    setClient(from && /^[a-z][a-z0-9_-]{0,31}$/.test(from) ? from : null);
    let current = true;
    void (async () => {
      try {
        const r = await ApiClient.get<{ data: Pending }>(SIGNUP_API);
        if (current) setPending(r.data);
      } catch (err) {
        if (current) setPending(isGone(err) ? "gone" : "failed");
      }
    })();
    return () => { current = false; };
  }, []);

  const submit = async () => {
    if (typeof pending === "string") return;
    if (!consent.terms || !consent.privacy) {
      setErrors({ banner: tr("agreementRequired"), fields: {} });
      return;
    }
    setLoading(true);
    setErrors(NO_FORM_ERRORS);
    try {
      const r = await ApiClient.post<{ data: { next: string } }>(SIGNUP_API, {
        id: pending.id,
        birthDate,
        agreedToTerms: true,
        agreedToPrivacy: true,
        consentLocale: locale,
      });
      gaEvent(GA_EVENTS.signUp, { method: pending.provider });
      // 로그인 쿠키를 받은 뒤의 첫 화면이거나 앱·자매 서비스 주소다 — 전체 이동이 필요하다. 이동이 끝날 때까지 단추를 잠가 둔다.
      window.location.assign(r.data.next);
    } catch (err) {
      setLoading(false);
      if (isGone(err)) setPending("gone");
      else if (err instanceof ApiError && err.status === 409) setErrors({ banner: tl("oauthAccountConflict"), fields: {} });
      else if (err instanceof ApiError && err.status >= 500) setErrors({ banner: tr("registerFailed"), fields: {} });
      else setErrors(formErrors(err, tr("registerFailed")));
    }
  };

  // 앱의 로그인 창에는 앱으로 돌아가는 로그인 화면이 없다 — 창을 닫고 앱에서 다시 시작한다
  const backToLogin = client === "ios" ? null : (
    <Link href={client ? `/login?client=${encodeURIComponent(client)}` : "/login"} className="font-medium text-accent hover:underline">{t("backToLogin")}</Link>
  );

  return (
    <div className="grid min-h-dvh place-items-center bg-app px-4">
      <div className="w-full max-w-sm">
        <div className="mb-7 flex flex-col items-center text-center">
          <div className="grid h-12 w-12 place-items-center rounded-xl bg-accent text-xl font-bold text-accent-fg shadow-2">O</div>
          <h1 className="mt-4 text-2xl font-bold text-fg">{t("title")}</h1>
          {typeof pending !== "string" && (
            <p className="mt-1 text-sm text-muted">
              {t("subtitle", { provider: PROVIDER_NAMES[pending.provider] ?? pending.provider })}
            </p>
          )}
        </div>

        {pending === "loading" ? (
          <LoaderCircle role="status" aria-label={t("loading")} className="mx-auto h-5 w-5 animate-spin text-muted" />
        ) : typeof pending === "string" ? (
          <div className="rounded-xl border border-border bg-surface p-6 text-center shadow-2">
            <p role="alert" className="text-sm text-fg-2">{t(pending === "gone" ? "expired" : "loadFailed")}</p>
            {backToLogin && <p className="mt-4 text-sm">{backToLogin}</p>}
          </div>
        ) : (
          <form
            onSubmit={(e) => {
              e.preventDefault();
              void submit();
            }}
            className="rounded-xl border border-border bg-surface p-6 shadow-2"
          >
            {errors.banner && (
              <div role="alert" className="mb-4 rounded-md bg-danger-soft px-3 py-2 text-xs text-danger">{errors.banner}</div>
            )}
            {pending.email && <p className="mb-4 break-all text-sm font-medium text-fg">{pending.email}</p>}
            <AuthField
              label={tr("birthDateLabel")}
              error={errors.fields.birthDate}
              type="date"
              required
              value={birthDate}
              onChange={change("birthDate", setBirthDate)}
            />
            <ConsentFields value={consent} onChange={setConsent} />
            <Button type="submit" disabled={loading} className="mt-5 w-full">
              {loading ? <LoaderCircle className="h-4 w-4 animate-spin" /> : <>{tr("submit")} <ArrowRight className="h-4 w-4" /></>}
            </Button>
            {backToLogin && <p className="mt-4 text-center text-xs text-muted">{t("notNow")} {backToLogin}</p>}
          </form>
        )}
      </div>
    </div>
  );
}
