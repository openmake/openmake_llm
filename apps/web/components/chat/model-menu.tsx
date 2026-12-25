"use client";

import { useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useQueryClient } from "@tanstack/react-query";
import { Popover } from "@astryxdesign/core/Popover";
import { AlertTriangle, ArrowUpRight, Check, ChevronDown, Columns2, Search } from "lucide-react";
import { saveMyPreferences } from "@/lib/my-preferences";
import type { ModelsPayload } from "@/lib/models-api";
import { describeRequestFailure, requestFailureText } from "@/lib/request-failure";
import { useModelUnavailableText } from "@/lib/model-unavailable";
import { notify } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { modelProviderLabel, orderedProviders } from "@/components/model-picker";

/** 모델 비교 화면 — 팝오버 바닥 줄 "모델 비교로 열기" */
export const MODEL_COMPARE_HREF = "/compare";

/** 항목 — 시안 .x-pop .mi: 줄 높이 36(터치 44) · 점 7 · 이름 13/500 + 작은 설명 */
const ITEM =
  "flex min-h-9 w-full items-center gap-2.5 rounded-[var(--radius-element)] px-2 py-1.5 text-left text-[13px] text-fg outline-none transition-colors hover:bg-[var(--color-overlay-hover)] focus-visible:bg-[var(--color-overlay-hover)] focus-visible:outline-solid focus-visible:outline-2 focus-visible:outline-offset-[-2px] focus-visible:outline-accent pointer-coarse:min-h-11";
const HEAD = "px-2 pb-1 pt-2 text-xs font-medium text-muted";

/**
 * 모델 목록(시안 v2 X.modelMenu 의 몸통): 찾기 · 자동 · 공급자별 목록. 고르면 onChoose 만 부른다 — 저장할지는 쓰는 쪽이 정한다
 * (입력창 칩은 기본 모델 저장, 오류 안내의 "다른 모델로"(L14)는 이번 한 번만 그 모델로 다시 보내기).
 * ↑↓ · Home · End 로 항목 사이를 옮긴다(찾기 칸에서 ↓ 는 첫 항목으로). notice · footer 의 링크도 같은 순서에 든다.
 */
export function ModelMenuList({
  modelsData,
  current,
  onChoose,
  disabled = false,
  query,
  onQueryChange,
  notice,
  footer,
}: {
  modelsData: ModelsPayload | undefined;
  /** 지금 고른 값 — 'default' 는 자동 */
  current: string;
  onChoose: (modelId: string) => void;
  disabled?: boolean;
  query: string;
  onQueryChange: (query: string) => void;
  /** 목록 맨 위 한 줄(저장한 모델을 못 쓰는 사유 · 안내) */
  notice?: ReactNode;
  /** 바닥 줄(모델 비교로 열기 등) */
  footer?: ReactNode;
}) {
  const t = useTranslations("composer.modelMenu");
  const tComposer = useTranslations("composer");
  const tSettings = useTranslations("settings");
  const unavailableText = useModelUnavailableText();
  const listRef = useRef<HTMLDivElement>(null);

  const models = useMemo(() => modelsData?.models ?? [], [modelsData]);
  const defaultName = useMemo(() => {
    const id = modelsData?.defaultModel;
    if (!id) return null;
    return models.find((m) => m.modelId === id)?.name ?? id.split(":").slice(1).join(":");
  }, [models, modelsData?.defaultModel]);
  const q = query.trim().toLowerCase();
  const matches = (name: string, id: string) => !q || name.toLowerCase().includes(q) || id.toLowerCase().includes(q);
  const groups = useMemo(
    () =>
      orderedProviders(models)
        .map((provider) => ({
          provider,
          label: modelProviderLabel(provider, tSettings("modelGroup.local")),
          items: models.filter((m) => m.provider === provider && matches(m.name, m.modelId)),
        }))
        .filter((g) => g.items.length > 0),
    // matches 는 q 로만 바뀐다
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [models, q, tSettings],
  );
  const autoVisible = matches(tComposer("modelAuto"), "default");
  const selected = current || "default";

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
    const items = Array.from(listRef.current?.querySelectorAll<HTMLElement>("[data-model-option], a[href]") ?? []);
    if (items.length === 0) return;
    const inSearch = (e.target as HTMLElement).tagName === "INPUT";
    if (inSearch && (e.key === "Home" || e.key === "End")) return;
    e.preventDefault();
    const at = items.indexOf(document.activeElement as HTMLElement);
    const next =
      e.key === "Home" ? 0
        : e.key === "End" ? items.length - 1
          : e.key === "ArrowDown" ? (at + 1) % items.length
            : at <= 0 ? items.length - 1 : at - 1;
    items[next]?.focus();
  };

  const option = (modelId: string, name: string, dotClass: string, sub?: string) => {
    const on = modelId === selected;
    return (
      <button
        key={modelId}
        type="button"
        data-model-option={modelId}
        aria-pressed={on}
        disabled={disabled}
        onClick={() => onChoose(modelId)}
        className={cn(ITEM, "disabled:opacity-50", on && "bg-[var(--color-overlay-hover)]")}
      >
        <span aria-hidden className={cn("h-[7px] w-[7px] shrink-0 rounded-full", dotClass)} />
        <span className="min-w-0 flex-1">
          <span className="block truncate font-medium">{name}</span>
          {sub && <small className="block truncate text-xs text-muted">{sub}</small>}
        </span>
        {on && <Check className="h-[15px] w-[15px] shrink-0 text-accent" aria-hidden />}
      </button>
    );
  };

  return (
    <div ref={listRef} onKeyDown={onKeyDown} data-model-menu="" className="flex max-h-[min(60vh,28rem)] flex-col">
      <div className="px-1 pb-1.5 pt-1">
        <label className="flex h-8 items-center gap-2 rounded-[var(--radius-element)] border border-border bg-surface px-2.5 text-[13px] focus-within:border-accent pointer-coarse:h-11">
          <Search className="h-[15px] w-[15px] shrink-0 text-muted" aria-hidden />
          <input
            type="search"
            value={query}
            onChange={(e) => onQueryChange(e.target.value)}
            placeholder={t("search")}
            aria-label={t("search")}
            data-autofocus=""
            className="min-w-0 flex-1 bg-transparent text-fg outline-none placeholder:text-muted"
          />
        </label>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto px-1">
        {notice}
        {autoVisible && (
          <div role="group" aria-label={t("autoHeading")}>
            <p className={HEAD} aria-hidden>
              {t("autoHeading")}
            </p>
            {option("default", tComposer("modelAuto"), "bg-m-auto", defaultName ? t("autoNow", { model: defaultName }) : t("autoHint"))}
          </div>
        )}
        {groups.map((g) => (
          <div key={g.provider} role="group" aria-label={g.label}>
            <p className={HEAD} aria-hidden>
              {g.label}
            </p>
            {g.items.map((m) => option(m.modelId, m.name, "bg-m-default", unavailableText(m) ?? (m.isFree ? t("free") : undefined)))}
          </div>
        ))}
        {!autoVisible && groups.length === 0 && <p className="px-2 py-3 text-[13px] text-muted">{t("noMatch")}</p>}
      </div>
      {footer}
    </div>
  );
}

/**
 * 입력창의 모델 칩 → 모델 팝오버(시안 v2 X.modelMenu, E7): 찾기 · 자동 · 공급자별 목록 · 모델 비교로 열기.
 * 목록은 입력창이 이미 받는 채팅 모델 목록(fetchModels chatOnly) 그대로, 고르면 설정의 기본 모델과 같은 길로 저장한다
 * (PUT /api/users/me/preferences { defaultModel } → ["models"] 다시 받기 → default-model-sync 가 store 에 반영). 서버 · 저장 의미는 그대로.
 * 저장한 모델을 못 써 자동으로 답하는 중이면(서버 판정) 맨 위에 그 사유를 두고 설정으로 잇는다.
 */
export function ModelChipMenu({
  modelsData,
  current,
  chipName,
  chipTitle,
  isAuto,
  fallbackText,
  settingsHref,
  onLeave,
}: {
  modelsData: ModelsPayload | undefined;
  /** 지금 고른 값 — 저장한 기본 모델(서버 판정의 saved), 모르면 store.selectedModel. 'default' 는 자동 */
  current: string;
  /** 칩 글자(자동이면 "자동 · 서버 기본 모델") */
  chipName: string;
  chipTitle: string;
  isAuto: boolean;
  /** 자동으로 대신 답하는 중이면 그 사유(서버 판정) */
  fallbackText: string | null;
  settingsHref: string;
  /** 다른 화면으로 떠나기 전에(쓰던 글을 들고 간다) */
  onLeave: () => void;
}) {
  const t = useTranslations("composer.modelMenu");
  const tComposer = useTranslations("composer");
  const tSettings = useTranslations("settings");
  const tFailure = useTranslations("requestFailure");
  const queryClient = useQueryClient();
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const [saving, setSaving] = useState(false);
  const selected = current || "default";

  const close = () => {
    setOpen(false);
    setQuery("");
  };

  const choose = async (modelId: string) => {
    if (saving) return;
    if (modelId === selected) {
      close();
      return;
    }
    setSaving(true);
    try {
      await saveMyPreferences({ defaultModel: modelId });
      await queryClient.invalidateQueries({ queryKey: ["models"] });
      close();
    } catch (error) {
      notify({ tone: "error", message: tSettings("saveFailed"), detail: requestFailureText(describeRequestFailure(error), tFailure) });
    } finally {
      setSaving(false);
    }
  };

  const content = (
    <ModelMenuList
      modelsData={modelsData}
      current={selected}
      onChoose={(modelId) => void choose(modelId)}
      disabled={saving}
      query={query}
      onQueryChange={setQuery}
      notice={
        fallbackText && (
          <Link
            href={settingsHref}
            onClick={onLeave}
            className="mb-1 flex items-start gap-2 rounded-[var(--radius-element)] bg-warn-soft px-2 py-1.5 text-xs leading-snug text-warn hover:underline"
          >
            <AlertTriangle className="mt-px h-3.5 w-3.5 shrink-0" aria-hidden />
            <span>{fallbackText}</span>
          </Link>
        )
      }
      footer={
        <div className="mx-1 mt-1 border-t border-border pt-1">
          <Link href={MODEL_COMPARE_HREF} onClick={onLeave} className={ITEM} data-model-compare="">
            <Columns2 className="h-4 w-4 shrink-0 text-fg-2" aria-hidden />
            <span className="min-w-0 flex-1 truncate">{t("compare")}</span>
            <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-muted" aria-hidden />
          </Link>
        </div>
      }
    />
  );

  return (
    <Popover
      isOpen={open}
      onOpenChange={(next) => (next ? setOpen(true) : close())}
      content={content}
      placement="above"
      alignment="end"
      width={290}
      padding={1}
      label={t("label")}
      hasCloseButton={false}
    >
      <button
        type="button"
        data-model-chip=""
        title={chipTitle}
        aria-label={tComposer("modelChipLabel", { model: chipName })}
        aria-expanded={open}
        // 시안 .x-cb.model — 13px · 점 7 · 사이 7. 좁은 폭(<sm)에서는 숨긴다(시안 v2 모바일 컴포저에 모델 칩이 없다)
        className={cn(
          "hidden h-8 max-w-[13rem] items-center gap-[7px] rounded-full px-2.5 text-[13px] font-medium text-fg-2 transition hover:bg-surface-2 hover:text-fg sm:inline-flex pointer-coarse:h-11",
          open && "bg-surface-2 text-fg",
        )}
      >
        {fallbackText ? (
          <AlertTriangle className="h-3 w-3 shrink-0 text-warn" aria-hidden />
        ) : (
          <span aria-hidden className={cn("h-[7px] w-[7px] shrink-0 rounded-full", isAuto ? "bg-m-auto" : "bg-m-default")} />
        )}
        <span className="truncate">{chipName}</span>
        <ChevronDown className="h-3 w-3 shrink-0 text-muted" aria-hidden />
      </button>
    </Popover>
  );
}
