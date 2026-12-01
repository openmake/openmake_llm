"use client";

import { useEffect, useId, useState } from "react";
import { Loader2 } from "lucide-react";
import { useTranslations } from "next-intl";
import { Badge, Input } from "@/components/ui/primitives";
import { getInstallComponent } from "@/lib/install-api";
import {
  formatSize,
  launchLine,
  type ComponentContent,
  type InstallChange,
  type InstallComponent,
  type InstallInput,
  type InstallMcpServer,
} from "@/lib/install-plan";
import { useCodedText } from "./install-messages";

const CHANGE_TONE: Record<InstallChange | "absent", "success" | "accent" | "neutral"> = {
  new: "success",
  changed: "accent",
  same: "neutral",
  absent: "neutral",
};

/** 설치 전에 읽는 내용 — 스킬·에이전트 본문, MCP 설정, 딸린 파일 */
function ContentView({ planId, componentId }: { planId: string; componentId: string }) {
  const t = useTranslations("install.content");
  const [data, setData] = useState<ComponentContent | null>(null);
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    let live = true;
    getInstallComponent(planId, componentId).then(
      (content) => live && setData(content),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [planId, componentId]);

  if (failed) return <p className="mt-2 text-xs text-danger">{t("failed")}</p>;
  if (!data) {
    return (
      <p role="status" className="mt-2 flex items-center gap-2 text-xs text-muted">
        <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> {t("loading")}
      </p>
    );
  }
  const pre = "mt-2 max-h-72 overflow-auto whitespace-pre-wrap break-words rounded-md border border-border bg-surface-2 p-3 font-mono text-xs text-fg-2";
  return (
    <div>
      <pre tabIndex={0} aria-label={t("bodyOf", { name: data.name })} className={pre}>
        {data.content}
      </pre>
      {data.assets.map((a) => (
        <details key={a.relPath} className="mt-2 text-xs">
          <summary className="cursor-pointer break-all font-mono text-muted">{a.relPath}</summary>
          <pre className={pre}>{a.content}</pre>
        </details>
      ))}
    </div>
  );
}

function InputField({
  input,
  value,
  invalid,
  disabled,
  onValue,
}: {
  input: InstallInput;
  value: string;
  invalid: boolean;
  disabled: boolean;
  onValue: (key: string, value: string) => void;
}) {
  const t = useTranslations("install.inputs");
  const id = useId();
  const mustFill = input.required && !input.satisfied;
  return (
    <div>
      <label htmlFor={id} className="mb-1 flex flex-wrap items-baseline gap-x-2 text-xs font-medium text-fg-2">
        <span className="break-all">{input.title ?? input.key}</span>
        {input.title && input.title !== input.key && <span className="break-all font-mono font-normal text-muted">{input.key}</span>}
        <span className="font-normal text-muted">{mustFill ? t("required") : t("optional")}</span>
      </label>
      <Input
        id={id}
        inputSize="sm"
        type={input.sensitive ? "password" : "text"}
        autoComplete={input.sensitive ? "new-password" : "off"}
        spellCheck={false}
        value={value}
        disabled={disabled}
        required={mustFill}
        aria-invalid={invalid || undefined}
        aria-describedby={input.description ? `${id}-help` : undefined}
        placeholder={input.defaultValue ?? (input.satisfied ? t("saved") : undefined)}
        onChange={(e) => onValue(input.key, e.target.value)}
        className="bg-app font-mono"
      />
      {input.description && (
        <p id={`${id}-help`} className="mt-1 break-words text-xs text-muted">
          {input.description}
        </p>
      )}
    </div>
  );
}

/** MCP 서버에 채울 값 — 꼭 필요한 칸만 펼치고 나머지는 접어 둔다 */
function InputFields({
  server,
  values,
  missingKeys,
  disabled,
  onValue,
}: {
  server: InstallMcpServer;
  values: Readonly<Record<string, string>>;
  missingKeys: ReadonlySet<string>;
  disabled: boolean;
  onValue: (key: string, value: string) => void;
}) {
  const t = useTranslations("install.inputs");
  if (server.inputs.length === 0) return null;
  const field = (input: InstallInput) => (
    <InputField
      key={input.key}
      input={input}
      value={values[input.key] ?? ""}
      invalid={missingKeys.has(input.key)}
      disabled={disabled}
      onValue={onValue}
    />
  );
  const required = server.inputs.filter((i) => i.required);
  const optional = server.inputs.filter((i) => !i.required);
  return (
    <div className="mt-3 space-y-3 rounded-md bg-surface-2 px-3 py-3">
      {required.map(field)}
      {optional.length > 0 && (
        <details open={optional.some((i) => missingKeys.has(i.key)) || undefined}>
          <summary className="cursor-pointer text-xs text-muted">{t("optionalCount", { count: optional.length })}</summary>
          <div className="mt-3 space-y-3">{optional.map(field)}</div>
        </details>
      )}
    </div>
  );
}

function Detail({ component: c }: { component: InstallComponent }) {
  const t = useTranslations("install.component");
  if (c.kind === "mcp") {
    return (
      <>
        <p className="mt-0.5 break-all font-mono text-xs text-fg-2">{launchLine(c)}</p>
        <p className="mt-0.5 text-xs text-muted">
          {c.transport === "stdio" ? t("runsHere") : t("connectsRemote")}
          {c.sandboxNetwork === "none" && ` · ${t("noNetwork")}`}
        </p>
      </>
    );
  }
  const facts = [
    formatSize(c.bytes),
    ...(c.kind === "skill" && c.assets.length > 0 ? [t("assets", { count: c.assets.length })] : []),
    ...(c.kind === "agent" && c.storedName !== c.name ? [t("storedAs", { name: c.storedName })] : []),
  ];
  return (
    <>
      {c.description && <p className="mt-0.5 line-clamp-3 break-words text-xs text-fg-2">{c.description}</p>}
      <p className="mt-0.5 break-words text-xs text-muted">{facts.join(" · ")}</p>
    </>
  );
}

/** 검토 목록의 한 줄 */
export function ComponentRow({
  planId,
  component: c,
  showChange,
  checked,
  disabled,
  values,
  missingKeys,
  onToggle,
  onValue,
}: {
  planId: string;
  component: InstallComponent;
  /** 이미 설치된 것과 비교를 보인다(업데이트) */
  showChange: boolean;
  checked: boolean;
  disabled: boolean;
  values: Readonly<Record<string, string>>;
  missingKeys: ReadonlySet<string>;
  onToggle: (id: string) => void;
  onValue: (id: string, key: string, value: string) => void;
}) {
  const t = useTranslations("install.component");
  const text = useCodedText();
  const id = useId();
  const [open, setOpen] = useState(false);
  // 전에 뺀 것은 새로 생긴 것이 아니다
  const change = c.change === "new" && !c.selected ? "absent" : c.change;

  return (
    <li className="flex items-start gap-3 px-3.5 py-3">
      <input
        id={id}
        type="checkbox"
        checked={checked}
        disabled={disabled || !!c.blocked}
        aria-describedby={c.blocked ? `${id}-blocked` : undefined}
        onChange={() => onToggle(c.id)}
        className="mt-0.5 h-4 w-4 shrink-0 accent-[var(--accent)]"
      />
      <div className="min-w-0 flex-1">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <label htmlFor={id} className="break-all text-sm font-medium text-fg">
            {c.name}
          </label>
          {showChange && <Badge tone={CHANGE_TONE[change]}>{t(`change.${change}`)}</Badge>}
          {c.kind === "skill" && c.fromCommand && <Badge>{t("fromCommand")}</Badge>}
          {c.blocked && <Badge tone="danger">{t("blocked")}</Badge>}
        </div>
        <Detail component={c} />
        {c.blocked && (
          <p id={`${id}-blocked`} className="mt-1 break-words text-xs text-danger">
            {text(c.blocked)}
          </p>
        )}
        {c.notes.map((note, i) => (
          <p key={i} className={`mt-1 break-words text-xs ${c.selected ? "text-muted" : "text-fg-2"}`}>
            {text(note)}
          </p>
        ))}
        <button
          type="button"
          aria-expanded={open}
          onClick={() => setOpen((v) => !v)}
          className="mt-1 text-xs text-accent hover:underline"
        >
          {open ? t("hideContent") : t("showContent")}
        </button>
        {open && <ContentView planId={planId} componentId={c.id} />}
        {c.kind === "mcp" && checked && (
          <InputFields
            server={c}
            values={values}
            missingKeys={missingKeys}
            disabled={disabled}
            onValue={(key, value) => onValue(c.id, key, value)}
          />
        )}
      </div>
    </li>
  );
}
