"use client";

import { FileText, Scissors, X } from "lucide-react";
import { useTranslations } from "next-intl";
import { formatSize } from "@/lib/install-plan";
import { cn } from "@/lib/utils";

/** 입력창에 붙인 그림 — data URL 미리보기 */
export interface ComposerImageAttachment {
  id: string;
  name: string;
  dataUrl: string;
}

/** 입력창에 붙인 파일 — 이름 · 형식 · 크기는 브라우저가 이미 안다(AttachedFileUI 의 일부) */
export interface ComposerFileAttachment {
  id: string;
  name: string;
  size?: number;
  truncated?: boolean;
}

/** 이름의 확장자를 대문자로("PDF") — 확장자가 없으면 빈 글자 */
export function fileKindLabel(name: string): string {
  const dot = name.lastIndexOf(".");
  return dot > 0 && dot < name.length - 1 ? name.slice(dot + 1).toUpperCase() : "";
}

/** 카드 둘째 줄 — 시안 "PDF · 2.4MB". 형식이나 크기를 모르면 아는 것만, 둘 다 모르면 빈 글자 */
export function fileMetaLine(file: Pick<ComposerFileAttachment, "name" | "size">): string {
  const parts = [fileKindLabel(file.name), typeof file.size === "number" && file.size >= 0 ? formatSize(file.size) : ""];
  return parts.filter(Boolean).join(" · ");
}

/** 파일 칸 색 — 시안 .x-file .fi 는 PDF 의 빨강(danger-soft · 오류 글자색). 다른 형식은 시안에 없어 중립 칸으로 둔다 */
const FILE_TILE_TONE: Readonly<Record<string, string>> = {
  PDF: "bg-danger-soft text-[var(--color-text-error)]",
};
const NEUTRAL_FILE_TILE = "bg-surface-3 text-muted";

/**
 * 터치(굵은 포인터)에서 누르는 영역만 44×44 로 넓힌다 — 보이는 크기는 그대로(시안 모바일 규칙 · Astryx 버튼과 같은 방식).
 * ::before 가 버튼을 기준으로 서도록 버튼은 relative 나 absolute 여야 한다 — 여기 넣지 않는다(tailwind-merge 가 뒤의 relative 로
 * absolute 를 지운다). 크기는 size-* 로 준다 — globals.css 의 터치 규칙(button.h-6 · h-7 → 36)이 보이는 단추를 키우지 않게.
 */
const TOUCH_HIT_AREA =
  "pointer-coarse:before:absolute pointer-coarse:before:left-1/2 pointer-coarse:before:top-1/2 pointer-coarse:before:h-11 pointer-coarse:before:w-11 pointer-coarse:before:-translate-x-1/2 pointer-coarse:before:-translate-y-1/2 pointer-coarse:before:content-['']";

/**
 * 입력창 첨부 줄 — 시안 v2 .x-attach · .x-file.
 * - 파일: 높이 44 카드(모서리 12, 바탕 surface-2) — 32 파일 칸(모서리 8) · 이름 13px · 둘째 줄 "형식 · 크기" 12px · 지우기 ×(14).
 *   다크에서는 시안대로 surface-2 면 입력창 바탕과 같아져 카드 경계가 사라진다 — 한 단계 밝은 surface-3 으로 둔다.
 * - 그림: 같은 높이 44 의 정사각 썸네일. 지우기 단추는 오른쪽 위.
 * - 줄은 입력창 안쪽 14(좁은 폭 10)에서 시작하고, 아래 입력칸 위 여백(16) 중 4 를 겹쳐 시안 간격(카드 아래 10 + 글자 위 2)과 같게 한다.
 * 보내는 내용 · 순서(그림 → 파일) · 지우기 동작은 입력창(composer.tsx)이 쥔다 — 여기서는 그리기만 한다.
 */
export function ComposerAttachments({
  images,
  files,
  onRemoveImage,
  onRemoveFile,
}: {
  images: readonly ComposerImageAttachment[];
  files: readonly ComposerFileAttachment[];
  onRemoveImage: (id: string) => void;
  onRemoveFile: (id: string) => void;
}) {
  const t = useTranslations("composer");
  if (images.length === 0 && files.length === 0) return null;

  return (
    <div data-composer-attachments className="-mb-1 flex flex-wrap items-center gap-2 px-2.5 pt-2.5 sm:px-3.5 sm:pt-3.5">
      {images.map((img) => (
        <span key={img.id} title={img.name} className="relative inline-flex h-11 w-11 shrink-0">
          <span className="block h-full w-full overflow-hidden rounded-lg border border-border bg-surface-2">
            {/* data URL 미리보기 — next/image 비대상(로컬 base64). eslint-disable 의도적. */}
            {/* eslint-disable-next-line @next/next/no-img-element */}
            <img src={img.dataUrl} alt={img.name} className="h-full w-full object-cover" />
          </span>
          <button
            type="button"
            onClick={() => onRemoveImage(img.id)}
            aria-label={t("removeAttachment", { name: img.name })}
            className={cn(
              "absolute right-1 top-1 grid size-5 place-items-center rounded-full bg-surface/85 text-fg-2 shadow-1 transition hover:text-fg",
              TOUCH_HIT_AREA,
            )}
          >
            <X className="h-3 w-3" aria-hidden />
          </button>
        </span>
      ))}
      {files.map((f) => {
        const kind = fileKindLabel(f.name);
        const meta = fileMetaLine(f);
        return (
          <span
            key={f.id}
            data-composer-file
            title={f.truncated ? t("attachTruncated", { name: f.name }) : f.name}
            className="inline-flex h-11 min-w-0 max-w-60 items-center gap-2 rounded-lg bg-surface-2 px-1.5 text-[13px] text-fg [[data-theme=dark]_&]:bg-surface-3"
          >
            <span aria-hidden className={cn("grid h-8 w-8 shrink-0 place-items-center rounded-md", FILE_TILE_TONE[kind] ?? NEUTRAL_FILE_TILE)}>
              <FileText className="h-[17px] w-[17px]" />
            </span>
            <span className="min-w-0 leading-[1.45]">
              <span className="flex min-w-0 items-center gap-1">
                <span className="truncate">{f.name}</span>
                {f.truncated && <Scissors className="h-3 w-3 shrink-0 text-muted" aria-label={t("attachTruncated", { name: f.name })} />}
              </span>
              {meta && <span className="block truncate text-xs text-muted">{meta}</span>}
            </span>
            <button
              type="button"
              onClick={() => onRemoveFile(f.id)}
              aria-label={t("removeAttachment", { name: f.name })}
              className={cn(
                "relative -ml-1 grid size-6 shrink-0 place-items-center rounded-md text-muted transition hover:bg-[var(--color-overlay-hover)] hover:text-fg",
                TOUCH_HIT_AREA,
              )}
            >
              <X className="h-3.5 w-3.5" aria-hidden />
            </button>
          </span>
        );
      })}
    </div>
  );
}
