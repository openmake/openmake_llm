import { useLocale, useTranslations } from "next-intl";
import { EXTERNAL_LINKS, policyUrl } from "@/lib/external-links";

export interface Consent {
  terms: boolean;
  privacy: boolean;
}
export const NO_CONSENT: Consent = { terms: false, privacy: false };

/** 동의 문구의 문서 이름 — 운영자가 주소를 설정했으면 새 탭으로 여는 링크다 */
function PolicyName({ href, children }: { href: string | null; children: React.ReactNode }) {
  if (!href) return <span className="font-medium text-fg">{children}</span>;
  return (
    <a href={href} target="_blank" rel="noopener noreferrer" className="font-medium text-fg underline underline-offset-2">
      {children}
    </a>
  );
}

/** 약관·처리방침 동의 두 칸 — 이메일 가입과 소셜 첫 가입이 같이 쓴다 */
export function ConsentFields({ value, onChange }: { value: Consent; onChange: (next: Consent) => void }) {
  const t = useTranslations("auth.register");
  const locale = useLocale();
  const rows = [
    ["terms", "agreeTerms", EXTERNAL_LINKS.terms],
    ["privacy", "agreePrivacy", EXTERNAL_LINKS.privacy],
  ] as const;
  return (
    <div className="mt-4 space-y-2.5">
      {rows.map(([key, message, address]) => (
        <label key={key} className="flex items-start gap-2.5 text-xs text-fg-2">
          <input
            type="checkbox"
            checked={value[key]}
            onChange={(e) => onChange({ ...value, [key]: e.target.checked })}
            className="mt-0.5 shrink-0 accent-[var(--accent)]"
          />
          <span>
            {t.rich(message, { b: (chunks) => <PolicyName href={policyUrl(address, locale)}>{chunks}</PolicyName> })}{" "}
            <span className="text-danger">*</span>
          </span>
        </label>
      ))}
    </div>
  );
}
