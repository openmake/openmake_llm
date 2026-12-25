"use client";

/**
 * 입력창 받아쓰기 단추(E8, 시안 v2 입력창 오른쪽 묶음 — 모델 칩 · 받아쓰기 · 보내기).
 * 동작은 lib/speech-dictation 이 한다 — 여기는 언어(UI 로케일)·오류 토스트·처음 켤 때 안내·단추·낭독만.
 *
 * - 지원하지 않는 브라우저에서는 그리지 않는다(서버·하이드레이션 그림도 없음 — useDictationSupported).
 * - 듣는 중은 aria-pressed 로 알리고, 켜고 끌 때 상태 낭독(role=status)으로 한 번 더 말한다.
 * - 소리가 브라우저 회사 서버로 간다는 사실은 처음 켤 때 한 번 묻고(확인해야 시작) 브라우저에 기록한다.
 *   같은 안내가 설정 > 개인정보의 "받아쓰기" 줄에도 있다.
 */
import { useState, type RefObject } from "react";
import { Mic } from "lucide-react";
import { useLocale, useTranslations } from "next-intl";
import { toBcp47 } from "@/i18n/config";
import { confirmDialog } from "@/lib/confirm-dialog";
import { notify } from "@/lib/toast";
import { useDictation, type Dictation, type DictationErrorKind } from "@/lib/speech-dictation";
import { cn } from "@/lib/utils";

/** 처음 켤 때 안내를 보고 시작했다는 브라우저 기록 */
export const DICTATION_NOTICE_KEY = "omk.dictationNotice.v1";
/** 받아쓰기 오류 토스트는 하나만 — 같은 id 로 바꿔 쓴다 */
const DICTATION_TOAST_ID = "composer-dictation";

function noticeSeen(): boolean {
  try {
    return window.localStorage.getItem(DICTATION_NOTICE_KEY) === "1";
  } catch {
    return false; // 저장소를 못 쓰면 켤 때마다 묻는다
  }
}

function rememberNotice(): void {
  try {
    window.localStorage.setItem(DICTATION_NOTICE_KEY, "1");
  } catch {
    /* 기록하지 못하면 다음에 다시 묻는다 */
  }
}

/** 말소리가 없어 멈춘 것은 잠시 보이고 사라지는 안내, 나머지는 닫을 때까지 남는 오류 */
const ERROR_TONE: Record<DictationErrorKind, "info" | "error"> = {
  denied: "error",
  noMic: "error",
  network: "error",
  noSpeech: "info",
  language: "error",
  failed: "error",
};

/** 입력창(textarea)에 붙는 받아쓰기 — 인식 언어는 UI 로케일, 오류는 토스트 */
export function useComposerDictation(textareaRef: RefObject<HTMLTextAreaElement | null>): Dictation {
  const locale = useLocale();
  const t = useTranslations("composer.dictation");
  return useDictation({
    textareaRef,
    lang: toBcp47(locale),
    onError: (kind) =>
      notify({
        id: DICTATION_TOAST_ID,
        tone: ERROR_TONE[kind],
        message: t(`errors.${kind}.message`),
        detail: t(`errors.${kind}.detail`),
      }),
  });
}

export function DictationButton({ dictation }: { dictation: Dictation }) {
  const t = useTranslations("composer.dictation");
  // 한 번이라도 누른 뒤에만 낭독한다(처음 그릴 때 "멈췄어요"를 말하지 않게)
  const [touched, setTouched] = useState(false);
  if (!dictation.supported) return null;
  const { listening } = dictation;

  const toggle = async () => {
    setTouched(true);
    if (listening) {
      dictation.stop();
      return;
    }
    if (!noticeSeen()) {
      const ok = await confirmDialog({
        title: t("notice.title"),
        message: t("notice.message"),
        confirmLabel: t("notice.confirm"),
      });
      if (!ok) return;
      rememberNotice();
    }
    dictation.start();
  };

  return (
    <>
      <button
        type="button"
        data-dictation
        onClick={() => void toggle()}
        aria-pressed={listening}
        aria-label={t("label")}
        title={listening ? t("stopHint") : t("label")}
        className={cn(
          "grid h-8 w-8 shrink-0 place-items-center rounded-full transition pointer-coarse:h-11 pointer-coarse:w-11",
          listening ? "bg-accent-soft text-accent ring-1 ring-inset ring-accent" : "text-muted hover:bg-surface-2 hover:text-fg",
        )}
      >
        <Mic className={cn("h-4 w-4", listening && "motion-safe:animate-pulse")} aria-hidden />
      </button>
      <span role="status" className="sr-only">
        {touched ? (listening ? t("listening") : t("stopped")) : ""}
      </span>
    </>
  );
}
