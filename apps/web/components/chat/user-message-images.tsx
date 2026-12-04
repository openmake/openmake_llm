"use client";

import { useTranslations } from "next-intl";

/**
 * 말풍선에 그릴 수 있는 이미지 주소 — `data:image/…`(컴포저가 붙인 원본)와 같은 출처 경로(`/x`, `//`·`/\` 제외)만.
 * 외부 URL 은 그리지 않는다: 그리는 순간 열람자 IP·열람 시각이 그 서버로 간다(markdown 의 외부 이미지 정책과 같은 이유).
 */
const BUBBLE_IMAGE_SRC = /^(?:data:image\/|\/(?![/\\]))/i;

/** 사용자 메시지에 붙은 이미지 중 말풍선에 그릴 것만 고른다(순서 유지). */
export function bubbleImages(images: readonly string[] | undefined): string[] {
  return (images ?? []).filter((src) => typeof src === "string" && BUBBLE_IMAGE_SRC.test(src));
}

/**
 * 사용자가 메시지에 붙인 이미지 썸네일 — 말풍선 위, 오른쪽 정렬.
 * - 한 장: 원래 비율 그대로, 높이 16rem·너비는 말풍선 폭 안으로 줄인다(작은 이미지는 키우지 않는다).
 * - 여러 장: 7rem 정사각 타일로 잘라(object-cover) 줄바꿈한다 — 컴포저 첨부 칩과 같은 배치를 크게 한 것.
 * - 대체 문구는 "첨부한 이미지 n/N"(한 장이면 번호 없이). 파일 이름은 대화 기록에 남지 않아 쓰지 않는다.
 * src 는 img 속성으로만 넘긴다 — 원시 HTML 렌더 경로가 아니다.
 */
export function UserMessageImages({ images }: { images: readonly string[] }) {
  const t = useTranslations("chat");
  if (images.length === 0) return null;
  const alt = (index: number) => t("attachedImageAlt", { index: index + 1, count: images.length });
  if (images.length === 1) {
    return (
      <div data-testid="user-message-images" className="max-w-full">
        {/* data URL(로컬 base64) — next/image 대상이 아니다 */}
        {/* eslint-disable-next-line @next/next/no-img-element */}
        <img
          src={images[0]}
          alt={alt(0)}
          loading="lazy"
          decoding="async"
          className="ml-auto block h-auto max-h-64 w-auto max-w-full rounded-xl border border-border bg-surface-2 object-contain"
        />
      </div>
    );
  }
  return (
    <div data-testid="user-message-images" className="flex max-w-full flex-wrap justify-end gap-1.5">
      {images.map((src, i) => (
        // eslint-disable-next-line @next/next/no-img-element
        <img
          key={i}
          src={src}
          alt={alt(i)}
          loading="lazy"
          decoding="async"
          className="h-28 w-28 shrink-0 rounded-xl border border-border bg-surface-2 object-cover"
        />
      ))}
    </div>
  );
}
