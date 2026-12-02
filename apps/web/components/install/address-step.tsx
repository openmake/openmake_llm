"use client";

import { useId, useState } from "react";
import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { Button, Input, Textarea } from "@/components/ui/primitives";
import type { InstallFailure } from "@/lib/install-plan";
import { FailureBox } from "./install-messages";

/** 이 오류면 비공개 원본일 수 있다 — 토큰 칸을 함께 연다 */
const PRIVATE_SOURCE_CODES: ReadonlySet<string> = new Set(["REPO_NOT_FOUND", "GITHUB_RATE_LIMITED", "OCI_AUTH_FAILED"]);

export function maybePrivateSource(failure: InstallFailure | null): boolean {
  return failure?.code != null && PRIVATE_SOURCE_CODES.has(failure.code);
}

/** 비공개 원본 접근용 토큰 — 이번 요청에만 쓰고 저장하지 않는다 */
export function TokenField({ value, busy, onChange }: { value: string; busy: boolean; onChange: (value: string) => void }) {
  const t = useTranslations("install.address");
  const id = useId();
  return (
    <div>
      <label htmlFor={id} className="mb-1 block text-xs font-medium text-fg-2">
        {t("tokenLabel")}
      </label>
      <Input
        id={id}
        type="password"
        autoComplete="off"
        value={value}
        readOnly={busy}
        aria-describedby={`${id}-help`}
        onChange={(e) => onChange(e.target.value)}
        className="bg-app"
      />
      <p id={`${id}-help`} className="mt-1 text-xs text-muted">
        {t("tokenHint")}
      </p>
    </div>
  );
}

/** 설치할 주소 — 한 칸. 여러 줄 설정 JSON·명령도 그대로 붙여 넣는다 */
export function AddressStep({
  address,
  token,
  busy,
  failure,
  onAddress,
  onToken,
  onSubmit,
  onClose,
}: {
  address: string;
  token: string;
  busy: boolean;
  failure: InstallFailure | null;
  onAddress: (value: string) => void;
  onToken: (value: string) => void;
  onSubmit: () => void;
  onClose?: () => void;
}) {
  const t = useTranslations("install.address");
  const tc = useTranslations("install");
  const fieldId = useId();
  const [tokenOpened, setTokenOpened] = useState(false);
  const tokenOpen = tokenOpened || token !== "" || maybePrivateSource(failure);
  const ready = address.trim() !== "" && !busy;

  return (
    <form
      className="space-y-4"
      onSubmit={(e) => {
        e.preventDefault();
        if (ready) onSubmit();
      }}
    >
      <div>
        <label htmlFor={`${fieldId}-address`} className="mb-1 block text-xs font-medium text-fg-2">
          {t("label")}
        </label>
        <Textarea
          id={`${fieldId}-address`}
          rows={2}
          autoFocus={!onClose}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          value={address}
          readOnly={busy}
          placeholder={t("placeholder")}
          aria-describedby={`${fieldId}-help`}
          onChange={(e) => onAddress(e.target.value)}
          onKeyDown={(e) => {
            // 줄바꿈은 Shift+Enter — 한글 조합 중의 Enter 는 확정일 뿐이다
            if (e.key !== "Enter" || e.shiftKey || e.nativeEvent.isComposing) return;
            e.preventDefault();
            if (ready) onSubmit();
          }}
          className="bg-app font-mono"
        />
        <p id={`${fieldId}-help`} className="mt-1 text-xs text-muted">
          {t("help")}
        </p>
      </div>

      {tokenOpen ? (
        <TokenField value={token} busy={busy} onChange={onToken} />
      ) : (
        <button type="button" onClick={() => setTokenOpened(true)} className="text-xs text-accent hover:underline">
          {t("privateToggle")}
        </button>
      )}

      {failure && <FailureBox failure={failure} />}

      <div className="flex justify-end gap-2">
        {onClose && (
          <Button type="button" variant="outline" size="sm" onClick={onClose}>
            {tc("cancel")}
          </Button>
        )}
        <Button type="submit" size="sm" disabled={!ready}>
          {busy && <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" />}
          {busy ? t("checking") : t("submit")}
        </Button>
      </div>
    </form>
  );
}
