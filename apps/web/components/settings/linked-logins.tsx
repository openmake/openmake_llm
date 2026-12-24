"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { Loader2 } from "lucide-react";
import type { ApiSuccess } from "@openmake/shared-types";
import { FieldRow } from "@/components/settings/field-row";
import { Button } from "@/components/ui/primitives";
import { ApiClient, ApiError } from "@/lib/api-client";
import { confirmDialog } from "@/lib/confirm-dialog";
import { useDateFormat } from "@/lib/date-format";
import { useErrorText } from "@/lib/error-text";
import { oauthProviderLabel } from "@/lib/oauth-providers";
import { cn } from "@/lib/utils";

interface LinkedLogin {
  provider: string;
  connectedAt: string;
  /** 끊어도 계정에 들어올 길이 남는가 — 단추를 고르는 데만 쓴다. 허용 판정은 끊을 때 서버가 다시 한다 */
  canDisconnect: boolean;
}

/** 비밀번호를 정하면 끊을 수 있는지가 바뀐다 — 비밀번호 칸이 저장한 뒤 이 키를 다시 읽게 한다 */
export const LINKED_LOGINS_KEY = ["auth", "identities"];
const IDENTITIES_PATH = "/api/auth/identities";

/** 설정 → 보안의 연결된 로그인 — 내 계정에 붙은 소셜 로그인을 보고 끊는다 */
export function LinkedLogins() {
  const t = useTranslations("settings.linkedLogins");
  const errorText = useErrorText();
  const queryClient = useQueryClient();
  const { dayTime } = useDateFormat();
  const [now] = useState(() => new Date());
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<{ text: string; ok: boolean } | null>(null);
  const { data: logins, isPending } = useQuery({
    queryKey: LINKED_LOGINS_KEY,
    queryFn: async () => (await ApiClient.get<ApiSuccess<{ identities: LinkedLogin[] }>>(IDENTITIES_PATH, { redirectOnUnauthorized: false })).data.identities,
    gcTime: 0,
  });

  async function disconnect(provider: string) {
    const name = oauthProviderLabel(provider);
    if (!(await confirmDialog({ message: t("confirm", { provider: name }), confirmLabel: t("disconnect"), tone: "danger" }))) return;
    setBusy(provider);
    setMessage(null);
    try {
      await ApiClient.del(`${IDENTITIES_PATH}/${encodeURIComponent(provider)}`);
      setMessage({ text: t("disconnected", { provider: name }), ok: true });
    } catch (err) {
      const code = err instanceof ApiError ? (err.body as { error?: { code?: string } } | null)?.error?.code : undefined;
      const text = code === "LAST_LOGIN_METHOD" ? t("lastMethod") : err instanceof ApiError ? t("failed") : errorText(err, t("failed"));
      setMessage({ text, ok: false });
    } finally {
      // 거절됐어도 다시 읽는다 — 다른 탭에서 이미 끊었거나 비밀번호가 바뀐 경우다
      await queryClient.invalidateQueries({ queryKey: LINKED_LOGINS_KEY });
      setBusy(null);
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
      {!logins?.length ? (
        <p className="py-4 text-[13px] leading-[1.45] text-muted">{logins ? t("empty") : t("loadFailed")}</p>
      ) : (
        logins.map(({ provider, connectedAt, canDisconnect }) => (
          <FieldRow
            inline
            key={provider}
            headingLevel={4}
            title={oauthProviderLabel(provider)}
            description={[t("connectedAt", { date: dayTime(connectedAt, now) }), ...(canDisconnect ? [] : [t("lastMethod")])].join(" ")}
          >
            <Button
              variant="outline"
              aria-label={t("disconnectAria", { provider: oauthProviderLabel(provider) })}
              onClick={() => void disconnect(provider)}
              disabled={!canDisconnect || busy !== null}
              className="border-danger/40 text-danger hover:bg-danger-soft"
            >
              {busy === provider && <Loader2 className="h-4 w-4 animate-spin" />}
              {t("disconnect")}
            </Button>
          </FieldRow>
        ))
      )}
    </>
  );
}
