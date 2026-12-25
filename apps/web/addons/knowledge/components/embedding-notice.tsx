"use client";

/**
 * 임베딩 관련 서버 오류 안내 — 서버가 준 code(EMBEDDING_KEY_MISSING·REINDEX_NOT_NEEDED …)로 i18n 문구를 고르고,
 * 키·배정 문제면 "설정 열기" 링크를 함께 보인다. 미등록 코드는 서버 메시지를 그대로 보인다(화면은 판정하지 않는다).
 */
import Link from "next/link";
import { useTranslations } from "next-intl";
import { blockedReasonKey, embeddingErrorKey, needsEmbeddingSettings } from "../helpers";
import { slotAnchorId } from "@/components/settings/model-assignments-constants";
import type { ErrorTextFn } from "@/lib/error-text";

/** 호출부가 잡은 오류 — api.ts 의 withCode 가 status·code 를 단다 */
export interface CodedError {
  message: string;
  code?: string;
  status?: number;
}

/** `text` 는 호출부의 `useErrorText()` — 서버에 닿지 못한 요청의 브라우저 원문("Failed to fetch" 등)을 화면 언어의 안내로 바꾼다 */
export function toCodedError(e: unknown, fallback: string, text: ErrorTextFn): CodedError {
  if (e instanceof Error) {
    const coded = e as Error & { code?: string; status?: number };
    return { message: text(coded, fallback) || fallback, code: coded.code, status: coded.status };
  }
  return { message: fallback };
}

const UNASSIGNED = "EMBEDDING_UNASSIGNED";

/** 고칠 곳으로 가는 링크 — 미배정이면 모델 배정의 임베딩 자리, 키 문제면 외부 키가 있는 모델 탭. 관리자도 자기 자리로 간다(전역 배정은 관리자 화면) */
export function EmbeddingSettingsLink({ code, label = "embedding.openSettings", onClick }: { code?: string | null; label?: string; onClick?: () => void }) {
  const t = useTranslations("knowledge");
  return (
    <Link
      href={`/settings?tab=model${code === UNASSIGNED ? `#${slotAnchorId("text.embed")}` : ""}`}
      onClick={onClick}
      className="ml-1 font-medium text-accent underline-offset-2 hover:underline"
    >
      {t(label)}
    </Link>
  );
}

/**
 * 까닭이 있어 막은 단추에 `onClick` 뒤로 펼친다 — disabled 는 초점이 가지 않아 까닭을 읽어 줄 수 없다.
 * 초점은 남기고 누름만 막으며 까닭(`noticeId`)을 가리킨다. 막히지 않았으면(null) 아무것도 바꾸지 않는다.
 */
export function blockedProps(noticeId: string | null) {
  return noticeId ? { "aria-disabled": true, "aria-describedby": noticeId, onClick: undefined } : {};
}

/** 누르기 전에 보이는 막힌 까닭 — 막은 단추가 `blockedProps` 로 `id` 를 가리킨다. `onLeave` 는 링크로 떠날 때(창을 닫는 데 쓴다) */
export function EmbeddingBlockNotice({ id, code, action, onLeave }: { id: string; code: string; action: "create" | "upload" | "reindex" | "uploadReindex"; onLeave?: () => void }) {
  const t = useTranslations("knowledge");
  const key = blockedReasonKey(code);
  return (
    <p id={id} role="status" data-embedding-block={action} className="rounded-md border border-warn/40 bg-warn-soft/30 px-3 py-2 text-xs text-warn">
      {t(`embedding.blocked.${action}`, { reason: key ? t(key) : code })}{" "}
      {/* 이 문구에는 어디서 고치는지가 없어 링크가 길을 적는다 */}
      {needsEmbeddingSettings(code) && <EmbeddingSettingsLink code={code} label={code === UNASSIGNED ? "embedding.openAssignment" : undefined} onClick={onLeave} />}
    </p>
  );
}

export function EmbeddingErrorText({ error, className, onLeave }: { error: CodedError; className?: string; onLeave?: () => void }) {
  const t = useTranslations("knowledge");
  const key = embeddingErrorKey(error.code);
  return (
    <p className={className ?? "text-xs text-danger"}>
      {key ? t(key) : error.message}
      {needsEmbeddingSettings(error.code) && <EmbeddingSettingsLink code={error.code} onClick={onLeave} />}
    </p>
  );
}
