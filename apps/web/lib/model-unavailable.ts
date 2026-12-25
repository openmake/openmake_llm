/**
 * @module lib/model-unavailable
 * @description 모델 목록에서 쓸 수 없는 서버 모델의 까닭 — 목록에 붙일 짧은 말이라 어느 언어에서나 `modelUnavailable` 문구를 쓰고, 모르는 코드면 서버의 글을 쓴다.
 */
import { useCallback } from "react";
import { useTranslations } from "next-intl";

export interface ModelAvailability {
  available?: boolean | null;
  unavailableReason?: string | null;
  /** disabled · license · not_served · unreachable · unsupported_kind — 옛 서버에는 없고, 늘어날 수 있다 */
  unavailableCode?: string | null;
}

/** 쓸 수 있거나 까닭을 모르면 null */
export function useModelUnavailableText(): (model: ModelAvailability) => string | null {
  const t = useTranslations("modelUnavailable");
  return useCallback(({ available, unavailableCode: code, unavailableReason }: ModelAvailability) => {
    if (available !== false) return null;
    return code && t.has(code) ? t(code) : unavailableReason || null;
  }, [t]);
}

/** 모델을 고르는 목록의 이름 뒤에 붙일 괄호 — 외부 모델은 공급자, 쓸 수 없는 서버 모델은 그 까닭 */
export function useModelOptionNote(): (model: ModelAvailability & { provider: string }) => string {
  const unavailableText = useModelUnavailableText();
  return useCallback((model: ModelAvailability & { provider: string }) => {
    const note = model.provider === "local-llm" ? unavailableText(model) : model.provider;
    return note ? ` (${note})` : "";
  }, [unavailableText]);
}
