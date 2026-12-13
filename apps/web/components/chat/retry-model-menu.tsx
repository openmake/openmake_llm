"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { Popover } from "@astryxdesign/core/Popover";
import { ChevronDown } from "lucide-react";
import { useAppStore } from "@/lib/store";
import { useChatModels } from "@/lib/use-chat-models";
import { cn } from "@/lib/utils";
import { ModelMenuList } from "./model-menu";

/**
 * 오류 안내의 "다른 모델로"(시안 v2 L14) — 입력창 모델 팝오버(E7)와 같은 목록에서 고르면 같은 질문을 그 모델로 **이번 한 번만**
 * 다시 보낸다(onChoose → 재생성 경로에 모델을 실어 보낸다). 고르기만 한다 — 저장한 기본 모델(PUT preferences) · store.selectedModel 은
 * 바꾸지 않는다. 체크 표시는 방금 실패한 요청이 쓴 모델(selectedModel)이다.
 */
export function RetryModelMenu({ onChoose }: { onChoose: (modelId: string) => void }) {
  const t = useTranslations("chat.activity");
  const { data: modelsData } = useChatModels();
  const current = useAppStore((s) => s.selectedModel);
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");

  const close = () => {
    setOpen(false);
    setQuery("");
  };

  return (
    <Popover
      isOpen={open}
      onOpenChange={(next) => (next ? setOpen(true) : close())}
      content={
        <ModelMenuList
          modelsData={modelsData}
          current={current}
          query={query}
          onQueryChange={setQuery}
          onChoose={(modelId) => {
            close();
            onChoose(modelId);
          }}
          notice={
            <p data-retry-model-hint="" className="px-2 pb-1 pt-0.5 text-xs leading-snug text-muted">
              {t("otherModelHint")}
            </p>
          }
        />
      }
      placement="above"
      alignment="start"
      width={290}
      padding={1}
      label={t("otherModelMenu")}
      hasCloseButton={false}
    >
      <button
        type="button"
        data-retry-other-model=""
        aria-expanded={open}
        // 시안 .x-btn.ghost.sm — 28px · 13px, 테두리 · 바탕 없음(터치 44px). "자세히" 와 같은 모양
        className={cn(
          "inline-flex min-h-7 items-center gap-1 rounded-md px-2.5 text-[13px] font-medium text-fg-2 transition hover:bg-[var(--color-overlay-hover)] hover:text-fg pointer-coarse:min-h-11",
          open && "bg-[var(--color-overlay-hover)] text-fg",
        )}
      >
        {t("otherModel")}
        <ChevronDown aria-hidden className="h-3.5 w-3.5" />
      </button>
    </Popover>
  );
}
