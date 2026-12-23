"use client";

import { useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Check, Copy, Eye, EyeOff, Loader2 } from "lucide-react";
import { Button, Dialog, Input } from "@/components/ui/primitives";
import type { ApiSuccess } from "@openmake/shared-types";
import { ApiClient, ApiError } from "@/lib/api-client";
import { loginHref } from "@/lib/login-return";

/** 가린 값의 점 개수 — 실제 길이를 드러내지 않는다 */
const MASK = "•".repeat(24);

/** 서버 오류 코드 → 문구 키(apiAccess.view.error.*). 표에 없으면 HTTP 상태로, 그것도 아니면 failed. */
const ERROR_KEYS: Record<string, string> = {
  REAUTH_FAILED: "REAUTH_FAILED",
  REAUTH_REQUIRED: "REAUTH_REQUIRED",
  PASSWORD_REQUIRED: "PASSWORD_REQUIRED",
  REAUTH_LOCKED: "REAUTH_LOCKED",
  KEY_INACTIVE: "notRevealable",
  KEY_EXPIRED: "notRevealable",
  KEY_NOT_REVEALABLE: "notRevealable",
};

function errorKey(e: unknown): string {
  if (!(e instanceof ApiError)) return "failed";
  const code = (e.body as { error?: { code?: string } } | undefined)?.error?.code;
  return (code && ERROR_KEYS[code]) || (e.status === 429 ? "rateLimited" : "failed");
}

/**
 * 발급한 키 값 다시 보기 — 비밀번호 확인 → 값(기본은 가림).
 * 값과 비밀번호는 이 컴포넌트의 상태에만 있다. 부모는 닫을 때 언마운트해 함께 지운다(open 을 false 로 두고 남기지 말 것).
 */
export function ViewKeyDialog({
  keyId,
  name,
  copied,
  onCopy,
  onClose,
}: {
  keyId: string;
  name: string;
  copied: boolean;
  onCopy: (value: string) => void;
  onClose: () => void;
}) {
  const t = useTranslations("apiAccess");
  const [password, setPassword] = useState("");
  const [value, setValue] = useState<string | null>(null);
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const reveal = async (withPassword: boolean) => {
    if (busy) return;
    setBusy(true);
    setError(null);
    try {
      const res = await ApiClient.post<ApiSuccess<{ key: string }>>(
        `/api/api-keys/${encodeURIComponent(keyId)}/reveal`,
        withPassword ? { password } : {},
      );
      setValue(res.data.key);
    } catch (e) {
      setError(errorKey(e));
    } finally {
      setPassword("");
      setBusy(false);
    }
  };

  return (
    <Dialog open onClose={onClose} title={t("view.title", { name })}>
      {value === null ? (
        <form
          className="space-y-3"
          onSubmit={(e) => {
            e.preventDefault();
            if (password) void reveal(true);
          }}
        >
          <p className="text-sm text-fg-2">{t("view.description")}</p>
          <Input
            type="password"
            autoComplete="current-password"
            aria-label={t("view.password")}
            placeholder={t("view.password")}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
          />
          {error && (
            <p role="alert" className="text-sm text-danger">
              {t(`view.error.${error}`)}
            </p>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" variant="outline" onClick={onClose}>
              {t("view.cancel")}
            </Button>
            <Button type="submit" disabled={!password || busy}>
              {busy && <Loader2 className="h-4 w-4 animate-spin" />}
              {t("view.submit")}
            </Button>
          </div>
          <div className="space-y-2 border-t border-border pt-3 text-xs text-muted">
            <p>{t("view.oauthHint")}</p>
            <div className="flex flex-wrap items-center gap-3">
              <Link href={loginHref("/api-access")} className="font-medium text-accent hover:underline">
                {t("view.signInAgain")}
              </Link>
              <button
                type="button"
                onClick={() => void reveal(false)}
                disabled={busy}
                className="font-medium text-accent hover:underline disabled:opacity-40"
              >
                {t("view.withoutPassword")}
              </button>
            </div>
          </div>
        </form>
      ) : (
        <div className="space-y-3">
          <code
            data-testid="api-key-value"
            className="block overflow-x-auto rounded-md border border-border bg-surface-2 px-3 py-2 font-mono text-xs text-fg"
          >
            {shown ? value : MASK}
          </code>
          <p className="text-xs text-muted">{t("view.closeNote")}</p>
          <div className="flex justify-end gap-2">
            <Button size="sm" variant="outline" onClick={() => setShown((s) => !s)}>
              {shown ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
              {shown ? t("view.hide") : t("view.show")}
            </Button>
            <Button size="sm" variant="outline" onClick={() => onCopy(value)}>
              {copied ? <Check className="h-3.5 w-3.5" /> : <Copy className="h-3.5 w-3.5" />}
              {copied ? t("reveal.copied") : t("reveal.copyKey")}
            </Button>
            <Button size="sm" onClick={onClose}>
              {t("reveal.dismiss")}
            </Button>
          </div>
        </div>
      )}
    </Dialog>
  );
}
