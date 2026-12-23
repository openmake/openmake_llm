"use client";

import { useEffect } from "react";
import { useTranslations } from "next-intl";
import { accountProtectionDetail } from "@/lib/account-protection-notice";
import { ApiClient } from "@/lib/api-client";
import { useAppStore } from "@/lib/store";
import { notify } from "@/lib/toast";

/**
 * 확인하지 않은 보안 알림을 닫을 때까지 남는 토스트로 띄운다. 내용은 서버가 적어 둔 것만 쓴다(주소로는 띄울 수 없다).
 * 닫으면 서버에서도 지우고, 닫지 않았으면 다음에 열 때 다시 보인다. ToastHost 뒤에 둔다(먼저 연결돼 있어야 받는다).
 */
export function AccountProtectionNotice() {
  const t = useTranslations("auth.accountProtection");
  const notice = useAppStore((s) => (s.accountProtection && s.accountProtection.userId === s.auth.currentUser?.id ? s.accountProtection.notice : null));
  useEffect(() => {
    if (!notice) return;
    notify({
      id: "account-protection",
      tone: "error",
      message: t("message"),
      detail: accountProtectionDetail(notice, t),
      onClose: () => {
        useAppStore.setState({ accountProtection: null });
        void ApiClient.del("/api/users/me/account-protection-notice").catch(() => {
          /* 지우지 못했으면 다음에 열 때 다시 보인다 */
        });
      },
    });
  }, [notice, t]);
  return null;
}
