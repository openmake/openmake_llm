import { cn } from "@/lib/utils";

/**
 * 사이드바 행 모양 — 시안 v2 04 "사이드바 · 기록"(app.css `.x-row`·`.x-gh`).
 * 새 대화·검색·메뉴·폴더·대화가 모두 같은 "행"이고, 무게는 높이·굵기·색으로만 나눈다.
 * - desktop: 메뉴 34px · 대화 32px(터치 포인터에서는 44px)
 * - drawer: 모바일 드로어 — 모든 행 44px · 15px
 */
export type SidebarSize = "desktop" | "drawer";

/** 지나갈 때의 덮개 — Astryx 테마의 overlay 색이 없으면 지금 쓰는 surface-3 */
export const ROW_HOVER = "hover:bg-[var(--color-overlay-hover,var(--surface-3))] hover:text-fg";

/** 지금 보는 곳 — 바탕 위에 떠 있는 면(테두리 1px + 그림자 1). 다크에서는 한 단계 밝은 면 */
export const ROW_ACTIVE =
  "bg-surface font-medium text-fg shadow-[inset_0_0_0_1px_var(--border),var(--sh-1)] in-data-[theme=dark]:bg-surface-2";

/**
 * 포커스는 행 안쪽에 그린다 — 스크롤 영역의 overflow 에 잘리지 않게.
 * 선 모양은 `outline-solid` 로 둔다: Tailwind v4 의 `outline-none` 은 --tw-outline-style 을 none 으로 두고
 * `outline`·`outline-2` 는 그 변수를 읽어서(outline-style: var(--tw-outline-style)) 포커스 때도 선이 그려지지 않는다.
 */
export const FOCUS_RING = "outline-none focus-visible:outline-solid focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-accent";

export function rowClass(
  size: SidebarSize,
  { active = false, kind = "menu", strong = false }: { active?: boolean; kind?: "menu" | "chat"; strong?: boolean } = {},
): string {
  return cn(
    "flex w-full min-w-0 items-center gap-2.5 rounded-md px-2.5 text-left transition-colors",
    FOCUS_RING,
    size === "drawer"
      ? "min-h-11 text-[15px]"
      : cn(kind === "chat" ? "h-8" : "h-[34px]", "text-sm pointer-coarse:h-11"),
    active ? ROW_ACTIVE : cn(strong ? "font-medium text-fg" : "text-fg-2", ROW_HOVER),
  );
}

/**
 * 묶음 이름(폴더·오늘·어제…) — 시안 `.x-gh`: 본문 서체 12px · 500 · 행간 1.45, muted. faint 는 대비가 낮아 글자에 쓰지 않는다.
 * 제목 요소(h2)에 쓰이므로 서체·굵기·자간에 `!` 를 붙인다 — `app/globals.css` 의 전역 `h1–h4`(제목 서체 · --fw-heading ·
 * 제목 자간)는 층(@layer) 밖 규칙이라 utilities 층의 클래스를 이긴다(그래서 라이트에서 600 · Space Grotesk 로 그려졌다).
 */
export function groupHeaderClass(size: SidebarSize): string {
  return cn(
    "flex items-center px-2.5 font-sans! font-medium! tracking-normal! text-muted",
    size === "drawer" ? "h-8 text-[13px]" : "h-[26px] text-xs",
    // 행간은 글자 크기 뒤에 둔다 — tailwind-merge 는 뒤에 오는 text-* 가 앞의 leading-* 를 지운다
    "leading-[1.45]",
  );
}

/**
 * ②·③ 사이의 폴더·대화 목록 — 이 칸만 스크롤하고 위의 메뉴는 고정한다(시안 `.x-side-scroll`).
 * 최소 높이(desktop 묶음 이름 + 대화 3줄쯤 · drawer 44px 행 3줄쯤)보다 남은 자리가 작은 낮은 화면에서는 이 칸이 그 높이로
 * 멈추고 바깥(메뉴 + 목록)이 스크롤된다 — 메뉴가 잘리거나 닿지 못하는 일 없이 모두 스크롤로 닿는다.
 */
export function listScrollClass(size: SidebarSize): string {
  return cn("flex-1 overflow-y-auto px-2.5 pb-3", size === "drawer" ? "min-h-44" : "min-h-36");
}

/** 단축키 키캡 한 글쇠 — 시안 `.x-app kbd`(11px · 500 · 테두리 1px, 아래 2px · 모서리 6 · 2/5 여백 · surface 바탕) */
export const KEYCAP =
  "inline-block min-w-[18px] rounded-sm border border-b-2 border-border bg-surface px-[5px] py-0.5 text-center font-sans text-[11px] font-medium leading-none text-muted";

/** 행 아이콘 — 글자보다 한 단계 옅게(muted) */
export function rowIconClass(size: SidebarSize): string {
  return cn("shrink-0 text-muted", size === "drawer" ? "h-[18px] w-[18px]" : "h-[17px] w-[17px]");
}

/** 행 오른쪽의 작은 아이콘 단추(⋯·＋) — 터치에서는 44px */
export function rowIconButtonClass(size: SidebarSize): string {
  return cn(
    "grid shrink-0 place-items-center rounded-md text-muted transition-colors",
    FOCUS_RING,
    ROW_HOVER,
    size === "drawer" ? "h-11 w-11" : "h-6 w-6 pointer-coarse:h-11 pointer-coarse:w-11",
  );
}
