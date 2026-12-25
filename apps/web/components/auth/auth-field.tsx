import { useId } from "react";
import { FieldError } from "@/components/ui/field-error";
import { cn } from "@/lib/utils";

/** 로그인 · 가입 · 첫 실행 설정의 입력 한 칸 — 이름, 입력, 도움말, 그 칸의 오류. `className` 은 칸 전체에 붙는다(위 여백) */
export function AuthField({ label, hint, error, className, ...input }: {
  label: string;
  hint?: string;
  error?: string;
} & Omit<React.InputHTMLAttributes<HTMLInputElement>, "id">) {
  const id = useId();
  const describedBy = [error && `${id}-error`, hint && `${id}-hint`].filter(Boolean).join(" ");
  return (
    <div className={className}>
      <label htmlFor={id} className="block text-xs font-medium text-fg-2">{label}</label>
      <input
        {...input}
        id={id}
        aria-invalid={error ? true : undefined}
        aria-describedby={describedBy || undefined}
        className={cn(
          "mt-1.5 w-full rounded-md border bg-surface px-3 py-2 text-sm text-fg outline-none transition placeholder:text-muted focus:border-accent focus:ring-2 focus:ring-[var(--accent-ring)]",
          error ? "border-danger" : "border-border",
        )}
      />
      <FieldError id={`${id}-error`}>{error}</FieldError>
      {hint && <p id={`${id}-hint`} className="mt-1 text-[11px] text-faint">{hint}</p>}
    </div>
  );
}
